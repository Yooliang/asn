use super::*;
use super::tests::{write_settings, NOW};

async fn tick_once(home: &Path, gates: &mut Seats) {
    tick(home, home, gates, NOW, None, &|_| {}).await;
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

#[tokio::test]
async fn grok_新欄位關掉就不跑_舊欄位的_false_照跑() {
    let d = tempfile::tempdir().unwrap();
    let mut gates = Seats::default();
    write_settings(d.path(), r#"{"grok_usage":false}"#);
    tick_once(d.path(), &mut gates).await;
    assert!(!gates.contains_key("grok"));
    write_settings(d.path(), r#"{"grok":false}"#);
    tick_once(d.path(), &mut gates).await;
    assert_ne!(gates["grok"].gate, Gate::default(), "沒有登入資料也算走過一次，之後照退避");
    assert!(!gates["grok"].gate.due(NOW + 60_000, None), "下一分鐘不重打");
}

#[tokio::test]
async fn grok_退避中登入檔出現或改過就下一輪讀_沒變照舊退避() {
    let d = tempfile::tempdir().unwrap();
    let mut gates = Seats::default();
    let minute = 60_000;
    tick_once(d.path(), &mut gates).await;
    let waiting = gates["grok"].gate.clone();
    tick(d.path(), d.path(), &mut gates, NOW + minute, None, &|_| {}).await;
    assert_eq!(gates["grok"].gate, waiting, "沒有登入檔：照退避");
    let file = d.path().join(".grok").join("auth.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "{}").unwrap();
    tick(d.path(), d.path(), &mut gates, NOW + 2 * minute, None, &|_| {}).await;
    assert_ne!(gates["grok"].gate, waiting, "登入檔出現：下一輪就讀");
    let waiting = gates["grok"].gate.clone();
    tick(d.path(), d.path(), &mut gates, NOW + 3 * minute, None, &|_| {}).await;
    assert_eq!(gates["grok"].gate, waiting, "登入檔沒變：照退避");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    std::fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
    tick(d.path(), d.path(), &mut gates, NOW + 4 * minute, None, &|_| {}).await;
    assert_ne!(gates["grok"].gate, waiting, "登入檔改過：下一輪就讀");
}
