//! #2706：升級後沒再開過的離線夥伴，夥伴目錄沒有它的列（目錄只在看到視窗在線時才建列，升級只接得到舊檔的「對話 → 代號」）。
//! 喚醒要照指令帶的代號、名字與對話接回（回到舊版的做法），多兩道守門：對話紀錄要在、這段對話不能記在別位名下；
//! 開窗前把「這段對話是這一位」交給收發橋，新視窗才拿回同一個代號（收發橋那一側見 bridge/tests/identity_it.rs）。
//! 還原驗證：拿掉 `addressed::unlisted_resume` 的放行 → 第一、二支變紅；拿掉 `refuse_foreign_session` → 「屬於另一位」變紅；
//! 拿掉開窗前的 `note_inherit` → 第一支（待寫清單）變紅。
use super::*;
use crate::partner::id::SessionId;
use crate::partner::store::OLD_SESSIONS_FILE;

const ME: &str = "p_0000000000000000000a";
const OTHER: &str = "p_0000000000000000000b";

fn pid(s: &str) -> PartnerId {
    s.parse().unwrap()
}

fn session(s: &str) -> SessionId {
    s.parse().unwrap()
}

/// 升級帶來的舊「對話 → 代號」檔：只有對照、沒有列（要在目錄讀檔之前放好）
fn old_file(r: &Rig, sid: &str, owner: &str) {
    let body = json!({ "version": 1, "sessions": { sid: { "partner_id": owner, "seen": 5 } } });
    std::fs::write(r.tmp.path().join(OLD_SESSIONS_FILE), body.to_string()).unwrap();
}

/// 有對話紀錄的 rig，目錄讀成了、但沒有 `ME` 這一位的列
fn unlisted_rig() -> Rig {
    let r = resume_rig(Opt::default());
    rig_directory(&r, vec![]);
    assert!(r.ops.directory.lock().unwrap().as_ref().unwrap().get(&pid(ME)).is_none(), "前提：目錄沒有這一位的列");
    r
}

/// 拒絕時不能留下任何東西：沒開窗、沒結束程序、沒交待寫的繼承、沒留「正在開」的登記
fn assert_nothing_happened(r: &Rig, sid: &str) {
    assert!(r.launched().is_empty() && r.env.pi_launched.lock().unwrap().is_empty(), "不能開窗");
    assert!(r.terminated().is_empty(), "不動任何程序");
    assert!(r.ops.take_inherits().is_empty(), "不能交待寫繼承");
    assert!(r.env.claim_opening(sid, &pid(ME)), "不能留下「正在開」的登記");
}

#[test]
fn _2706_沒再開過的離線夥伴_目錄無列_喚醒成功() {
    let r = unlisted_rig();
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let launched = r.launched();
    assert_eq!(launched.len(), 1);
    let argv = &launched[0].2;
    assert!(argv_has(argv, &["--resume", SID]) && argv_has(argv, &["-n", "離線夥伴"]), "照指令帶的名字與對話接回：{argv:?}");
    assert!(r.terminated().is_empty(), "不動任何程序");
    // 開窗前交給收發橋：這段對話是這一位（新視窗出現時才認得回同一個代號）
    assert_eq!(r.ops.take_inherits(), vec![(session(SID), pid(ME))]);
    // 只放行喚醒：同一位沒列的夥伴，其他動作還是做不了
    for op in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
        let res = r.ops.execute(&mk_op(op, json!({ "partner_id": ME, "session_id": SID, "new_name": "新名", "model": "opus" })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_WINDOW), "{op}");
    }
    assert_eq!(r.launched().len(), 1, "其他動作沒有再開窗");
}

#[test]
fn _2706_舊檔有對話_代號相符_放行() {
    let r = resume_rig(Opt::default());
    old_file(&r, SID, ME);
    rig_directory(&r, vec![]);
    let directory = r.ops.directory.lock().unwrap().clone().unwrap();
    assert!(directory.get(&pid(ME)).is_none() && directory.session_holders(&session(SID)) == vec![pid(ME)], "前提：舊檔記著對話屬於這一位、但沒有列");
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!(res.status, "ok", "對話本來就記在這一位名下，不是別人的：{}", res.detail);
    assert_eq!(r.launched().len(), 1);
    assert_eq!(r.ops.take_inherits(), vec![(session(SID), pid(ME))], "相符也照樣交待寫（已記的寫入是原地不動）");
}

