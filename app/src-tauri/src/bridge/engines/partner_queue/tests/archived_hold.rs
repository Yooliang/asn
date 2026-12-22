use super::*;
use crate::bridge::engines::acp::ADOPTED_FILE;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::known::{test_id, Known, KNOWN_FILE};
use std::collections::HashSet;

fn partners_json(cwd: &Path, rows: &[(&str, &str)]) -> String {
    let c = cwd.to_string_lossy().to_string();
    let list: Vec<Value> = rows.iter().map(|(n, k)| json!({ "name": n, "profile": "grok", "cwd": c, "worker_id": k })).collect();
    json!({ "version": 1, "partners": list }).to_string()
}

fn seal(work: &Path, workers: &[&str]) {
    let f = work.join(KNOWN_FILE);
    let mut k = Known::load(&f, 1000);
    let ids: Vec<(WorkerKey, crate::partner::id::PartnerId)> = workers.iter().map(|w| (WorkerKey::new(w).unwrap(), test_id(w))).collect();
    k.set_archived(ids.iter().map(|(_, id)| id.clone()).collect::<HashSet<_>>());
    k.note_acp_workers(ids, 1000);
    k.save_if_dirty(&f, 1000).unwrap();
}

async fn listed(eng: &AcpEngine) -> Vec<String> {
    let mut v: Vec<String> = eng.list().await.unwrap().into_iter().filter_map(|w| w.worker_id).collect();
    v.sort();
    v
}

#[tokio::test]
async fn _5890_開_asn_時跳過已封存的開新夥伴工作者_取消封存後建回來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let file = work.path().join(PARTNERS_FILE);
    let roster = partners_json(cwd.path(), &[("小格", "k-sealed"), ("小雙", "k-open")]);
    std::fs::write(&file, &roster).unwrap();
    seal(work.path(), &["k-sealed"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["k-open"], "封存的那位不建回：{:?}", logs.lock().unwrap());
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("小格") && l.contains("已封存")).count(), 1);
    eng.poll();
    assert_eq!(listed(&eng).await, ["k-open"], "還在封存：不建回");
    seal(work.path(), &[]);
    eng.poll();
    assert_eq!(listed(&eng).await, ["k-open"], "隔一段時間才重查");
    eng.release_unarchived_at(u64::MAX, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "k-sealed")).await;
    assert_eq!(listed(&eng).await, ["k-open", "k-sealed"]);
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["k-open", "k-sealed"], "不會建第二次");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), roster, "名冊一個字都沒改");
    eng.stop();
}

#[tokio::test]
async fn _5890_開_asn_時跳過已封存的接手工作者_取消封存後下一輪就建回來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let agents = json!({ "workers": [{ "name": "Grok", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "grok", "worker_id": "base-key" }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    let adopted = json!({ "version": 1, "adopted": [{ "name": "接手甲", "session_id": "sess-grok1", "cwd": c, "worker_id": "adopted-key" }] });
    std::fs::write(work.path().join(ADOPTED_FILE), adopted.to_string()).unwrap();
    seal(work.path(), &["adopted-key"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["base-key"], "{:?}", logs.lock().unwrap());
    seal(work.path(), &[]);
    eng.poll();
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "adopted-key")).await;
    assert_eq!(listed(&eng).await, ["adopted-key", "base-key"]);
    assert_eq!(std::fs::read_to_string(work.path().join(ADOPTED_FILE)).unwrap(), adopted.to_string(), "名冊一個字都沒改");
    eng.stop();
}

#[tokio::test]
async fn _5890_開機時名冊讀不到_之後補讀時一樣跳過已封存的() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let file = work.path().join(PARTNERS_FILE);
    std::fs::create_dir(&file).unwrap();
    seal(work.path(), &["k-sealed"]);
    let (eng, seen, _logs) = id_engine(work.path(), &env);
    std::fs::remove_dir(&file).unwrap();
    std::fs::write(&file, partners_json(cwd.path(), &[("小格", "k-sealed"), ("小雙", "k-open")])).unwrap();
    eng.poll();
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    eng.poll();
    assert_eq!(listed(&eng).await, ["k-open"]);
    eng.stop();
}

