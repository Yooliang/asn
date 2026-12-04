//! 接回與遠端操作：同一位夥伴是同一把鎖（鍵是夥伴代號，含斜線指令）、#1908「換班等待中按關閉」的出口放行、
//! 名字不合規又關了視窗的接回維持拒絕並講能做的事。視窗現名「my partner」不合規，目錄記的顯示名是「T-甲」。
use super::*;
use crate::launch::resume_name::CLOSED_NAME_RULE_TEXT;

const RAW: &str = "my partner";
const ASN: &str = "T-甲";

/// 喚醒用的 rig：220 現名改成 my partner（不合規，對話編號 sid-220）
fn wake_rig() -> Rig {
    let r = resume_rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", RAW, "idle", r.work.to_str().unwrap());
    r
}

// ---- 喚醒：撞名 ----

#[test]
fn 喚醒_撞名_別段對話的活視窗現名照擋() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["離線夥伴", "目標"]);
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

// ---- 互斥鍵：夥伴代號，指令帶哪個名字都是同一把鎖 ----

#[test]
fn 互斥鍵_同一位夥伴是同一把鎖() {
    let r = wake_rig();
    let ids = rig_partners(&r, &[(220, ASN), (231, "別人")]);
    let (me, other) = (ids[0].to_string(), ids[1].to_string());
    assert_eq!(r.ops.take_turn(&me, "rename"), (me.clone(), Turn::First), "鍵是夥伴代號，不是名字");
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::Busy);
    assert_eq!(r.ops.take_turn(&me, "close").1, Turn::Busy, "沒在換班等待，關閉也要排隊");
    assert_eq!(r.ops.take_turn(&other, "model").1, Turn::First, "別位不受影響");
    // 放掉之後才搶得到
    r.ops.release(std::slice::from_ref(&me));
    assert_eq!(r.ops.take_turn(&me, "model").1, Turn::First);
}

#[test]
fn 互斥鍵_信件來的斜線指令與一般操作共用同一把鎖() {
    let r = wake_rig();
    let mine = rig_partners(&r, &[(220, ASN)]).remove(0);
    // 一般操作佔著這一位；指著同一位的斜線指令要排隊（mod_wait=0 不等），不能直接闖進去
    assert_eq!(r.ops.take_turn(&mine.to_string(), "rename").1, Turn::First);
    let mut j = job("compact", "");
    j.partner = mine;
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
    let ids = rig_partners(&r, &[(220, ASN)]);
    assert_eq!(r.ops.take_turn(&ids[0].to_string(), "rename").1, Turn::First);
    let (good, text) = r.ops.close_dup(&ids, &DisplayName::new(RAW), 220);
    assert!(!good && text.contains("正在處理上一個操作"), "{text}");
    assert!(r.terminated().is_empty(), "排隊中不能動視窗");
}

/// #1908 的出口：換班在等前任寫交接時，本人按「關閉」要放行（`handing` 與 `inflight` 同一把鍵：夥伴代號）。
/// 還原驗證：`HandingGuard` 改回拿 `t.name` 當鍵 → 按關閉變成 Busy，這支變紅
#[test]
fn 換班等待中按關閉_同一位放行_其他動作與別位照舊() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let ids = rig_partners(&r, &[(220, "目標"), (231, "別人")]);
    let (me, other) = (ids[0].to_string(), ids[1].to_string());
    // 換班這個操作本身已佔著位（真實流程是 begin 先搶位再 execute）
    assert_eq!(r.ops.take_turn(&me, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (s2, me2) = (seen.clone(), me.clone());
    let told = r.env.told_path.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        s2.lock().unwrap().push((
            ops.take_turn(&me2, "close").1,
            ops.take_turn(&me2, "rename").1,
            ops.close_allowed_during_handoff("close", &other),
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
    assert!(seen.iter().all(|x| *x == (Turn::CloseDuringHandoff, Turn::Busy, false)), "這一位的關閉放行、其他動作照排隊、別位不放行：{seen:?}");
    // 換班結束後恢復一次一件
    assert_eq!(r.ops.take_turn(&me, "close").1, Turn::Busy);
}

/// #1908 的出口走到底：等待中本人按關閉，真的把前任關掉，換班收手、不開新視窗
#[test]
fn 換班等待中按關閉_真的關掉前任_換班收手() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let me = rig_partners(&r, &[(220, "目標")]).remove(0).to_string();
    assert_eq!(r.ops.take_turn(&me, "handover").1, Turn::First);
    let ops = r.ops.clone();
    let closed = Arc::new(Mutex::new(None::<OpResult>));
    let c2 = closed.clone();
    let close_op = r.with_partner(mk_op("close", json!({ "id": "op-close", "name": "目標" })));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let mut slot = c2.lock().unwrap();
        if slot.is_none() {
            assert_eq!(ops.take_turn(&me, "close").1, Turn::CloseDuringHandoff, "等待中才放行");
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
