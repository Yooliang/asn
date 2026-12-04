//! #2498 第 10 項、#2479：「同一位夥伴一次一件」（`inflight`）與「換班等前任」（`handing`）的鍵是夥伴代號，
//! 關窗記錄的現名照代號找到的視窗取。現名、名字對照表（遠端改名本身就會換）怎麼變，同一位仍是同一把鍵。
//! 還原驗證：把 `window_ident` 的鍵改回拿指令帶的名字算 → 下面中途改名、換對照表的幾支變紅。
use super::*;
use crate::bridge::name_map::NameMap;

const ASN: &str = "T-甲";
const ASN2: &str = "T-乙";

fn map_of(pairs: &[(&str, &str)]) -> NameMap {
    let mut m = NameMap::default();
    m.replace(pairs.iter().map(|(e, r)| (e.to_string(), r.to_string())).collect());
    m
}

/// rig 接上目錄：220「目標」、231「別人」；回兩位的代號
fn two_partners(r: &Rig) -> (String, String) {
    let ids = rig_partners(r, &[(220, "目標"), (231, "別人")]);
    (ids[0].to_string(), ids[1].to_string())
}

// ---- 1. 現名與對照表在操作中途換掉，第二件操作仍被擋 ----

#[test]
fn 鍵_對照表在操作中途換掉_同一位第二件操作仍被擋() {
    let r = rig(Opt::default());
    let (me, other) = two_partners(&r);
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    assert_eq!(r.ops.take_turn(&me, "rename"), (me.clone(), Turn::First), "鍵就是夥伴代號");
    // 遠端改名：視窗現名變了、ASN 用的名字也換了，對照表整份換掉
    write_session(&r.sessions, 220, "sid-220", "新現名", "idle", r.work.to_str().unwrap());
    r.ops.set_names(map_of(&[(ASN2, "新現名")]));
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::Busy, "改了名，同一位還是同一把鍵");
    assert_eq!(r.ops.take_turn(&other, "model").1, Turn::First, "別位不受影響");
    // 換班換掉視窗（對話編號、程序都換了）：做到一半時，同一位的指令照樣排在後面
    std::fs::remove_file(r.sessions.join("220.json")).unwrap();
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::Busy);
    // 放掉之後才搶得到
    r.ops.release(std::slice::from_ref(&me));
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::First);
}

// ---- 2. 換班等前任（handing） ----

