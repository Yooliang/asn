use super::*;

#[tokio::test]
async fn _1917_codex_換了登入的帳號_讀取用的程序要重開_沒換就不動() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "updatedAt": 3000})], &[CA], true, false, &[]);
    let login = d.path().join("codex-home/auth.json");
    std::fs::write(&login, "{}").unwrap();
    let h = codex_eh(&cx, &[]).await;
    let started = || cx.calls().iter().filter(|c| c["method"] == "initialize").count();
    let look = || async {
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        h.set.refresh_all().await;
    };
    look().await;
    let before = started();
    look().await;
    assert_eq!(started(), before, "同一個登入不重開");
    std::fs::write(&login, "{\"other\":1}").unwrap();
    look().await;
    look().await;
    assert_eq!(started(), before + 1);
}
