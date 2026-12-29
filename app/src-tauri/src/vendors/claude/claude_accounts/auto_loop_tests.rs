use super::tests::{cj, cred, emails, login, setup};
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Lines = Arc<Mutex<Vec<String>>>;

fn run_rounds(h: &Path, rounds: usize, lines: &Lines) -> Vec<AutoOutcome> {
    let home = h.to_path_buf();
    run_with(h, rounds, lines, move || home.clone())
}

fn run_with(h: &Path, rounds: usize, lines: &Lines, home_of: impl Fn() -> PathBuf + Clone + Send + 'static) -> Vec<AutoOutcome> {
    let events: Arc<Mutex<Vec<AutoOutcome>>> = Default::default();
    let (ev, ln) = (events.clone(), lines.clone());
    let (data, over) = (h.join("data"), h.join("over"));
    let started = Arc::new(AtomicUsize::new(0));
    let count = started.clone();
    let counted = move || if count.fetch_add(1, Ordering::SeqCst) < rounds { home_of() } else { over.clone() };
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let ran = rt.block_on(async move {
        let done = async {
            while started.load(Ordering::SeqCst) <= rounds {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::select! {
            biased;
            _ = done => true,
            _ = auto_loop_with(data, Duration::ZERO, Duration::from_millis(20), counted, move |o| ev.lock().unwrap().push(o.clone()), move |l| ln.lock().unwrap().push(l)) => false,
            _ = tokio::time::sleep(Duration::from_secs(60)) => false,
        }
    });
    rt.shutdown_background();
    assert!(ran, "一分鐘內沒跑完 {rounds} 輪");
    let out = events.lock().unwrap().clone();
    out
}

#[test]
fn 換帳號後穩定了就存進帳號庫_原本的帳號還在() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    assert_eq!(emails(h), vec!["a@x.test"]);
    let lines: Lines = Default::default();
    let events = run_rounds(h, 4, &lines);
    assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
    assert!(events.contains(&AutoOutcome::Added("b@x.test".into())), "{events:?}");
    assert!(lines.lock().unwrap().iter().any(|l| l.contains("已自動加入 b@x.test")));
}

#[test]
fn 登入檔還在變就不加入_停下來才加入() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B0");
    let (hp, n) = (h.to_path_buf(), Arc::new(AtomicUsize::new(0)));
    let lines: Lines = Default::default();
    run_with(h, 10, &lines, move || {
        let k = n.fetch_add(1, Ordering::Relaxed);
        std::fs::write(cred_path(&hp), cred(&format!("B{k}"))).unwrap();
        hp.clone()
    });
    assert_eq!(emails(h), vec!["a@x.test"], "還在變的時候不能存");
    run_rounds(h, 4, &lines);
    assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
}

#[test]
fn 已經在庫的帳號不重複加入() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    let before = std::fs::read(dir_of_cred(h)).unwrap();
    let lines: Lines = Default::default();
    let events = run_rounds(h, 8, &lines);
    assert!(events.is_empty() && lines.lock().unwrap().is_empty(), "{events:?}");
    assert_eq!(emails(h), vec!["a@x.test"]);
    assert_eq!(std::fs::read(dir_of_cred(h)).unwrap(), before);
}

fn dir_of_cred(h: &Path) -> PathBuf {
    store_root(h).join(email_dir_name("a@x.test")).join(CRED)
}

#[test]
fn 沒有登入檔什麼都不做也不吵() {
    let d = setup();
    let h = d.path();
    let lines: Lines = Default::default();
    let events = run_rounds(h, 8, &lines);
    assert!(events.is_empty() && lines.lock().unwrap().is_empty());
    assert!(!store_root(h).exists());
}

#[test]
fn 加入失敗記一行原文_同一個原因不重複_不含權杖() {
    let d = setup();
    let h = d.path();
    login(h, "u-b", "b@x.test", "B1");
    std::fs::create_dir_all(h.join(".asn")).unwrap();
    std::fs::write(store_root(h), "擋住").unwrap();
    let lines: Lines = Default::default();
    let events = run_rounds(h, 8, &lines);
    assert!(events.is_empty());
    let got = lines.lock().unwrap().clone();
    assert_eq!(got.len(), 1, "連續同一個原因只記一次：{got:?}");
    assert!(got[0].starts_with("帳號自動加入沒成功："), "{got:?}");
    let real = AccErr::from(std::fs::create_dir_all(store_root(h).join("x")).unwrap_err()).to_string();
    assert!(got[0].contains(&real), "記錄要帶原文：{got:?} 原因：{real}");
    for secret in ["FAKE-ACCESS", "FAKE-REFRESH"] {
        assert!(!got[0].contains(secret), "{got:?}");
    }
}

#[test]
fn 自動加入走共用的帳號鎖_別人佔著就等() {
    let d = setup();
    let h = d.path();
    login(h, "u-b", "b@x.test", "B1");
    let held = lock_for_test("test_auto_join");
    let home = h.to_path_buf();
    let joining = std::thread::spawn(move || run_rounds(&home, 4, &Default::default()));
    std::thread::sleep(Duration::from_millis(1200));
    assert!(emails(h).is_empty(), "鎖被佔著時不能寫入");
    drop(held);
    joining.join().unwrap();
    assert_eq!(emails(h), vec!["b@x.test"]);
}

#[test]
fn 無視窗版啟動帳號背景工作時一併啟動自動加入_間隔與電腦版同一份() {
    let headless = crate::settings::src_scan::module_source("accounts/headless_acct.rs");
    let desktop = crate::settings::src_scan::module_source("lib/setup.rs");
    let shared = "claude_accounts::AUTO_FIRST, claude_accounts::auto_every()";
    assert!(headless.contains("claude_accounts::auto_loop_with(") && headless.contains(shared), "無視窗版沒啟動自動加入");
    let join = headless.lines().find(|l| l.contains("tokio::join!(")).expect("找不到 join");
    assert!(join.contains("auto") && join.contains("quota"), "{join}");
    assert!(desktop.contains("claude_accounts::auto_loop(") && desktop.contains(shared));
    if crate::envc::get("ASN_CLAUDE_AUTO_MS").is_none() {
        assert_eq!((AUTO_FIRST, auto_every()), (Duration::from_secs(15), Duration::from_secs(60)));
    }
}

#[test]
fn 權杖是庫裡另一個帳號的_帳號資訊卻是新帳號_半換狀態不存() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    std::fs::write(cj_path(h), cj("u-b", "b@x.test")).unwrap();
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    let lines: Lines = Default::default();
    let events = run_rounds(h, 8, &lines);
    assert!(events.iter().all(|e| !matches!(e, AutoOutcome::Added(_))), "{events:?}");
    assert_eq!(emails(h), vec!["a@x.test"], "不能把甲的權杖存在乙名下");
    assert_eq!(std::fs::read(store_root(h).join(email_dir_name("a@x.test")).join(CRED)).unwrap(), cred("A1").into_bytes());
    assert!(!store_root(h).join(email_dir_name("b@x.test")).exists());
    login(h, "u-b", "b@x.test", "B1");
    run_rounds(h, 4, &lines);
    assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
}
