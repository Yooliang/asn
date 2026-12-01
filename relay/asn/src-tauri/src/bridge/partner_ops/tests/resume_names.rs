//! #2498 PR-3c-2：接回與遠端操作改問對照表。名單顯示開關打開之後，手機傳來的是名單上的名字（ASN 用的名字）；
//! 這裡用 `set_names` 注入對照表模擬：視窗現名是「my partner」（不合規），ASN 用的名字是「T-甲」。
//! 驗：喚醒的「已在線上」與撞名檢查看得到 ASN 用的名字、同一個視窗用兩種名字叫是同一把鎖（含斜線指令）、
//! #1908「換班等待中按關閉」的出口在兩種叫法下都放行、名字不合規又關了視窗的接回維持拒絕並講能做的事。
use super::*;
use crate::bridge::name_map::NameMap;
use crate::launch::resume_name::CLOSED_NAME_RULE_TEXT;

const RAW: &str = "my partner";
const ASN: &str = "T-甲";

fn map_of(pairs: &[(&str, &str)]) -> NameMap {
    let mut m = NameMap::default();
    m.replace(pairs.iter().map(|(e, r)| (e.to_string(), r.to_string())).collect());
    m
}

/// 喚醒用的 rig：220 現名改成 my partner（不合規，對話編號 sid-220），對照表把它對到 T-甲
fn wake_rig() -> Rig {
    let r = resume_rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", RAW, "idle", r.work.to_str().unwrap());
    r.ops.set_names(map_of(&[(ASN, RAW)]));
    r
}

// ---- 喚醒：已在線上、撞名 ----

#[test]
fn 喚醒_已在線上_手機給_asn_用的名字_對到現名不同的活視窗_不開第二個() {
    let r = wake_rig();
    let res = resume(&r, ASN, SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "這位夥伴已經在線上"));
    assert!(r.launched().is_empty(), "不能開出第二個叫 T-甲 的視窗");
    // 開關關著（空表）：ASN 用的名字對不上任何活視窗，照舊接回
    r.ops.set_names(NameMap::default());
    let res = resume(&r, ASN, SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 喚醒_撞名_對話現名是別的視窗的_asn_用的名字_擋下_不開第二個() {
    let r = wake_rig();
    // 手機名單送來存檔舊名，對話現名已是 T-甲；另一段對話的活視窗（現名 my partner）在名單上就叫 T-甲
    add_titles(&r, &["離線夥伴", ASN]);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("已經有另一個視窗叫「T-甲」"), "{}", res.detail);
    assert!(r.launched().is_empty() && res.result.is_none(), "不開第二個，也不回別段對話的 pid／session_id");
    // 空表（開關關著）：沒有人叫 T-甲，照舊接回（行為不變）
    r.ops.set_names(NameMap::default());
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
}

#[test]
fn 喚醒_撞名清單只多擋不放行_現名照舊在清單裡() {
    // 對照表是空的、或和現場不一致時，現場讀到的現名照舊擋（快照過期不會變成放行）
    let r = resume_rig(Opt::default());
    add_titles(&r, &["離線夥伴", "目標"]);
    r.ops.set_names(map_of(&[("T-別名", "不存在的視窗")]));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("已經有另一個視窗叫「目標」"), "{}", res.detail);
    assert!(r.launched().is_empty());
}

// ---- Q1：名字不合規、視窗已關 ----

#[test]
fn 喚醒_名字不合規_視窗已關_維持拒絕_提示講到電腦前自己接回再改名_log_不放名字() {
    let r = resume_rig(Opt::default());
    let long = "長".repeat(61);
    for bad in [RAW, "-壞", long.as_str()] {
        let res = resume(&r, bad, SID);
        assert_eq!(res.status, "failed", "{bad}");
        assert_eq!(res.detail, CLOSED_NAME_RULE_TEXT, "{bad}");
        assert!(!res.detail.contains(bad));
    }
    assert!(r.launched().is_empty(), "接回維持拒絕，不開任何視窗");
    let log = r.log.recent().join("\n");
    assert!(log.contains("closed partner name is not valid") && !log.contains(RAW), "log 只寫長度，不寫名字原文：{log}");
    // 組啟動參數那一關（保險層）：存檔名不合規時回同一句，不放名字原文
    let cfg = launch_cfg(&[&r.work]);
    let err = resume_argv(&cfg, &r.projects, None, RAW, SID).unwrap_err();
    assert_eq!(err, CLOSED_NAME_RULE_TEXT);
    assert!(!err.contains(RAW));
}

// ---- 互斥鍵：現名與 ASN 用的名字是同一把鎖 ----

