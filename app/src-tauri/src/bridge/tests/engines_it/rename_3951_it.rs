use super::*;

#[tokio::test]
async fn _3951_改名_寫在agents_json的也能改_撞到沒開起來的名字被擋_重啟後新名還在() {
    let off = json!({ "name": "佔名", "worker_id": "wid-off", "engine": "acp", "command": "node", "enabled": false });
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({})), off])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    h.put_pull(to_agent(1, "Gemini", "一")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
    wait_not_busy(&admin, "Gemini").await;
    let before = std::fs::read_to_string(h.work.path().join("agents.json")).unwrap();
    let e = rename_blocking(&admin, "Gemini", "佔名").await.unwrap_err();
    assert!(e.contains("同名"), "撞到設定檔裡沒開起來的名字也要擋：{e}");
    assert_eq!(std::fs::read_to_string(h.work.path().join("agents.json")).unwrap(), before, "擋下時設定檔不動");
    let r = rename_blocking(&admin, "Gemini", "小雙").await.unwrap();
    assert_eq!((r["old_name"].as_str(), r["new_name"].as_str()), (Some("Gemini"), Some("小雙")));
    assert!(admin.has_worker("小雙") && !admin.has_worker("Gemini"), "工作者清單換成新名字");
    let after = std::fs::read_to_string(h.work.path().join("agents.json")).unwrap();
    assert_eq!(after.replace("\"小雙\"", "\"Gemini\"").replace("\"cwd\": \"workers/Gemini\",", ""), before, "設定檔只換那一列的名字並釘住原資料夾，固定編號 wid-Gemini 不變");
    let renamed = read_json(&h, engines::acp_renames::RENAMES_FILE);
    assert_eq!((renamed["renamed"][0]["from"].as_str(), renamed["renamed"][0]["worker_id"].as_str()), (Some("Gemini"), Some("wid-Gemini")), "{renamed}");
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "小雙", |_| true).await;
    assert!(!admin.has_worker("Gemini"), "重啟後照設定檔的新名建回來");
    let cwd = admin.info("小雙").unwrap()["cwd"].as_str().unwrap().replace('\\', "/");
    assert!(cwd.ends_with("/workers/Gemini"), "沒寫 cwd 的列改名重啟後工作資料夾不變：{cwd}");
}
