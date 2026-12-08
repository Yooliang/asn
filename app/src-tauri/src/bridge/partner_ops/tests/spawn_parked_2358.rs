//! #2358：開終端窗格逾時、但窗格已記成「暫時接不回」交背景接回時，換班、喚醒、換模型的重開不能當失敗。
//! 開窗回 Err 時用假環境的 `launch_err`：(錯誤字串, 是不是暫時接不回)；視窗有沒有出現照 `appear`（模擬背景接回了沒有）。
//! 還原驗證：三處（換班與改名共用的 `reopen`、喚醒、換模型）都不認 `launch_parked` 旗標（一律當失敗）→ 換班 2 支、喚醒、換模型紅，
//! 「真的開不起來」那支（沒有旗標）仍綠；各處單獨還原則各自那一支紅。
use super::*;

/// 開窗格逾時、已記成「暫時接不回」交背景接回時開窗回的錯誤（原句）
const PARKED_MSG: &str = "終端服務回應得比較慢，這位夥伴的終端稍後會自己接回來，不用重開";

#[test]
fn _2358_換班接手_開窗格逾時但已記成暫時接不回_新視窗後來出現_算成功_不是沒有成功() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));   // 真的開窗層對 Parked 不套「沒能記下」那句，假環境也只放白話
    let res = r.run("handover", json!({ "note": "先看 PR 12。" }));
    assert_eq!(res.status, "ok", "新視窗已出現就是成功，不能被逾時的錯誤蓋成失敗：{}", res.detail);
    assert!(!res.detail.contains("重開失敗") && !res.detail.contains("沒能記下"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["session_id"].as_str(), Some("sid-new"));
    assert_eq!(r.launched().len(), 1, "只開一次，不另外再開第二份");
}

#[test]
fn _2358_換班接手_開窗格逾時已暫時接不回_一直沒出現_回未確認_不是失敗_文案不誘導重按() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    *r.env.appear.lock().unwrap() = None;
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let res = r.run("handover", json!({ "note": "先看 PR 12。" }));
    assert_eq!(res.status, "unconfirmed", "等不到不是失敗：{}", res.detail);
    assert!(!res.detail.contains("重開失敗") && !res.detail.contains("再按一次") && !res.detail.contains("不用重開"), "{}", res.detail);
    assert_eq!(r.launched().len(), 1, "只開一次，不另外再開第二份");
}

#[test]
fn _2358_換班接手_真的開不起來_沒有暫時接不回的旗標_照舊回失敗() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    *r.env.launch_err.lock().unwrap() = Some(("終端服務開窗格逾時，而且分不出哪個是剛開的視窗，請到終端服務確認後再重開這位夥伴".into(), false));
    let res = r.run("handover", json!({ "note": "先看 PR 12。" }));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("原視窗已關閉，但重開失敗"), "{}", res.detail);
}

#[test]
fn _2358_切換模型_開窗格逾時已記成暫時接不回_視窗後來出現算成功_一直沒出現回未確認_真失敗照舊() {
    // 後來出現：成功
    let r = rig(Opt::default());
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    // 一直沒出現：未確認，不是失敗
    let r = rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    // 真失敗（沒有暫時接不回的旗標）：照舊失敗
    let r = rig(Opt::default());
    *r.env.launch_err.lock().unwrap() = Some(("終端服務開窗格逾時，而且分不出哪個是剛開的視窗".into(), false));
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("重開失敗"), "{}", res.detail);
}

#[test]
fn _2358_喚醒_開窗格逾時已記成暫時接不回_視窗後來出現算成功_一直沒出現回未確認_真失敗照舊() {
    // 後來出現：成功
    let r = resume_rig(Opt::default());
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    // 一直沒出現：未確認，開窗登記解除，本人之後再喚醒不會被擋
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    assert_eq!(resume_as(&r, &id, "離線夥伴", SID).status, "unconfirmed");
    assert!(r.env.claim_opening(SID, &id), "沒上線就解除了登記");
    // 真失敗（沒有暫時接不回的旗標）：照舊失敗
    let r = resume_rig(Opt::default());
    *r.env.launch_err.lock().unwrap() = Some(("終端服務開窗格逾時，而且分不出哪個是剛開的視窗".into(), false));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("開不起來"), "{}", res.detail);
}

// pi 夥伴走另一條開窗路（launch_pi_session），同一個毛病（#2846）。還原驗證：喚醒、接手任一處不認 `launch_parked` 旗標，各自那一支紅

/// 關著的 pi「Pi妹妹」：對話檔與啟動設定都在
fn pi_resume_rig() -> Rig {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    r
}

#[test]
fn _2846_pi_喚醒_開窗格逾時已記成暫時接不回_後來登記上算成功_一直沒出現回未確認_真失敗照舊() {
    // 後來出現：成功
    let r = pi_resume_rig();
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let res = resume(&r, "Pi妹妹", SID_A);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.env.pi_launched.lock().unwrap().len(), 1, "只開一次");
    // 一直沒出現：未確認，開窗登記解除
    let r = pi_resume_rig();
    r.env.pi_launch_registers.store(false, Ordering::SeqCst);
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
    let res = resume_as(&r, &id, "Pi妹妹", SID_A);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    assert!(r.env.claim_opening(SID_A, &id), "沒上線就解除了登記");
    // 真失敗（沒有暫時接不回的旗標）：照舊失敗
    let r = pi_resume_rig();
    r.env.pi_launch_registers.store(false, Ordering::SeqCst);
    *r.env.launch_err.lock().unwrap() = Some(("終端服務開窗格逾時，而且分不出哪個是剛開的視窗".into(), false));
    let res = resume(&r, "Pi妹妹", SID_A);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("pi 沒開起來"), "{}", res.detail);
}

#[test]
fn _2846_pi_接手_開窗格逾時已記成暫時接不回_後來登記上算成功_一直沒出現回未確認_真失敗照舊() {
    let take_over = |registers: bool, parked: bool| {
        let r = rig(Opt::default());
        let pid = put_user_pi(&r, &[(SID_A, NOW)]);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        r.env.pi_launch_registers.store(registers, Ordering::SeqCst);
        *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), parked));
        r.run("handover", json!({ "name": format!("pi #{pid}（前景）") }))
    };
    let res = take_over(true, true);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let res = take_over(false, true);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    let res = take_over(false, false);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("新的沒開起來"), "{}", res.detail);
}
