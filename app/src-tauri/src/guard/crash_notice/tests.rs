use super::*;
use std::cell::RefCell;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

const NOW: u64 = 1_800_000_000_000;
const DEAD_PID: u32 = u32::MAX - 1;
fn alive(pid: u32) -> Option<Alive> {
    Some(Alive { pid, t: NOW - 600_000 })
}

fn set_mtime(p: &Path, ms: u64) {
    let f = std::fs::OpenOptions::new().write(true).open(p).unwrap();
    f.set_modified(UNIX_EPOCH + Duration::from_millis(ms)).unwrap();
}

/// 心跳檔留著一個已經不在的程序（當掉的樣子）
fn crashed_dir(heartbeat_ms: u64) -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    super::super::touch_alive(d.path(), DEAD_PID, heartbeat_ms);
    d
}

#[test]
fn 心跳檔的程序已不在_沒有正常結束記號_才算上次意外結束() {
    let j = |a, me, running, installing, quit, relaunched| judge(a, me, NOW, running, installing, quit, relaunched);
    assert_eq!(j(alive(42), 7, false, false, false, false), Last::Crashed, "當掉或被系統中止");
    assert_eq!(j(None, 7, false, false, false, false), Last::Normal, "第一次開（沒有心跳檔）不算");
    assert_eq!(j(alive(7), 7, false, false, false, false), Last::Normal, "心跳檔是自己的");
    assert_eq!(j(alive(42), 7, true, false, false, false), Last::Normal, "舊的還在跑");
    assert_eq!(j(alive(42), 7, false, true, false, false), Last::Normal, "安裝程式動的手");
    assert_eq!(j(alive(42), 7, false, false, true, false), Last::Normal, "使用者按結束、關機、更新都有正常結束記號");
    assert_eq!(j(alive(42), 7, false, false, false, true), Last::Normal, "ASN 自己重開（--after-pid）");
}

#[test]
fn 太久以前的當掉不報_剛才意外關閉才不會說謊() {
    let at = |age: u64| judge(Some(Alive { pid: 42, t: NOW - age }), 7, NOW, false, false, false, false);
    assert_eq!(at(TOO_OLD_MS), Last::Crashed, "剛好 6 小時還算");
    assert_eq!(at(TOO_OLD_MS + 1), Last::TooOld);
    let d = crashed_dir(NOW - 7 * HOUR_MS);
    assert_eq!(mark_if_crashed(d.path(), 7, false, None, NOW), Mark::TooOld(7));
    assert!(!mark_path(d.path()).exists(), "太久以前的不寫記號");
    let l = RefCell::new(Vec::<String>::new());
    boot(d.path(), 7, false, None, NOW, |s| l.borrow_mut().push(s.to_string()));
    assert!(l.borrow().iter().any(|s| s.contains("7 小時前") && s.contains("不通知")), "不能靜默略過：{:?}", l.borrow());
}

#[test]
fn 判定的當下寫記號_正常結束或第一次開不寫() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(mark_if_crashed(d.path(), 7, false, None, NOW), Mark::Not, "沒有心跳檔");
    assert!(!mark_path(d.path()).exists());
    super::super::touch_alive(d.path(), DEAD_PID, NOW - 1000);
    super::super::note_user_quit(d.path());
    assert_eq!(mark_if_crashed(d.path(), 7, false, None, NOW), Mark::Not, "有正常結束記號");
    let _ = std::fs::remove_file(super::super::quit_path(d.path()));
    assert_eq!(mark_if_crashed(d.path(), 7, false, None, NOW), Mark::Written, "當掉：寫記號");
    assert_eq!(std::fs::read_to_string(mark_path(d.path())).unwrap(), NOW.to_string());
}

#[test]
fn 開機順序_先判定再清痕跡_判完心跳檔才換成自己() {
    let d = crashed_dir(NOW - 1000);
    let l = RefCell::new(Vec::<String>::new());
    boot(d.path(), 7, false, None, NOW, |s| l.borrow_mut().push(s.to_string()));
    assert!(mark_path(d.path()).exists(), "先判定才判得出上次當掉（如果先 note_start，心跳檔已被蓋成自己，就什麼都判不出來）");
    assert_eq!(read_alive(d.path()), Some(Alive { pid: 7, t: NOW }), "判完才 note_start：心跳檔換成這個新程序");
    assert!(l.borrow().iter().any(|s| s.contains("意外關閉") && s.contains("通知本人")), "{:?}", l.borrow());
}

