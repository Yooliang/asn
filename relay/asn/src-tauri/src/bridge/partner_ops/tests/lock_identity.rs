//! #2498 第 10 項：「同一個視窗一次一件」（`inflight`）與「換班等前任」（`handing`）的鍵，以及關窗記錄的名字，
//! 都以操作開始時找到的視窗身分（對話編號、程序編號）為準，不再拿名字對照表的快照。
//! 對照表換掉（遠端改名本身就會換）之後，同一個視窗仍是同一把鍵；名字只在找不到視窗時當退路。
//! 還原驗證：把 `window_ident` 改回「名字經對照表轉小寫」→ 下面對照表中途換掉的幾支變紅。
use super::*;
use crate::bridge::name_map::NameMap;

const ASN: &str = "T-甲";
const ASN2: &str = "T-乙";

fn map_of(pairs: &[(&str, &str)]) -> NameMap {
    let mut m = NameMap::default();
    m.replace(pairs.iter().map(|(e, r)| (e.to_string(), r.to_string())).collect());
    m
}

// ---- 1. 對照表在操作中途換掉，第二件操作仍被擋 ----

#[test]
fn 鍵_對照表在操作中途換掉_同一個視窗第二件操作仍被擋() {
    let r = rig(Opt::default());
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    let (k1, t1) = r.ops.take_turn(ASN, "rename");
    assert_eq!((k1.as_str(), t1), ("s:sid-220", Turn::First));
    let first_id = r.ops.window_ident(ASN);
    // 遠端改名：視窗現名變了、ASN 用的名字也換了，對照表整份換掉
    write_session(&r.sessions, 220, "sid-220", "新現名", "idle", r.work.to_str().unwrap());
    r.ops.set_names(map_of(&[(ASN2, "新現名")]));
    assert_eq!(r.ops.take_turn(ASN2, "model").1, Turn::Busy, "換了 ASN 用的名字，同一個視窗還是同一把鍵");
    assert_eq!(r.ops.take_turn("新現名", "model").1, Turn::Busy, "用新現名叫也一樣");
    assert_eq!(r.ops.take_turn("別人", "model").1, Turn::First, "別的視窗不受影響");
    // 只有對照表變（現名沒變）
    r.ops.set_names(map_of(&[("T-丙", "新現名")]));
    assert_eq!(r.ops.take_turn("T-丙", "model").1, Turn::Busy);
    // 放掉之後才搶得到
    r.ops.release(&first_id);
    assert_eq!(r.ops.take_turn("新現名", "model").1, Turn::First);
}

// ---- 2. 換班等前任（handing） ----

#[test]
fn 鍵_換班等前任_對照表在等待中換掉_本人按關閉仍放行_其他動作仍排隊() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    assert_eq!(r.ops.take_turn(ASN, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let told = r.env.told_path.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        // 等待中對照表換成別的 ASN 用的名字
        ops.set_names(map_of(&[(ASN2, "目標")]));
        // 先把 handing 的內容拿出來再放鎖（take_turn 也會鎖它）
        let held: Vec<String> = ops.handing.lock().unwrap().iter().cloned().collect();
        s2.lock().unwrap().push((
            held,
            ops.take_turn(ASN2, "close").1,
            ops.take_turn("目標", "close").1,
            ops.take_turn(ASN2, "rename").1,
        ));
        if let Some(p) = told.lock().unwrap().clone() {
            std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
            std::fs::write(&p, "# 交接\nx").unwrap();
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let seen = seen.lock().unwrap();
    assert!(!seen.is_empty(), "等待期間至少輪詢過一次");
    assert!(seen.iter().all(|x| x.0 == vec!["s:sid-220".to_string()]), "等待中 handing 的鍵是視窗身分：{seen:?}");
    assert!(seen.iter().all(|x| (&x.1, &x.2, &x.3) == (&Turn::CloseDuringHandoff, &Turn::CloseDuringHandoff, &Turn::Busy)), "{seen:?}");
}

// ---- 3. 做完鍵確實釋放 ----

#[test]
fn 鍵_換班結束_成功_送不進去_等不到_視窗被關_handing_都放掉() {
    for case in ["成功", "送不進去", "逾時", "視窗被關"] {
        let r = rig(Opt::default());
        write_old_transcript(&r);
        r.env.write_on_tell.store(case == "成功", Ordering::SeqCst);
        r.env.tell_fails.store(case == "送不進去", Ordering::SeqCst);
        if case == "視窗被關" {
            let os = r.env.os.clone();
            *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
                os.alive.lock().unwrap().remove(&220);
            }));
        }
        let res = r.run("handover", json!({}));
        assert_eq!(res.status == "ok", case == "成功", "{case}：{}", res.detail);
        assert!(r.ops.handing.lock().unwrap().is_empty(), "{case}：換班結束 handing 的鍵要放掉");
        assert!(r.ops.inflight.lock().unwrap().is_empty(), "{case}：execute 本身不佔 inflight");
    }
}

