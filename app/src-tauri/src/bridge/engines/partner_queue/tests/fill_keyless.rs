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
    assert_eq!(eng.keyless(), KeylessList { removable: vec!["開的舊".to_string(), "接手舊".to_string()], config: vec![], same_name: vec![] }, "寫在設定檔的舊筆清單變空");
    assert_eq!(eng.fill_keyless().unwrap(), 0, "再按一次沒有要補的");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(seen.lock().unwrap().len(), 2, "沒有重建任何夥伴");
    let now = std::fs::read_to_string(work.path().join("agents.json")).unwrap();
    assert!(now.contains("hand-key") && now != files[0].1);
    eng.stop();
}

// 三種結果之 (b)：編號寫進去了、但那位這次載不起來 → 回「已補齊設定，但…沒能放回名單」，設定已補好、不是補編號失敗的那種字串
// 還原驗證：把 load_new_workers 的 failed 計數拿掉（永遠回 Ok），這支會紅
#[tokio::test]
async fn _2702_補好編號但這次沒能放回名單_回專屬白話_設定已補好() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    // 缺編號的那一位，工作資料夾放在一個檔案底下 → 補完編號後載入時建不起資料夾
    let blocker = work.path().join("blocker");
    std::fs::write(&blocker, "x").unwrap();
    let bad_cwd = blocker.join("sub").to_string_lossy().replace('\\', "/");
    let agents = json!({ "workers": [
        { "name": "好的", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": "key-1" },
        { "name": "壞的", "engine": "acp", "command": "x", "protocol": "acp", "cwd": bad_cwd },
    ] }).to_string();
    std::fs::write(work.path().join("agents.json"), &agents).unwrap();
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let err = eng.fill_keyless().unwrap_err();
    assert!(err.starts_with("已補齊設定，但這次沒能放回名單"), "{err}");
    assert!(!err.contains("沒有被改動"), "不是補編號失敗那種字串");
    let now = std::fs::read_to_string(work.path().join("agents.json")).unwrap();
    assert!(now != agents && eng.keyless().config.is_empty(), "設定已補好");
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("補編號後沒能載入")), "原因進 log");
    eng.stop();
}

// 三種結果之 (c)：補編號本身失敗（設定讀不懂）→ 白話原因、設定一個字不動
#[tokio::test]
async fn _2702_補編號本身失敗_回白話原因_設定維持原樣() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let (eng, seen, _) = id_engine(work.path(), &env);
    std::fs::write(work.path().join("agents.json"), "{ 壞掉").unwrap();
    let err = eng.fill_keyless().unwrap_err();
    assert!(err.starts_with("ASN 的設定有格式問題"), "{err}");
    assert_eq!(std::fs::read_to_string(work.path().join("agents.json")).unwrap(), "{ 壞掉");
    let _ = seen;
    eng.stop();
}