#[test]
fn 寫不下通知記號_ui_log_要留一行白話與原文錯誤() {
    let d = crashed_dir(NOW - 1000);
    // 記號的位置已經被一個資料夾占住，寫不進去
    std::fs::create_dir(mark_path(d.path())).unwrap();
    let r = mark_if_crashed(d.path(), 7, false, None, NOW);
    let Mark::Failed(e) = r else { panic!("要回寫入失敗：{r:?}") };
    assert!(!e.is_empty(), "原文錯誤要留下來");
    let l = RefCell::new(Vec::<String>::new());
    boot(d.path(), 7, false, None, NOW, |s| l.borrow_mut().push(s.to_string()));
    let all = l.borrow().clone();
    assert_eq!(all.len(), 1, "{all:?}");
    assert!(all[0].contains("寫不進去") && all[0].contains("不會通知本人"), "{all:?}");
    assert!(all[0].contains('（') && all[0].contains(&e), "原文錯誤放在括號裡：{all:?}");
}

#[test]
fn 剛裝過的記號_心跳之後才裝的不算當掉_判完就刪_過期或比心跳早的不算數() {
    let exe = tempfile::tempdir().unwrap();
    let installed = exe.path().join(INSTALLED_FILE);
    let heartbeat = NOW - 3_600_000;
    let mk = |at: u64| {
        std::fs::write(&installed, "1").unwrap();
        set_mtime(&installed, at);
    };
    // 心跳之後裝的：舊程序是被安裝程式帶走的
    mk(heartbeat + 120_000);
    let d = crashed_dir(heartbeat);
    assert_eq!(mark_if_crashed(d.path(), 7, false, Some(exe.path()), NOW), Mark::Not);
    // 剛好和心跳同一刻也算
    mk(heartbeat);
    assert_eq!(mark_if_crashed(d.path(), 7, false, Some(exe.path()), NOW), Mark::Not);
    // 記號比心跳還早：那次安裝之後程序又跑了一陣才當掉，要報
    mk(heartbeat - 1);
    assert_eq!(mark_if_crashed(d.path(), 7, false, Some(exe.path()), NOW), Mark::Written);
    let _ = std::fs::remove_file(mark_path(d.path()));
    // 超過一天的殘留：當作不存在，不能永遠壓住判定（心跳在記號之前、兩個都很舊：有效的話靜默當沒事，過期的話照規則說「太久以前」）
    let old_hb = crashed_dir(NOW - 30 * HOUR_MS);
    mk(NOW - INSTALLED_STALE_MS - 1);
    assert_eq!(mark_if_crashed(old_hb.path(), 7, false, Some(exe.path()), NOW), Mark::TooOld(30), "超過一天的記號不算數");
    mk(NOW - INSTALLED_STALE_MS);
    assert_eq!(mark_if_crashed(old_hb.path(), 7, false, Some(exe.path()), NOW), Mark::Not, "剛好一天還算");
    // 開機的整段：判完就把記號刪掉，只用一次；沒有「意外關閉」那行
    mk(heartbeat + 1000);
    let l = RefCell::new(Vec::<String>::new());
    boot(d.path(), 7, false, Some(exe.path()), NOW, |s| l.borrow_mut().push(s.to_string()));
    assert!(!installed.exists(), "判完刪掉");
    assert!(!mark_path(d.path()).exists(), "沒有通知");
    assert!(l.borrow().is_empty(), "裝完第一次開：ui.log 沒有「意外關閉」那行：{:?}", l.borrow());
}

#[test]
fn 安裝中記號還有效_也不算當掉() {
    let exe = tempfile::tempdir().unwrap();
    std::fs::write(exe.path().join(INSTALLING_FILE), "1").unwrap();
    let d = crashed_dir(NOW - 1000);
    assert_eq!(mark_if_crashed(d.path(), 7, false, Some(exe.path()), NOW), Mark::Not);
}

#[test]
fn 刪檔刪不掉要記一行_本來就不在不算() {
    let d = tempfile::tempdir().unwrap();
    let l = RefCell::new(Vec::<String>::new());
    let log = |s: &str| l.borrow_mut().push(s.to_string());
    drop_file(&d.path().join("不存在"), "某個檔", &log);
    assert!(l.borrow().is_empty(), "本來就不在：不記");
    std::fs::create_dir(d.path().join("資料夾")).unwrap();
    drop_file(&d.path().join("資料夾"), "某個檔", &log);
    assert_eq!(l.borrow().len(), 1);
    assert!(l.borrow()[0].starts_with("某個檔刪不掉（"), "{:?}", l.borrow());
}