#[test]
fn _2706_對話屬於另一位_拒絕不開窗() {
    // 一：目錄裡別位的列記著這段對話
    let r = resume_rig(Opt::default());
    let other = rig_closed(&r, "claude", "別位夥伴", SID);
    assert_ne!(other, pid(ME));
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", SESSION_OWNED));
    assert_nothing_happened(&r, SID);
    // 二：舊對照檔把這段對話記給別位（沒有列）
    let r = resume_rig(Opt::default());
    old_file(&r, SID, OTHER);
    rig_directory(&r, vec![]);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", SESSION_OWNED));
    assert_nothing_happened(&r, SID);
    // 三：句子是白話，沒有檔名、代號、內部名詞
    assert!(!SESSION_OWNED.contains("p_") && !SESSION_OWNED.contains(".json") && SESSION_OWNED.contains("新夥伴"), "{SESSION_OWNED}");
}

#[test]
fn _2706_pi_夥伴也照樣守門與繼承() {
    let sid = SID_A;
    let setup = || {
        let r = rig(Opt::default());
        put_pi_file(&r, sid, sid);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        r
    };
    // 沒列、對話沒記在別位：開窗前交待寫繼承
    let r = setup();
    rig_directory(&r, vec![]);
    let res = resume_as(&r, &pid(ME), "Pi妹妹", sid);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.env.pi_launched.lock().unwrap().len(), 1);
    assert_eq!(r.ops.take_inherits(), vec![(session(sid), pid(ME))]);
    // 對話記在別位名下：不開
    let r = setup();
    old_file(&r, sid, OTHER);
    rig_directory(&r, vec![]);
    let res = resume_as(&r, &pid(ME), "Pi妹妹", sid);
    assert_eq!((res.status, res.detail.as_str()), ("failed", SESSION_OWNED));
    assert_nothing_happened(&r, sid);
}

#[test]
fn _2706_沒對話_沒對話檔_白話失敗() {
    // 沒帶對話編號、編號格式不對（含目錄收不下的太短編號）：說沒有可接回的對話，不開窗
    for bad in ["", "../x", "a b", "abc"] {
        let r = unlisted_rig();
        let res = resume_as(&r, &pid(ME), "離線夥伴", bad);
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_SESSION_ID), "{bad:?}");
        assert_nothing_happened(&r, bad);
    }
    // 編號格式沒問題、本機找不到對話紀錄：照舊說找不到原本的對話紀錄
    let r = rig(Opt::default());
    rig_directory(&r, vec![]);
    let res = resume_as(&r, &pid(ME), "離線夥伴", "sid-no-transcript-1");
    assert_eq!((res.status, res.detail.as_str()), ("failed", NO_RECORD));
    assert_nothing_happened(&r, "sid-no-transcript-1");
    // 句子都是白話：沒有檔名、代號
    for text in [NO_SESSION_ID, NO_RECORD] {
        assert!(!text.contains("p_") && !text.contains(".json") && !text.contains("jsonl"), "{text}");
    }
}

#[test]
fn _2706_目錄有列的喚醒照舊_不查別位_不交待寫繼承() {
    // 目錄有列：行為與修之前一模一樣——對話編號用目錄記的、不做「屬不屬於別位」的檢查、不寫繼承
    let r = resume_rig(Opt::default());
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.ops.take_inherits().is_empty());
    // 還是認不得的代號（格式不對）才會被擋
    let r = resume_rig(Opt::default());
    rig_directory(&r, vec![]);
    let res = r.ops.execute(&mk_op("resume", json!({ "partner_id": "亂寫", "session_id": SID })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::UNKNOWN_PARTNER));
    assert!(r.launched().is_empty());
}
