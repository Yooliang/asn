//! #2706：升級後沒再開過的離線夥伴，夥伴目錄沒有它的列（目錄只在看到視窗在線時才建列，升級只接得到舊檔的「對話 → 代號」）。
//! 喚醒要照指令帶的代號、名字與對話接回（回到舊版的做法），多兩道守門：對話紀錄要在、這段對話不能記在別位名下；
//! 開窗前把「這段對話是這一位」交給收發橋，新視窗才拿回同一個代號（收發橋那一側見 bridge/tests/identity_it.rs）。
//! 還原驗證：拿掉 `addressed::unlisted_resume` 的放行 → 第一、二支變紅；拿掉 `refuse_foreign_session` → 「屬於另一位」變紅；
//! 拿掉開窗前的 `note_inherit` → 第一支（待寫清單）變紅。
//! 目錄存檔暫時讀不到（`Retrying`）時列與對話對照都是空的，有兩道各自要求「存檔讀成」的守門：
//! 兩道都拿掉 → 「暫時讀不到」那三支（含「守門自己也不信沒讀成的目錄」）全部變紅；
//! 只拿掉 `refuse_foreign_session` 那道 → 「守門自己也不信沒讀成的目錄」變紅；
//! 只拿掉 `addressed::unlisted_resume` 那道 → `addressed.rs` 的「目錄存檔還沒讀成」變紅（這裡兩支被另一道接住，所以仍綠）。
//! 目錄存檔是較新版本寫的（`Locked`）這次啟動不再讀、再按也不會好，所以回另一句不可重試的「先更新」：
//! `addressed::not_ready_reason` 把 `Locked` 改回跟暫時讀不到同一句 → 「較新版本寫的」那支變紅。
use super::*;
use crate::bridge::core::DirectoryToken;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::SessionId;
use crate::partner::store::{DiskState, OLD_SESSIONS_FILE, PARTNER_DIRECTORY_FILE};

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
    r.env.release_opening(sid, &pid(ME));
}

/// 存檔暫時讀不到的目錄：在存檔的路徑放一個同名資料夾，目錄讀不成（`Retrying`），列與對話對照都是空的。
/// 回（rig, 目錄, 權杖, 世代）；之後用 `settle` 把資料夾拿掉重讀，就是「存檔讀成了」
fn retrying_rig() -> (Rig, PartnerDirectory, DirectoryToken, u64) {
    let r = resume_rig(Opt::default());
    std::fs::create_dir(r.tmp.path().join(PARTNER_DIRECTORY_FILE)).unwrap();
    let token = DirectoryToken::for_test();
    let directory = PartnerDirectory::new(&token);
    let generation = directory.claim_generation(&token);
    directory.load(&token, generation, r.tmp.path(), 1);
    assert_eq!(directory.disk_state(), DiskState::Retrying, "前提：存檔暫時讀不到");
    assert!(directory.get(&pid(ME)).is_none() && directory.session_holders(&session(SID)).is_empty(), "前提：讀不成時目錄什麼都沒有");
    r.ops.set_directory(directory.clone());
    (r, directory, token, generation)
}

/// 存檔是較新版本寫的目錄（`Locked`）：列與對話對照一樣是空的，而且這次啟動不再重讀。回（rig, 目錄, 權杖, 世代）
fn locked_rig() -> (Rig, PartnerDirectory, DirectoryToken, u64) {
    let r = resume_rig(Opt::default());
    std::fs::write(r.tmp.path().join(PARTNER_DIRECTORY_FILE), json!({ "version": 2, "whatever": [] }).to_string()).unwrap();
    let token = DirectoryToken::for_test();
    let directory = PartnerDirectory::new(&token);
    let generation = directory.claim_generation(&token);
    directory.load(&token, generation, r.tmp.path(), 1);
    assert_eq!(directory.disk_state(), DiskState::Locked, "前提：存檔是較新版本寫的");
    assert!(directory.get(&pid(ME)).is_none() && directory.session_holders(&session(SID)).is_empty(), "前提：目錄什麼都沒有");
    r.ops.set_directory(directory.clone());
    (r, directory, token, generation)
}