#[test]
fn 開機_剛裝過的記號刪不掉_記一行不當機_心跳照常換成自己() {
    let exe = tempfile::tempdir().unwrap();
    // 記號的位置是個資料夾：刪不掉（和唯讀、被占用同樣是「刪檔失敗」）
    std::fs::create_dir(exe.path().join(INSTALLED_FILE)).unwrap();
    let d = crashed_dir(NOW - 1000);
    let l = RefCell::new(Vec::<String>::new());
    boot(d.path(), 7, false, Some(exe.path()), NOW, |s| l.borrow_mut().push(s.to_string()));
    assert!(l.borrow().iter().any(|s| s.starts_with("安裝完成的記號刪不掉（")), "刪不掉要記一行：{:?}", l.borrow());
    assert_eq!(read_alive(d.path()), Some(Alive { pid: 7, t: NOW }), "刪不掉也照常 note_start，心跳換成這個新程序");
}

#[test]
fn 安裝程式掛勾_裝完留剛裝過的記號_寫不進去不擋安裝_檔名一致() {
    let nsh = include_str!("../../../installer-hooks.nsh").replace("\r\n", "\n");
    let start = nsh.find("!macro NSIS_HOOK_POSTINSTALL\n").expect("少了 NSIS_HOOK_POSTINSTALL");
    let rest = &nsh[start..];
    let post = &rest[..rest.find("!macroend").unwrap()];
    let marker = format!("\"$INSTDIR\\{INSTALLED_FILE}\"");
    let open = post.find(&format!("FileOpen $R9 {marker} w")).expect("POSTINSTALL 要寫剛裝過的記號");
    assert!(post.contains("Push $R9") && post.contains("Pop $R9"), "不弄亂範本的暫存器");
    assert!(post[..open].contains("ClearErrors"), "開檔前先清錯誤旗標");
    assert!(post[open..].contains("${IfNot} ${Errors}") && post[open..].contains("ClearErrors"), "開不了只是不寫，結束前把錯誤旗標清掉，不擋安裝");
    assert!(!post.contains("MessageBox") && !post.contains("Abort"), "寫不進去不跳框、不中止");
    assert!(post.contains(&format!("Delete \"$INSTDIR\\{INSTALLING_FILE}\"")), "守護用的安裝中記號照舊裝完就刪（不受影響）");
    // 新版沒開過就解除安裝：剛裝過的記號也要刪，不然安裝資料夾清不乾淨
    let start = nsh.find("!macro NSIS_HOOK_POSTUNINSTALL\n").expect("少了 NSIS_HOOK_POSTUNINSTALL");
    let rest = &nsh[start..];
    assert!(rest[..rest.find("!macroend").unwrap()].contains(&format!("Delete \"$INSTDIR\\{INSTALLED_FILE}\"")), "解除安裝時刪剛裝過的記號");
}

#[test]
fn 後台回覆怎麼處理() {
    assert!(matches!(step_of(Ok((200, json!({"notify": "sent"})))), Step::Done(l) if l.contains("已請後台通知本人") && !l.contains("notify")));
    assert!(matches!(step_of(Ok((200, json!({"notify": "rate_limited"})))), Step::Done(l) if l.contains("不再重複通知")));
    assert!(matches!(step_of(Ok((200, json!({"notify": "skipped"})))), Step::Done(l) if l.contains("沒有綁定擁有者")));
    assert!(matches!(step_of(Ok((200, json!({"notify": "failed"})))), Step::Retry(l) if l.contains("寄通知失敗")), "後台寄通知失敗不能當成已通知");
    assert!(matches!(step_of(Ok((200, json!({})))), Step::Done(l) if l.contains("沒見過的結果")));
    for s in [403, 404, 500, 400] {
        assert!(matches!(step_of(Ok((s, json!({})))), Step::Done(l) if l.contains(&s.to_string())), "{s} 只記一行不重試");
    }
    for s in [502, 503, 504] {
        assert!(matches!(step_of(Ok((s, json!({})))), Step::Retry(_)), "{s} 暫時性");
    }
    assert!(matches!(step_of(Err("連不上".into())), Step::Retry(l) if l.contains("連不上")));
}

