use super::*;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

const NOW: u64 = 1_800_000_000_000;
fn alive(pid: u32) -> Option<Alive> {
    Some(Alive { pid, t: NOW - 600_000 })
}

#[test]
fn 心跳檔的程序已不在_沒有正常結束記號_才算上次意外結束() {
    assert!(crashed_last_time(alive(42), 7, false, false, false, false), "當掉或被系統中止");
    assert!(!crashed_last_time(None, 7, false, false, false, false), "第一次開（沒有心跳檔）不算");
    assert!(!crashed_last_time(alive(7), 7, false, false, false, false), "心跳檔是自己的");
    assert!(!crashed_last_time(alive(42), 7, true, false, false, false), "舊的還在跑");
    assert!(!crashed_last_time(alive(42), 7, false, true, false, false), "安裝程式動的手");
    assert!(!crashed_last_time(alive(42), 7, false, false, true, false), "使用者按結束、關機、更新都有正常結束記號");
    assert!(!crashed_last_time(alive(42), 7, false, false, false, true), "ASN 自己重開（--after-pid）");
}

#[test]
fn 判定的當下寫記號_正常結束或第一次開不寫() {
    let d = tempfile::tempdir().unwrap();
    assert!(!mark_if_crashed(d.path(), 7, false, false, NOW), "沒有心跳檔");
    assert!(!mark_path(d.path()).exists());
    // 心跳檔的 pid 取一個不可能存在的值
    super::super::touch_alive(d.path(), u32::MAX - 1, NOW - 1000);
    super::super::note_user_quit(d.path());
    assert!(!mark_if_crashed(d.path(), 7, false, false, NOW), "有正常結束記號");
    let _ = std::fs::remove_file(super::super::quit_path(d.path()));
    assert!(mark_if_crashed(d.path(), 7, false, false, NOW), "當掉：寫記號");
    assert_eq!(std::fs::read_to_string(mark_path(d.path())).unwrap(), NOW.to_string());
}

#[test]
fn 後台回覆怎麼處理() {
    assert!(matches!(step_of(Ok((200, json!({"notify": "sent"})))), Step::Done(l) if l.contains("notify=sent")));
    assert!(matches!(step_of(Ok((200, json!({"notify": "rate_limited"})))), Step::Done(l) if l.contains("rate_limited")));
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
fn 舊後台回_404_只記一行不重試() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(mark_path(d.path()), NOW.to_string()).unwrap();
    let (calls, logs, _) = run(d.path(), &AtomicU64::new(NOW), vec![Ok((404, json!({})))]);
    assert_eq!((calls, logs.len()), (1, 1));
    assert!(logs[0].contains("404"));
    assert!(!mark_path(d.path()).exists());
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