#[test]
fn 鍵_斜線指令與關掉重複視窗_成功與失敗都放掉鍵_排隊逾時不留殘鎖() {
    let r = rig(Opt::default());
    // 排隊逾時（別人佔著）：自己沒搶到，不能多放、也不能留下自己的鍵
    let held = r.ops.window_ident("目標");
    assert_eq!(r.ops.take_turn("目標", "rename").1, Turn::First);
    let mut j = job("compact", "");
    j.window = "目標".into();
    let (good, text) = r.ops.command_blocking(&j, "sid-220");
    assert!(!good && text.contains("視窗還在忙"), "{text}");
    assert!(r.ops.inflight.lock().unwrap().contains(&held.key), "別人的鍵還在、沒被我們放掉");
    r.ops.release(&held);
    // 搶到了但做不成（沒有外掛）：照樣放掉
    let (good, _) = r.ops.command_blocking(&j, "sid-220");
    assert!(!good);
    assert!(r.ops.inflight.lock().unwrap().is_empty(), "指令失敗也要放掉鍵");
    // 關掉重複視窗：找不到、只剩一個的失敗路徑也放掉
    let (good, text) = r.ops.close_dup(&rig_partners(&r, &[(220, "目標")]), "目標", 220);
    assert!(!good && text.contains("只剩一個"), "{text}");
    assert!(r.ops.inflight.lock().unwrap().is_empty(), "close_dup 失敗也要放掉鍵");
}

// ---- 4. note_closed ----

#[test]
fn 關窗記錄_名字換掉後仍記到同一個視窗的現名() {
    let r = rig(Opt::default());
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    // 操作一開始（視窗還活著）算好身分
    let id = r.ops.window_ident(ASN);
    assert_eq!((id.key.as_str(), id.raw.as_deref()), ("s:sid-220", Some("目標")));
    let op = r.with_partner(mk_op("close", json!({ "name": ASN })));
    let res = r.ops.execute(&op);
    assert_eq!(res.status, "ok", "{}", res.detail);
    // 做完之後對照表已經換掉、視窗也關了：還是記視窗當時的現名，收發室才對得上存檔
    r.ops.set_names(map_of(&[(ASN2, "別人")]));
    r.ops.note_closed(&op, &res, id.raw.as_deref());
    r.ops.note_closed(&op, &res, id.raw.as_deref());
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()], "記現名、不記手機傳來的 ASN 用的名字，也只記一次");
    // 沒找到視窗（身分算不出來）才退回手機傳來的名字
    r.ops.note_closed(&op, &res, None);
    assert_eq!(r.ops.take_closed(), vec![ASN.to_string()]);
}

// ---- 5. 兩個不同視窗不共用一把鍵 ----

#[test]
fn 鍵_不同視窗不共用_同名多視窗與沒有對話編號的退路() {
    let r = rig(Opt::default());
    let (a, b) = (r.ops.lock_key("目標"), r.ops.lock_key("別人"));
    assert_eq!((a.as_str(), b.as_str()), ("s:sid-220", "s:sid-231"));
    // 同名、對話編號不同的兩個視窗：身分不明，退回名字鍵共用一把（這種名字的操作本來就會因撞名被拒）；別的視窗不受影響
    let cwd = r.work.to_string_lossy().to_string();
    write_session(&r.sessions, 240, "sid-240", "目標", "idle", &cwd);
    r.os().alive.lock().unwrap().insert(240);
    r.os().table.lock().unwrap().push(p(240, 100, "claude.exe"));
    r.os().cmd.lock().unwrap().insert(240, "claude.exe --resume sid-240".into());
    assert_eq!(r.ops.lock_key("目標"), "n:目標");
    assert_eq!(r.ops.lock_key("別人"), "s:sid-231");
    // 沒有對話編號的視窗用程序編號
    write_session(&r.sessions, 260, "", "無編號", "idle", &cwd);
    r.os().alive.lock().unwrap().insert(260);
    r.os().table.lock().unwrap().push(p(260, 100, "claude.exe"));
    r.os().cmd.lock().unwrap().insert(260, "claude.exe".into());
    assert_eq!(r.ops.lock_key("無編號"), "p:260");
    // 找不到視窗：名字鍵，經對照表換成 ASN 用的名字、不分大小寫
    assert_eq!(r.ops.lock_key("沒這個視窗"), "n:沒這個視窗");
    r.ops.set_names(map_of(&[("T-Abc", "沒這個視窗")]));
    assert_eq!(r.ops.lock_key("沒這個視窗"), "n:t-abc");
}

// ---- 開關關著（空表）時行為不變 ----

#[test]
fn 鍵_開關關著_空表_行為與以前相同() {
    let r = rig(Opt::default());
    assert!(r.ops.names().is_empty());
    assert_eq!(r.ops.take_turn("目標", "rename").1, Turn::First);
    assert_eq!(r.ops.take_turn("目標", "model").1, Turn::Busy, "同一個視窗排隊");
    assert_eq!(r.ops.take_turn("別人", "model").1, Turn::First, "別的視窗不受影響");
    // 對不上視窗的名字：名字本身轉小寫當鍵，大小寫不分
    assert_eq!(r.ops.take_turn("Ghost", "rename").1, Turn::First);
    assert_eq!(r.ops.take_turn("ghost", "rename").1, Turn::Busy);
    // 關閉成功記的是手機傳來的名字（空表時它就是現名）
    let op = mk_op("close", json!({}));
    let id = r.ops.window_ident("目標");
    r.ops.note_closed(&op, &ok("", None), id.raw.as_deref());
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()]);
}