fn run(dir: &Path, now: &AtomicU64, answers: Vec<Result<(u16, Value), String>>) -> (usize, Vec<String>, u64) {
    let calls = AtomicUsize::new(0);
    let slept = AtomicU64::new(0);
    let logs = std::sync::Mutex::new(Vec::new());
    let answers = std::sync::Mutex::new(answers.into_iter());
    futures_lite_block(send_pending(
        dir,
        || now.load(Ordering::SeqCst),
        || {
            calls.fetch_add(1, Ordering::SeqCst);
            let a = answers.lock().unwrap().next().unwrap_or(Err("沒有更多回覆".into()));
            async move { a }
        },
        |ms| {
            slept.fetch_add(ms, Ordering::SeqCst);
            now.fetch_add(ms, Ordering::SeqCst);
            async {}
        },
        |l| logs.lock().unwrap().push(l.to_string()),
    ));
    (calls.load(Ordering::SeqCst), logs.into_inner().unwrap(), slept.load(Ordering::SeqCst))
}

fn futures_lite_block<F: Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
}

#[test]
fn 沒有記號就不呼叫後台() {
    let d = tempfile::tempdir().unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), vec![]);
    assert_eq!((calls, logs.len()), (0, 0));
}

#[test]
fn 連不上就重試_送出後刪記號_只送一次() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, slept) = run(d.path(), &AtomicU64::new(NOW), vec![Err("timeout".into()), Ok((200, json!({"notify": "sent"})))]);
    assert_eq!(calls, 2);
    assert_eq!(slept, RETRY_MS);
    assert_eq!(logs.len(), 2);
    assert!(!mark_path(d.path()).exists(), "送出後記號刪掉，下次啟動不會再送");
    let (calls, _, _) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((200, json!({})))]);
    assert_eq!(calls, 0, "記號沒了就不再叫");
}

#[test]
fn 後台寄通知失敗_記號留著再試_不當成已通知() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, slept) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((200, json!({"notify": "failed"}))), Ok((200, json!({"notify": "sent"})))]);
    assert_eq!(calls, 2, "failed 之後要再試");
    assert_eq!(slept, RETRY_MS);
    assert!(logs[0].contains("寄通知失敗"), "{logs:?}");
    assert!(!mark_path(d.path()).exists());
}

#[test]
fn 舊後台回_404_只記一行不重試() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((404, json!({})))]);
    assert_eq!((calls, logs.len()), (1, 1));
    assert!(logs[0].contains("404"));
    assert!(!mark_path(d.path()).exists());
}

#[test]
fn 記號內容壞掉_刪掉並記一行_不是每次啟動都靜默略過() {
    let d = tempfile::tempdir().unwrap();
    for bad in ["abc", "", "12x", "-5"] {
        std::fs::write(mark_path(d.path()), bad).unwrap();
        let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((200, json!({"notify": "sent"})))]);
        assert_eq!(calls, 0, "壞記號不叫後台：{bad:?}");
        assert_eq!(logs.len(), 1, "要記一行：{bad:?} {logs:?}");
        assert!(logs[0].contains("壞了") && logs[0].contains("不再通知"), "{logs:?}");
        assert!(!mark_path(d.path()).exists(), "壞記號要刪掉：{bad:?}");
    }
}

#[test]
fn 記號讀不出來_記一行並試著刪掉() {
    let d = tempfile::tempdir().unwrap();
    // 記號的位置是個資料夾：讀不了、也刪不掉，兩件事都要說
    std::fs::create_dir(mark_path(d.path())).unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((200, json!({"notify": "sent"})))]);
    assert_eq!(calls, 0);
    assert!(logs.iter().any(|l| l.contains("讀不出來")), "{logs:?}");
    assert!(logs.iter().any(|l| l.contains("刪不掉")), "刪不掉也要說：{logs:?}");
}

#[test]
fn 一小時還送不出就放棄並記一行() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW + GIVE_UP_MS + 1), vec![]);
    assert_eq!(calls, 0);
    assert!(logs[0].contains("一小時"));
    assert!(!mark_path(d.path()).exists());
    // 一直連不上：每分鐘試一次，最後放棄
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), (0..200).map(|_| Err("down".to_string())).collect());
    assert!(calls >= 59 && calls <= 62, "{calls}");
    assert!(logs.last().unwrap().contains("一小時"));
}
