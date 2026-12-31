use super::*;
use crate::bridge::engines::{acp_effort::EFFORTS_FILE, acp_models};

#[tokio::test]
async fn _6998_移除夥伴時_記下的思考強度只刪它那一筆() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let row = |n: &str, k: &str| json!({ "name": n, "profile": "grok", "cwd": c, "worker_id": k });
    std::fs::write(work.path().join(PARTNERS_FILE), json!({ "version": 1, "partners": [row("小格", "k-one"), row("小雙", "k-two")] }).to_string()).unwrap();
    let file = work.path().join(EFFORTS_FILE);
    let key = |k: &str| WorkerKey::new(k).unwrap();
    for k in ["k-one", "k-two"] {
        acp_models::set(&file, &key(k), "low").unwrap();
    }
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| seen.lock().unwrap().len() >= 2).await;
    let admin = eng.acp_admin().unwrap();
    retry(|| admin.remove(&key("k-one"))).await;
    let left = acp_models::read(&file).unwrap();
    assert_eq!(left.keys().map(|k| k.as_str()).collect::<Vec<_>>(), ["k-two"]);
    eng.stop();
}
