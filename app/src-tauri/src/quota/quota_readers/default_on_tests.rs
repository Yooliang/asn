use super::*;
use super::tests::{write_settings, NOW};

async fn tick_once(home: &Path, gates: &mut Gates) {
    tick(home, home, gates, &AgyEnv::default(), NOW, None, &|_| {}).await;
}

#[test]
fn 畫面資料帶這台有沒有裝_grok_跟開窗用同一個判斷() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(view(d.path())["grok_installed"], json!(crate::agent_tools::resolve_binary("grok").is_some()));
}

#[test]
fn grok_缺新欄位是開_舊欄位不讀_關掉就是關() {
    let d = tempfile::tempdir().unwrap();
    assert!(load_settings(d.path()).grok_usage, "沒有檔案");
    write_settings(d.path(), r#"{"grok":false}"#);
    assert!(load_settings(d.path()).grok_usage, "舊欄位的 false 不影響");
    write_settings(d.path(), r#"{"grok_usage":false}"#);
    assert!(!load_settings(d.path()).grok_usage);
}

#[test]
fn claude_額外帳號_缺新欄位是開_舊欄位不讀_關掉就是關_換新仍預設關() {
    let d = tempfile::tempdir().unwrap();
    let s = load_settings(d.path());
    assert!(s.extra_claude_usage && !s.extra_claude_refresh, "沒有檔案");
    write_settings(d.path(), r#"{"extra_claude":false}"#);
    let s = load_settings(d.path());
    assert!(s.extra_claude_usage && !s.extra_claude_refresh, "舊欄位的 false 不影響");
    write_settings(d.path(), r#"{"extra_claude_usage":false,"extra_claude_refresh":true}"#);
    let s = load_settings(d.path());
    assert!(!s.extra_claude_usage && !s.extra_claude_refresh);
}

#[tokio::test]
async fn grok_新欄位關掉就不跑_舊欄位的_false_照跑() {
    let d = tempfile::tempdir().unwrap();
    let mut gates = Gates::default();
    write_settings(d.path(), r#"{"grok_usage":false}"#);
    tick_once(d.path(), &mut gates).await;
    assert_eq!(gates.grok, Gate::default());
    write_settings(d.path(), r#"{"grok":false}"#);
    tick_once(d.path(), &mut gates).await;
    assert_ne!(gates.grok, Gate::default(), "沒有登入資料也算走過一次，之後照退避");
    assert!(!gates.grok.due(NOW + 60_000, None), "下一分鐘不重打");
}

#[tokio::test]
async fn claude_額外帳號_新欄位關掉就不跑_舊欄位的_false_照跑() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join(".claude-quota").join("a");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(".credentials.json"), "{}").unwrap();
    let mut gates = Gates::default();
    write_settings(d.path(), r#"{"grok_usage":false,"extra_claude_usage":false}"#);
    tick_once(d.path(), &mut gates).await;
    assert!(gates.extra_claude.is_empty());
    write_settings(d.path(), r#"{"grok_usage":false,"extra_claude":false}"#);
    tick_once(d.path(), &mut gates).await;
    let mark = crate::claude_extra::modified_ms(&dir);
    assert!(!gates.extra_claude["a"].due(NOW + 365 * 24 * 3_600_000, mark), "沒有權杖：不連網，憑證檔沒變就不再試");
}
