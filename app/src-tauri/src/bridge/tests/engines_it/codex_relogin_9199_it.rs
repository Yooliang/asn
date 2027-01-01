use super::codex_probe_8734_it::engine;
use super::*;
use crate::bridge::engines::Engine;

fn starts(cx: &Cx) -> usize {
    cx.calls().iter().filter(|c| c["method"] == "initialize").count()
}

async fn status(e: &engines::codex::CodexEngine) -> String {
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let all = e.list().await.unwrap();
    all.iter().find(|w| w.session_id.as_deref() == Some(CA)).unwrap().status.clone().unwrap()
}

async fn logged_out(d: &Path) -> (Cx, engines::codex::CodexEngine) {
    let (cx, e, _) = engine(d, &[]);
    std::fs::write(d.join("codex-home/auth.json"), "{}").unwrap();
    assert_ne!(status(&e).await, "login-required");
    cx.set_state(|s| s["login"] = json!("revoked"));
    assert_eq!(status(&e).await, "login-required");
    (cx, e)
}

#[tokio::test]
async fn _9199_重新登入以後_不用寄信也不用重開_名單自己恢復() {
    let d = tempfile::tempdir().unwrap();
    let (cx, e) = logged_out(d.path()).await;
    assert_eq!(status(&e).await, "login-required");
    assert_eq!(starts(&cx), 1, "登入檔沒動就不重開 Codex 的程式");
    cx.set_state(|s| s["login"] = json!(true));
    assert_eq!(status(&e).await, "login-required", "開著的那支 Codex 記著舊的答案");
    std::fs::write(d.path().join("codex-home/auth.json"), "{\"new\":1}").unwrap();
    assert_ne!(status(&e).await, "login-required");
    assert_eq!(starts(&cx), 2);
    let running = || std::fs::read_to_string(d.path().join("engine.pids")).unwrap_or_default().lines().count();
    for _ in 0..200 {
        if running() == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(running(), 1, "換掉的那支 Codex 要關掉");
}

#[tokio::test]
async fn _9199_登入檔換了還是沒登入_只重問一次_照樣寫要重新登入() {
    let d = tempfile::tempdir().unwrap();
    let (cx, e) = logged_out(d.path()).await;
    std::fs::remove_file(d.path().join("codex-home/auth.json")).unwrap();
    for _ in 0..3 {
        assert_eq!(status(&e).await, "login-required");
    }
    assert_eq!(starts(&cx), 2);
}

#[tokio::test]
async fn _9199_登入不存在檔案裡的_寄信時重問_登入好了就收得到() {
    let d = tempfile::tempdir().unwrap();
    let (cx, e) = logged_out(d.path()).await;
    cx.set_state(|s| s["login"] = json!(true));
    e.start();
    e.deliver(&uid(1), "視窗甲", "在嗎").unwrap();
    let mut n = 0;
    while cx.queues().is_empty() && n < 200 {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        n += 1;
    }
    assert_eq!(cx.queues().len(), 1);
}