/// 存檔讀得到了：拿掉擋路的資料夾，下一輪重讀
fn settle(r: &Rig, directory: &PartnerDirectory, token: &DirectoryToken, generation: u64) {
    std::fs::remove_dir(r.tmp.path().join(PARTNER_DIRECTORY_FILE)).unwrap();
    directory.load(token, generation, r.tmp.path(), 2);
    assert_eq!(directory.disk_state(), DiskState::Ready, "前提：存檔讀成了");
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
fn _2706_目錄存檔暫時讀不到_喚醒沒列的夥伴不開窗_回可重試的一句_讀成後照實判斷() {
    let (r, directory, token, generation) = retrying_rig();
    // 這段對話其實記在別位名下（舊對照檔），但存檔讀不到、目錄看不出來：不能因為「沒看到別人」就放行
    old_file(&r, SID, OTHER);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::DIRECTORY_NOT_READY));
    assert_nothing_happened(&r, SID);
    // 只有喚醒換成這一句；其他動作的答案不變
    for op in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
        let res = r.ops.execute(&mk_op(op, json!({ "partner_id": ME, "session_id": SID, "new_name": "新名", "model": "opus" })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_WINDOW), "{op}");
    }
    // 句子是白話、講得出怎麼辦，沒有檔名、代號、內部名詞
    let text = addressed::DIRECTORY_NOT_READY;
    assert!(text.contains("稍後再試") && !text.contains("p_") && !text.contains(".json") && !text.contains("目錄"), "{text}");
    // 存檔讀成之後再按一次：這時看得到對話記在別位名下，照實拒絕（沒有因為先前讀不到而錯放）
    settle(&r, &directory, &token, generation);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", SESSION_OWNED));
    assert_nothing_happened(&r, SID);
}

#[test]
fn _2706_目錄存檔暫時讀不到_再按一次就會好() {
    let (r, directory, token, generation) = retrying_rig();
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::DIRECTORY_NOT_READY));
    assert_nothing_happened(&r, SID);
    // 存檔讀成了、對話沒有記在別位名下：同一個喚醒這次就開窗，並交待寫繼承
    settle(&r, &directory, &token, generation);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
    assert_eq!(r.ops.take_inherits(), vec![(session(SID), pid(ME))]);
}

#[test]
fn _2706_守門自己也不信沒讀成的目錄() {
    // 開窗前的對話守門不靠前一關替它把關：目錄沒讀成（或根本沒接）就是「判斷不了」，一律不開、回可重試的一句
    let (r, directory, token, generation) = retrying_rig();
    let refused = r.ops.refuse_foreign_session(&pid(ME), Some(&session(SID))).expect("目錄沒讀成時不放行");
    assert_eq!((refused.status, refused.detail.as_str()), ("failed", addressed::DIRECTORY_NOT_READY));
    let unattached = rig(Opt::default());
    let refused = unattached.ops.refuse_foreign_session(&pid(ME), Some(&session(SID))).expect("沒接目錄也不放行");
    assert_eq!((refused.status, refused.detail.as_str()), ("failed", addressed::DIRECTORY_NOT_READY));
    // 目錄有列的喚醒（沒有要繼承的對話）不查
    assert!(r.ops.refuse_foreign_session(&pid(ME), None).is_none());
    // 讀成了：沒記在別位名下就放行
    settle(&r, &directory, &token, generation);
    assert!(r.ops.refuse_foreign_session(&pid(ME), Some(&session(SID))).is_none());
}

#[test]
fn _2706_目錄存檔是較新版本寫的_喚醒不開窗_回先更新的那一句_再按也不會好() {
    let (r, directory, token, generation) = locked_rig();
    // 這段對話其實記在別位名下（舊對照檔），但存檔是較新版本寫的、目錄看不出來：不能因為「沒看到別人」就放行
    old_file(&r, SID, OTHER);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::DIRECTORY_TOO_NEW));
    assert_nothing_happened(&r, SID);
    // 開窗前的對話守門自己也回這一句
    let refused = r.ops.refuse_foreign_session(&pid(ME), Some(&session(SID))).expect("存檔是較新版本寫的時不放行");
    assert_eq!((refused.status, refused.detail.as_str()), ("failed", addressed::DIRECTORY_TOO_NEW));
    // 只有喚醒換成這一句；其他動作與壞代號的答案不變
    for op in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
        let res = r.ops.execute(&mk_op(op, json!({ "partner_id": ME, "session_id": SID, "new_name": "新名", "model": "opus" })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_WINDOW), "{op}");
    }
    let res = r.ops.execute(&mk_op("resume", json!({ "partner_id": "亂寫", "session_id": SID })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::UNKNOWN_PARTNER), "壞代號");
    // 再按一次、下一輪重讀：還是這一句。`Locked` 這次啟動不會自己好，不能回叫人稍後再試的那一句
    directory.load(&token, generation, r.tmp.path(), 2);
    assert_eq!(directory.disk_state(), DiskState::Locked);
    let res = resume_as(&r, &pid(ME), "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", addressed::DIRECTORY_TOO_NEW));
    assert_ne!(addressed::DIRECTORY_TOO_NEW, addressed::DIRECTORY_NOT_READY);
    assert_nothing_happened(&r, SID);
    // 句子是白話、講得出怎麼辦，沒有檔名、代號、內部名詞，也不叫人稍後再試
    let text = addressed::DIRECTORY_TOO_NEW;
    assert!(text.contains("先更新") && !text.contains("稍後再試") && !text.contains("p_") && !text.contains(".json") && !text.contains("目錄"), "{text}");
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
