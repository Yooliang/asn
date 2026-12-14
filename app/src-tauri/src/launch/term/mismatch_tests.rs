use super::*;

fn prompt(text: &str) -> PromptText {
    PromptText { text: text.to_string(), complete: true, only_too_long: false, bind: String::new(), countdown_allowed: true }
}

fn boxed(clock: &str, question: &str) -> Shape {
    let text = format!("Bash command\n  rm -rf 秘密資料夾\n Claude Code will automatically block this request in {clock}, to avoid holding up an unattended session\n{question}\n 1. Yes");
    shape(&prompt(&text), "o", true, "r")
}

#[test]
fn 倒數句沒被排除時_指出是哪一行_不帶畫面內容() {
    keep("甲", boxed("1:46", " Run it?"));
    let out = explain("甲", &boxed("1:45", " Run it?"));
    assert!(out.contains("當時=有、沒排除、現在=有、沒排除"), "{out}");
    assert!(out.contains("不同 1 行 [第3行 "), "{out}");
    assert!(!out.contains("秘密") && !out.contains("rm -rf"), "{out}");
}

#[test]
fn 倒數句被排除時_兩次一樣() {
    keep("乙", boxed("1:46", " Do you want to proceed?"));
    let out = explain("乙", &boxed("1:45", " Do you want to proceed?"));
    assert!(out.contains("當時=有、已排除"), "{out}");
    assert!(out.contains("不同 0 行"), "{out}");
}

#[test]
fn 沒有當時紀錄要講明() {
    let out = explain("沒出過", &boxed("1:46", " Run it?"));
    assert!(out.starts_with("沒有出框當時的紀錄"), "{out}");
}

#[test]
fn 守門_手機作答兩條路比對不符都要記() {
    let src = include_str!("screen_actions.rs").replace("\r\n", "\n");
    assert_eq!(src.matches("mismatch::report(").count(), 2);
    assert_eq!(src.matches("mismatch::note(").count(), 2);
    for log in [include_str!("../../view/perm_remote.rs"), include_str!("../../view/ask_local.rs")] {
        assert!(log.contains("mismatch_detail("), "寫進 term-remote.log 的那一行要帶上原因");
    }
}

#[test]
fn 原因只附一次_沒有不符就原樣() {
    let p = prompt("Bash command\n Run it?\n 1. Yes");
    keep("丙", shape(&p, "o", true, "r"));
    let why = explain("丙", &shape(&p, "o2", true, "r"));
    WHY.lock().unwrap().push_back(("丙".to_string(), why));
    assert!(logged_detail("丙", "沒有送出").starts_with("沒有送出；倒數句"));
    assert_eq!(logged_detail("丙", "沒有送出"), "沒有送出");
}

#[test]
fn 同一個框換了二十次雜湊_問第一個仍指得出第幾行不同() {
    for i in 0..20 {
        keep(&format!("丁{i}"), boxed(&format!("1:{:02}", 40 - i), " Run it?"));
    }
    let out = explain("丁0", &boxed("1:00", " Run it?"));
    assert!(out.contains("不同 1 行 [第3行 "), "{out}");
}