#[tokio::test]
async fn _5890_封存存檔暫時讀不到時_不把封存中的工作者放出來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小格", "k-sealed"), ("小雙", "k-open")])).unwrap();
    seal(work.path(), &["k-sealed"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let known = work.path().join(KNOWN_FILE);
    std::fs::remove_file(&known).unwrap();
    std::fs::create_dir(&known).unwrap();
    eng.poll();
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["k-open"], "讀不到不能當成取消封存");
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("看不出封存中的工作者取消了沒")).count(), 1, "記一行，不每輪重複：{:?}", logs.lock().unwrap());
    std::fs::remove_dir(&known).unwrap();
    seal(work.path(), &[]);
    eng.release_unarchived_at(u64::MAX, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "k-sealed")).await;
    eng.stop();
}

#[tokio::test]
async fn _5890_取消封存時名字已被另一位用著_不建回也不換掉那一位() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let agents = json!({ "workers": [{ "name": "小格", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "grok", "worker_id": "cfg-key" }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小格", "k-sealed")])).unwrap();
    seal(work.path(), &["k-sealed"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    seal(work.path(), &[]);
    eng.poll();
    assert_eq!(listed(&eng).await, ["cfg-key"]);
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("小格") && l.contains("已被另一位用著")).count(), 1, "{:?}", logs.lock().unwrap());
    eng.stop();
}

fn agents_json(rows: &[(&str, &str)]) -> String {
    let list: Vec<Value> = rows.iter().map(|(n, k)| json!({ "name": n, "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "grok", "worker_id": k })).collect();
    json!({ "workers": list }).to_string()
}

#[tokio::test]
async fn _5958_設定檔手寫的工作者封存後開_asn_不啟動_取消封存後啟動() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let file = work.path().join("agents.json");
    let agents = agents_json(&[("小格", "cfg-sealed"), ("小雙", "cfg-open")]);
    std::fs::write(&file, &agents).unwrap();
    seal(work.path(), &["cfg-sealed"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["cfg-open"], "封存的那位不啟動：{:?}", logs.lock().unwrap());
    assert!(!seen.lock().unwrap().iter().any(|(_, k)| k == "cfg-sealed"), "連驅動都沒開");
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("小格") && l.contains("已封存")).count(), 1);
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["cfg-open"], "還在封存：不啟動");
    seal(work.path(), &[]);
    eng.release_unarchived_at(u64::MAX, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "cfg-sealed")).await;
    assert_eq!(listed(&eng).await, ["cfg-open", "cfg-sealed"]);
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["cfg-open", "cfg-sealed"], "不會啟動第二次");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), agents, "設定檔一個字都沒改");
    eng.stop();
}

#[tokio::test]
async fn _5958_封存存檔讀不到時_設定檔裡封存中的工作者不放出來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join("agents.json"), agents_json(&[("小格", "cfg-sealed"), ("小雙", "cfg-open")])).unwrap();
    seal(work.path(), &["cfg-sealed"]);
    let (eng, seen, _logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let known = work.path().join(KNOWN_FILE);
    std::fs::remove_file(&known).unwrap();
    std::fs::create_dir(&known).unwrap();
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["cfg-open"], "讀不到不能當成取消封存");
    std::fs::remove_dir(&known).unwrap();
    seal(work.path(), &[]);
    eng.release_unarchived_at(u64::MAX, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "cfg-sealed")).await;
    eng.stop();
}

#[tokio::test]
async fn _5958_設定檔的工作者取消封存時名字已被另一位用著_不啟動也不換掉那一位() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join("agents.json"), agents_json(&[("小格", "cfg-sealed")])).unwrap();
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小格", "k-open")])).unwrap();
    seal(work.path(), &["cfg-sealed"]);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["k-open"]);
    seal(work.path(), &[]);
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["k-open"]);
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("小格") && l.contains("已被另一位用著")).count(), 1, "{:?}", logs.lock().unwrap());
    eng.stop();
}

mod check_5983;