#[test]
fn 鍵_換班等前任_對照表在等待中換掉_本人按關閉仍放行_其他動作仍排隊() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let (me, _) = two_partners(&r);
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    assert_eq!(r.ops.take_turn(&me, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (s2, me2) = (seen.clone(), me.clone());
    let told = r.env.told_path.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        // 等待中對照表換成別的 ASN 用的名字
        ops.set_names(map_of(&[(ASN2, "目標")]));
        // 先把 handing 的內容拿出來再放鎖（take_turn 也會鎖它）
        let held: Vec<String> = ops.handing.lock().unwrap().iter().cloned().collect();
        s2.lock().unwrap().push((held, ops.take_turn(&me2, "close").1, ops.take_turn(&me2, "rename").1));
        if let Some(p) = told.lock().unwrap().clone() {
            std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
            std::fs::write(&p, "# 交接\nx").unwrap();
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let seen = seen.lock().unwrap();
    assert!(!seen.is_empty(), "等待期間至少輪詢過一次");
    assert!(seen.iter().all(|x| x.0 == vec![me.clone()]), "等待中 handing 的鍵是夥伴代號：{seen:?}");
    assert!(seen.iter().all(|x| (&x.1, &x.2) == (&Turn::CloseDuringHandoff, &Turn::Busy)), "{seen:?}");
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
    let ids = rig_partners(&r, &[(220, "目標")]);
    let me = ids[0].to_string();
    // 排隊逾時（別人佔著）：自己沒搶到，不能多放、也不能留下自己的鍵
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First);
    let j = CommandJob { partner: ids[0].clone(), ..job("compact", "") };
    let (good, text) = r.ops.command_blocking(&j, "sid-220");
    assert!(!good && text.contains("視窗還在忙"), "{text}");
    assert!(r.ops.inflight.lock().unwrap().contains(&me), "別人的鍵還在、沒被我們放掉");
    r.ops.release(std::slice::from_ref(&me));
    // 搶到了但做不成（沒有外掛）：照樣放掉
    let (good, _) = r.ops.command_blocking(&j, "sid-220");
    assert!(!good);
    assert!(r.ops.inflight.lock().unwrap().is_empty(), "指令失敗也要放掉鍵");
    // 關掉重複視窗：找不到、只剩一個的失敗路徑也放掉
    let (good, text) = r.ops.close_dup(&ids, "目標", 220);
    assert!(!good && text.contains("只剩一個"), "{text}");
    assert!(r.ops.inflight.lock().unwrap().is_empty(), "close_dup 失敗也要放掉鍵");
}

#[test]
fn 鍵_關掉重複視窗_同名的那幾位任何一位正在忙就不做_不多佔() {
    let r = rig(Opt::default());
    let ids = rig_partners(&r, &[(220, "目標"), (231, "目標")]);
    let (first, second) = (ids[0].to_string(), ids[1].to_string());
    assert_eq!(r.ops.take_turn(&second, "rename").1, Turn::First);
    let (good, text) = r.ops.close_dup(&ids, "目標", 220);
    assert!(!good && text.contains("正在處理上一個操作"), "{text}");
    assert!(r.terminated().is_empty());
    assert_eq!(r.ops.take_turn(&first, "rename").1, Turn::First, "沒搶到的不能留下任何一把");
}

// ---- 4. note_closed ----

#[test]
fn 關窗記錄_名字換掉後仍記到同一位視窗的現名() {
    let r = rig(Opt::default());
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    let op = r.with_partner(mk_op("close", json!({ "name": ASN })));
    // 操作一開始（視窗還活著）算好身分
    let id = r.ops.window_ident(&op.partner_id);
    assert_eq!((id.key.as_str(), id.raw.as_deref()), (op.partner_id.as_str(), Some("目標")));
    let res = r.ops.execute(&op);
    assert_eq!(res.status, "ok", "{}", res.detail);
    // 做完之後對照表已經換掉、視窗也關了：還是記視窗當時的現名，收發室才對得上存檔
    r.ops.set_names(map_of(&[(ASN2, "別人")]));
    r.ops.note_closed(&op, &res, id.raw.as_deref());
    r.ops.note_closed(&op, &res, id.raw.as_deref());
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()], "記現名、不記指令帶的名字，也只記一次");
    // 沒找到視窗（身分算不出現名）才退回指令帶的名字
    r.ops.note_closed(&op, &res, None);
    assert_eq!(r.ops.take_closed(), vec![ASN.to_string()]);
}

// ---- 5. 不同夥伴不共用一把鍵；認不出是哪一位的指令共用一把 ----

#[test]
fn 鍵_不同夥伴各一把_同名也不共用_沒帶代號的共用一把() {
    let r = rig(Opt::default());
    let ids = rig_partners(&r, &[(220, "目標"), (231, "目標")]);
    let (first, second) = (ids[0].to_string(), ids[1].to_string());
    assert_eq!(r.ops.take_turn(&first, "rename").1, Turn::First);
    assert_eq!(r.ops.take_turn(&second, "rename").1, Turn::First, "同名的兩位是兩把鍵");
    // 沒帶代號、格式不對：認不出是哪一位，彼此排隊；帶代號的不受影響
    assert_eq!((lock_key(""), lock_key("亂寫")), (NO_PARTNER_KEY.to_string(), NO_PARTNER_KEY.to_string()));
    assert_eq!(r.ops.take_turn("", "rename").1, Turn::First);
    assert_eq!(r.ops.take_turn("亂寫", "model").1, Turn::Busy);
    r.ops.release(std::slice::from_ref(&first));
    assert_eq!(r.ops.take_turn(&first, "model").1, Turn::First);
    // 目錄認得、現在沒有視窗：鍵照樣是代號，只是記不到現名
    std::fs::remove_file(r.sessions.join("220.json")).unwrap();
    let id = r.ops.window_ident(&first);
    assert_eq!((id.key, id.raw), (first, None));
}

// ---- 開關關著（空表） ----

#[test]
fn 鍵_開關關著_空表_鍵與關窗記錄一樣照代號() {
    let r = rig(Opt::default());
    assert!(r.ops.names().is_empty());
    let (me, other) = two_partners(&r);
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First);
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::Busy, "同一位排隊");
    assert_eq!(r.ops.take_turn(&other, "model").1, Turn::First, "別位不受影響");
    let op = mk_op("close", json!({}));
    let id = r.ops.window_ident(&me);
    r.ops.note_closed(&op, &ok("", None), id.raw.as_deref());
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()]);
}
