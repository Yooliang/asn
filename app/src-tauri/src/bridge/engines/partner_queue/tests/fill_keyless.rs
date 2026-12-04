//! #2702：使用者確認後替設定檔補編號，新夥伴回到名單。
use super::*;

// 還原驗證：把 fill_keyless 的 load_new_workers 呼叫拿掉，「補完新夥伴出現一次」會紅；把 load_new_workers 的「已在跑就略過」拿掉，現有夥伴會被重複建、驅動數變 3 而紅
#[tokio::test]
async fn _2702_補完編號後新夥伴回到名單一次_現有夥伴不重建_再按一次沒有新增() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let files = keyless_files(work.path(), cwd.path());
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(seen.lock().unwrap().len(), 1, "前提：只有手寫新在跑");
    assert_eq!(eng.keyless().config, vec!["手寫舊".to_string()], "前提：手寫舊缺編號");
    assert_eq!(eng.fill_keyless().unwrap(), 1);
    wait_for(|| seen.lock().unwrap().len() >= 2).await;
    let mut names: Vec<String> = eng.list().await.unwrap().into_iter().map(|w| w.name).collect();
    names.sort();
    assert_eq!(names, vec!["手寫新".to_string(), "手寫舊".to_string()], "兩位各出現一次");
    assert_eq!(eng.keyless(), KeylessList { removable: vec!["開的舊".to_string(), "接手舊".to_string()], config: vec![] }, "寫在設定檔的舊筆清單變空");
    assert_eq!(eng.fill_keyless().unwrap(), 0, "再按一次沒有要補的");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(seen.lock().unwrap().len(), 2, "沒有重建任何夥伴");
    let now = std::fs::read_to_string(work.path().join("agents.json")).unwrap();
    assert!(now.contains("hand-key") && now != files[0].1);
    eng.stop();
}
