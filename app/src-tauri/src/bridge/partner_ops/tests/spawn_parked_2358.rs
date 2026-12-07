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
    *r.env.launch_err.lock().unwrap() = Some((format!("內建終端已開，但沒能登記這扇視窗：{PARKED_MSG}"), true));
    let res = r.run("handover", json!({ "note": "先看 PR 12。" }));
    assert_eq!(res.status, "ok", "新視窗已出現就是成功，不能被逾時的錯誤蓋成失敗：{}", res.detail);
    assert!(!res.detail.contains("重開失敗") && !res.detail.contains("沒能登記"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["session_id"].as_str(), Some("sid-new"));
    assert_eq!(r.launched().len(), 1, "只開一次，不另外再開第二份");
}

#[test]
fn _2358_換班接手_開窗格逾時已暫時接不回_一直沒出現_回未確認_不是失敗_文案不誘導重按() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    *r.env.appear.lock().unwrap() = None;
    *r.env.launch_err.lock().unwrap() = Some((format!("內建終端已開，但沒能登記這扇視窗：{PARKED_MSG}"), true));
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
