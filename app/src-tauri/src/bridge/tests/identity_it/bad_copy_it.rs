//! #2479 一審修正：目錄存檔是壞檔時，改名保留一份再重建；收發照常，log 寫保留的檔名。
use super::*;

#[tokio::test]
async fn 目錄壞檔_改名保留一份_log_寫保留的檔名_收發照常() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, "壞掉了{").unwrap();
    let mut core = rig.core(T0);
    assert_eq!(core.log.count("partner-directory.json unreadable: not used, kept as partner-directory.json.bad"), 1);
    core.refresh_roster(T0).await;
    assert!(id_of(&core).is_some(), "收發照常，視窗有代號");
    assert_eq!(std::fs::read_to_string(rig.work.path().join("partner-directory.json.bad")).unwrap(), "壞掉了{", "壞檔原樣保留");
    assert!(serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap()).is_ok(), "新檔是好的");
}