#[test]
fn 互斥鍵_同一個視窗用現名或_asn_用的名字叫_是同一把鎖_空表時各是各的() {
    let r = wake_rig();
    let (k1, t1) = r.ops.take_turn(ASN, "rename");
    assert_eq!((k1.as_str(), t1), ("s:sid-220", Turn::First), "鍵是找到的視窗的對話編號，不是名字");
    let (k2, t2) = r.ops.take_turn(RAW, "model");
    assert_eq!((k2.as_str(), t2), ("s:sid-220", Turn::Busy), "同一個視窗，用現名叫也要排隊");
    assert_eq!(r.ops.take_turn("T-甲", "close").1, Turn::Busy, "沒在換班等待，關閉也要排隊（大小寫不分）");
    assert_eq!(r.ops.take_turn("別人", "model").1, Turn::First, "別的視窗不受影響");
    // 放掉之後別的叫法也搶得到
    r.ops.release(&r.ops.window_ident(ASN));
    assert_eq!(r.ops.take_turn(RAW, "model").1, Turn::First);
    // 空表（開關關著）：對不上任何視窗的名字各是各的（退回名字鍵）；對得上視窗的名字鍵就是它的身分
    let r2 = rig(Opt::default());
    assert_eq!(r2.ops.take_turn(ASN, "rename").1, Turn::First);
    assert_eq!(r2.ops.take_turn(RAW, "rename").1, Turn::First);
    assert_eq!(r2.ops.lock_key("目標"), "s:sid-220");
    assert_eq!(r2.ops.lock_key("沒這個視窗"), "n:沒這個視窗");
}

#[test]
fn 互斥鍵_信件來的斜線指令與一般操作共用同一把鎖() {
    let r = wake_rig();
    // 一般操作用 ASN 用的名字佔著位；斜線指令用現名找同一個視窗：要排隊（mod_wait=0 不等），不能直接闖進去
    assert_eq!(r.ops.take_turn(ASN, "rename").1, Turn::First);
    let mut j = job("compact", "");
    j.window = RAW.into();
    let (good, text) = r.ops.command_blocking(&j, "sid-220");
    assert!(!good && text.contains("視窗還在忙") && text.contains("沒執行 /compact"), "{text}");
    // 佔位的人放掉之後，指令才輪得到（鍵也被放掉了，不會留下殘鎖）
    r.ops.inflight.lock().unwrap().clear();
    let (_, text) = r.ops.command_blocking(&j, "sid-220");
    assert!(!text.contains("視窗還在忙"), "{text}");
    assert!(r.ops.inflight.lock().unwrap().is_empty(), "指令做完要放掉鎖");
}

#[test]
fn 互斥鍵_信件來的關掉重複視窗也是同一把鎖() {
    let r = wake_rig();
    assert_eq!(r.ops.take_turn(ASN, "rename").1, Turn::First);
    let (good, text) = r.ops.close_dup(&rig_partners(&r, &[(220, ASN)]), RAW, 220);
    assert!(!good && text.contains("正在處理上一個操作"), "{text}");
    assert!(r.terminated().is_empty(), "排隊中不能動視窗");
}

/// #1908 的出口：換班在等前任寫交接時，本人按「關閉」要放行；現名與 ASN 用的名字叫都一樣（`handing` 與 `inflight` 同一把鍵）。
/// 這裡把目標（合規的現名「目標」）對到另一個名字 T-甲來模擬兩種叫法（正式版合規的現名一定對到自己，這是替以後規則改變多做的保險）。
/// 還原驗證：`HandingGuard` 改回拿 `t.name` 轉小寫當鍵 → 用 T-甲 按關閉變成 Busy，這支變紅
#[test]
fn 換班等待中按關閉_現名與_asn_用的名字叫都放行_其他動作與別的視窗照舊() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    // 換班這個操作本身已佔著位（真實流程是 begin 先搶位再 execute）
    assert_eq!(r.ops.take_turn(ASN, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let told = r.env.told_path.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        s2.lock().unwrap().push((
            ops.take_turn(ASN, "close").1,
            ops.take_turn("目標", "close").1,
            ops.take_turn(ASN, "rename").1,
            ops.close_allowed_during_handoff("close", &ops.lock_key("別人")),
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
    assert!(seen.iter().all(|x| *x == (Turn::CloseDuringHandoff, Turn::CloseDuringHandoff, Turn::Busy, false)), "兩種叫法的關閉都放行、其他動作照排隊、別的視窗不放行：{seen:?}");
    // 換班結束後恢復一次一件
    assert_eq!(r.ops.take_turn(ASN, "close").1, Turn::Busy);
    assert_eq!(r.ops.take_turn("目標", "close").1, Turn::Busy);
}

/// #1908 的出口走到底：等待中本人用 ASN 用的名字按關閉，真的把前任關掉，換班收手、不開新視窗
#[test]
fn 換班等待中按關閉_用_asn_用的名字_真的關掉前任_換班收手() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    assert_eq!(r.ops.take_turn(ASN, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let closed = Arc::new(Mutex::new(None::<OpResult>));
    let c2 = closed.clone();
    let close_op = r.with_partner(mk_op("close", json!({ "id": "op-close", "name": ASN })));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let mut slot = c2.lock().unwrap();
        if slot.is_none() {
            assert_eq!(ops.take_turn(ASN, "close").1, Turn::CloseDuringHandoff, "等待中才放行");
            *slot = Some(ops.execute(&close_op));
        }
    }));
    let res = r.run("handover", json!({}));
    let close = closed.lock().unwrap().take().expect("等待中有收到 close");
    assert_eq!(close.status, "ok", "{}", close.detail);
    assert!(r.terminated().contains(&220), "close 真的把前任關了");
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("被關掉") && res.detail.contains("沒有開新視窗"), "{}", res.detail);
    assert!(r.launched().is_empty(), "不開新視窗");
}