// 還原驗證：把 load_new_workers 的「只載入剛補的編號」過濾拿掉（改回所有有編號的），原本就有編號卻起不來的那位會再失敗一次，整個回「沒能放回名單」而紅
#[tokio::test]
async fn _2702_只載入剛補的_原本有編號卻起不來的不拖累這次() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let blocker = work.path().join("blocker");
    std::fs::write(&blocker, "x").unwrap();
    let bad_cwd = blocker.join("sub").to_string_lossy().replace('\\', "/");
    let agents = json!({ "workers": [
        { "name": "好的", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": "key-1" },
        { "name": "原本就起不來", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": "key-2", "cwd": bad_cwd },
        { "name": "新補的", "engine": "acp", "command": "x", "protocol": "acp" },
    ] }).to_string();
    std::fs::write(work.path().join("agents.json"), &agents).unwrap();
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(eng.fill_keyless().unwrap(), 1, "補好 1 位、載入成功，不被原本起不來的那位拖成失敗");
    wait_for(|| seen.lock().unwrap().iter().any(|(n, _)| n == "新補的")).await;
    eng.stop();
}

fn one_worker(spelled: &str) -> Value {
    json!({ "name": spelled, "engine": "acp", "command": "x", "protocol": "acp" })
}

fn roster_row(spelled: &str, cwd: &std::path::Path, key: &str) -> String {
    json!({ "version": 1, "partners": [{ "name": spelled, "profile": "grok", "cwd": cwd.to_string_lossy(), "worker_id": key }] }).to_string()
}

async fn dead_holder_kept(config: Value, roster_text: impl Fn(&std::path::Path) -> String, expect_same: Vec<String>) {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let agents = json!({ "workers": [config] }).to_string();
    std::fs::write(work.path().join("agents.json"), &agents).unwrap();
    let roster = work.path().join(PARTNERS_FILE);
    let before = roster_text(cwd.path());
    std::fs::write(&roster, &before).unwrap();
    let (eng, seen) = model_engine(work.path(), &env, Arc::new(AtomicBool::new(false)), true);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    for _ in 0..200 {
        if eng.list().await.unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(eng.list().await.unwrap().is_empty(), "前提：名冊那位起不來、沒列出");
    assert_eq!(eng.keyless(), KeylessList { removable: vec![], config: vec![], same_name: expect_same }, "同名那筆不列在可以補的，另外列出");
    assert_eq!(eng.fill_keyless().unwrap(), 0);
    assert!(read_partners(&roster).iter().any(|p| p.3 == "old-key"), "名冊舊列不動：{:?}", read_partners(&roster));
    assert_eq!(std::fs::read_to_string(work.path().join("agents.json")).unwrap(), agents, "設定一個字都不動");
    assert!(!std::fs::read_dir(work.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains(".bak")), "沒有建備份");
    eng.stop();
}

async fn running_holder_kept(config: Value, roster_text: impl Fn(&std::path::Path) -> String, expect_same: Vec<String>) {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let agents = json!({ "workers": [config, one_worker("別人")] }).to_string();
    std::fs::write(work.path().join("agents.json"), &agents).unwrap();
    let roster = work.path().join(PARTNERS_FILE);
    std::fs::write(&roster, roster_text(cwd.path())).unwrap();
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, id)| id == "run-key")).await;
    assert_eq!(eng.keyless().same_name, expect_same);
    assert_eq!(eng.keyless().config, vec!["別人".to_string()]);
    assert_eq!(eng.fill_keyless().unwrap(), 1, "只補別人");
    wait_for(|| seen.lock().unwrap().iter().any(|(n, _)| n == "別人")).await;
    let started: Vec<String> = seen.lock().unwrap().iter().map(|(_, id)| id.clone()).filter(|id| id == "run-key").collect();
    assert_eq!(started, vec!["run-key".to_string()], "在名單上的同名夥伴沒有被換掉或重建");
    assert_eq!(eng.list().await.unwrap().len(), 2, "名單上是原本那位加別人，沒有多出或換掉");
    let now: Value = serde_json::from_str(&std::fs::read_to_string(work.path().join("agents.json")).unwrap()).unwrap();
    assert!(now["workers"][0].get("worker_id").is_none(), "同名那筆沒有補");
    assert!(read_partners(&roster).iter().any(|p| p.3 == "run-key"));
    eng.stop();
}

#[tokio::test]
async fn _2717_補編號遇到同名且起不來的舊夥伴_不換掉它_名冊舊列留著_設定不動() {
    dead_holder_kept(one_worker("同名"), |c| roster_row("同名", c, "old-key"), vec!["同名".to_string()]).await;
}

#[tokio::test]
async fn _2717_大小寫不同的同名且起不來_也不換掉() {
    dead_holder_kept(one_worker("Foo"), |c| roster_row("foo", c, "old-key"), vec!["Foo".to_string()]).await;
}

#[tokio::test]
async fn _2717_補編號撞到同名且在名單上的_不換掉它_也不重建() {
    running_holder_kept(one_worker("同名"), |c| roster_row("同名", c, "run-key"), vec!["同名".to_string()]).await;
}

#[tokio::test]
async fn _2717_大小寫不同的同名且在名單上_也不換掉不重建() {
    running_holder_kept(one_worker("Foo"), |c| roster_row("foo", c, "run-key"), vec!["Foo".to_string()]).await;
}

#[tokio::test]
async fn _2702_補編號遇到設定檔內同名重複_重複那筆不補_不動檔() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let agents = json!({ "workers": [
        { "name": "同名", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": "keep-1" },
        { "name": "同名", "engine": "acp", "command": "y", "protocol": "acp" },
    ] }).to_string();
    std::fs::write(work.path().join("agents.json"), &agents).unwrap();
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(eng.fill_keyless().unwrap(), 0, "同名重複的那筆載入器本來就不接受，不補");
    assert_eq!(std::fs::read_to_string(work.path().join("agents.json")).unwrap(), agents);
    eng.stop();
}
