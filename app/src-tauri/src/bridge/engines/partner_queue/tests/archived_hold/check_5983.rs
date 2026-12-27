use super::super::*;
use crate::bridge::engines::acp::ADOPTED_FILE;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::known::{test_id, Known, KNOWN_FILE};
use std::collections::HashSet;

use super::partners_json;

fn remember(work: &Path, workers: &[&str], archived: &[&str]) {
    let f = work.join(KNOWN_FILE);
    let mut k = Known::load(&f, 1000);
    k.note_acp_workers(workers.iter().map(|w| (WorkerKey::new(w).unwrap(), test_id(w))), 1000);
    k.set_archived(archived.iter().map(|w| test_id(w)).collect::<HashSet<_>>());
    k.save_if_dirty(&f, 1000).unwrap();
}

type Cmds = Arc<Mutex<Vec<(String, String)>>>;

fn waiting_engine(work: &Path, env: &Arc<FakeEnv>) -> (AcpEngine, Ids, Arc<Mutex<Vec<String>>>) {
    let (eng, seen, logs, _) = engine_checked(work, env, false);
    (eng, seen, logs)
}

fn engine_checked(work: &Path, env: &Arc<FakeEnv>, checked: bool) -> (AcpEngine, Ids, Arc<Mutex<Vec<String>>>, Cmds) {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    std::mem::forget(rx);
    let logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let l2 = logs.clone();
    let ctx = EngineCtx {
        log: Arc::new(move |m| l2.lock().unwrap().push(m)),
        work_dir: work.to_path_buf(),
        home: work.to_path_buf(),
        agents_file: work.join("agents.json"),
        env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
        events: tx,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work),
        data_dir: None,
        handoff_dir: None,
    };
    let seen: Ids = Arc::new(Mutex::new(vec![]));
    let cmds: Cmds = Arc::new(Mutex::new(vec![]));
    let (s2, c2) = (seen.clone(), cmds.clone());
    let md: MakeDriver = Arc::new(move |a: DriverArgs| {
        s2.lock().unwrap().push((a.cfg.name.clone(), a.cfg.worker_id.clone()));
        c2.lock().unwrap().push((a.cfg.worker_id.clone(), a.cfg.command.clone()));
        Arc::new(ModelDriver { a, alive: AtomicBool::new(true), hold: Arc::new(AtomicBool::new(false)), fail: false, running: None })
    });
    let eng = AcpEngine::new(ctx, Some(md));
    eng.set_queue_env(env.clone());
    eng.set_archive_checked(checked);
    eng.start();
    (eng, seen, logs, cmds)
}

async fn listed(eng: &AcpEngine) -> Vec<String> {
    let mut v: Vec<String> = eng.list().await.unwrap().into_iter().filter_map(|w| w.worker_id).collect();
    v.sort();
    v
}

#[tokio::test]
async fn _5983_電腦關著時在手機封存的工作者_開_asn_先等封存名單_查到封存的不建回() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小格", "k-sealed"), ("小雙", "k-open")])).unwrap();
    remember(work.path(), &["k-sealed", "k-open"], &[]);
    let (eng, seen, logs) = waiting_engine(work.path(), &env);
    eng.poll();
    assert!(listed(&eng).await.is_empty(), "收發室還沒查完：一位都不建，名單就不會回報，後台那筆封存留著");
    assert!(seen.lock().unwrap().is_empty());
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("先等收發室查完封存名單")).count(), 1, "{:?}", logs.lock().unwrap());
    remember(work.path(), &[], &["k-sealed"]);
    eng.release_unarchived_at(crate::heartbeat::now_ms(), true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "k-open")).await;
    assert_eq!(listed(&eng).await, ["k-open"], "查到封存的那位不建回");
    let l = logs.lock().unwrap().clone();
    assert_eq!(l.iter().filter(|x| x.contains("k-sealed") && x.contains("已封存")).count(), 1, "{l:?}");
    assert!(!l.iter().any(|x| x.contains("已取消封存")), "等查完才建的不是取消封存：{l:?}");
    eng.release_unarchived_at(u64::MAX, true);
    assert_eq!(listed(&eng).await, ["k-open"], "還在封存：之後重查也不建");
    eng.stop();
}

#[tokio::test]
async fn _5983_收發室一直沒查完_等到上限照存檔建回_記一行() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小雙", "k-open")])).unwrap();
    remember(work.path(), &["k-open"], &[]);
    let (eng, seen, logs) = waiting_engine(work.path(), &env);
    eng.release_unarchived_at(crate::heartbeat::now_ms() + 1_000, false);
    assert!(listed(&eng).await.is_empty(), "還在時限內：繼續等");
    eng.release_unarchived_at(crate::heartbeat::now_ms() + 60_000, false);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["k-open"]);
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("封存名單在時限內沒查到")).count(), 1);
    eng.stop();
}

#[tokio::test]
async fn _5983_等著查封存名單時存檔讀不到_等著的照常建回_原本封存中的不放() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小雙", "k-open")])).unwrap();
    remember(work.path(), &["k-open"], &[]);
    let (eng, seen, logs) = waiting_engine(work.path(), &env);
    let known = work.path().join(KNOWN_FILE);
    std::fs::remove_file(&known).unwrap();
    std::fs::create_dir(&known).unwrap();
    eng.release_unarchived_at(crate::heartbeat::now_ms(), true);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(listed(&eng).await, ["k-open"], "跟以前開機時存檔讀不到一樣照常建回：{:?}", logs.lock().unwrap());
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("開 ASN 時等著的照常建回")).count(), 1);
    eng.stop();
}

#[tokio::test]
async fn _5983_等著查封存名單時_不處理開新夥伴的排隊_免得搶走等著的名字() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小雙", "k-open")])).unwrap();
    remember(work.path(), &["k-open"], &[]);
    let (eng, _seen, _logs) = waiting_engine(work.path(), &env);
    let queue = work.path().join(crate::bridge::engines::partner_queue::QUEUE_FILE);
    std::fs::write(&queue, "{}\n").unwrap();
    eng.poll();
    assert!(queue.exists(), "還在等：排隊的請求先不拿");
    eng.release_unarchived_at(crate::heartbeat::now_ms(), true);
    eng.poll();
    assert!(!queue.exists(), "查完就照常處理排隊");
    eng.stop();
}

#[test]
fn _5983_存檔記著每位內建通道工作者的固定編號_九十天沒看到又沒封存才丟() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(KNOWN_FILE);
    remember(d.path(), &["k-a", "k-b"], &[]);
    let week = 8 * 24 * 3_600_000;
    let mut k = Known::load(&f, 1000 + week);
    assert!(k.archived_worker_keys().is_empty(), "還沒封存");
    assert_eq!(k.acp_worker_ids(), [test_id("k-a"), test_id("k-b")].into(), "關機超過七天，認得的列過期了，固定編號還在");
    k.set_archived([test_id("k-a")].into());
    assert_eq!(k.archived_worker_keys(), [WorkerKey::new("k-a").unwrap()].into(), "電腦關著時才封存的，也對得到固定編號");
    k.note_acp_workers([], 1000 + 91 * 24 * 3_600_000);
    assert_eq!(k.acp_worker_ids(), [test_id("k-a")].into(), "九十天沒看到又沒封存的丟掉，封存中的留著");
}

#[tokio::test]
async fn _5983_設定檔手寫的工作者_也等封存名單查完才啟動_查到封存的不啟動() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join("agents.json"), super::agents_json(&[("小格", "cfg-sealed"), ("小雙", "cfg-open")])).unwrap();
    remember(work.path(), &["cfg-sealed", "cfg-open"], &[]);
    let (eng, seen, logs) = waiting_engine(work.path(), &env);
    eng.poll();
    assert!(listed(&eng).await.is_empty(), "還沒查完：設定檔裡有固定編號的也先不啟動");
    assert!(seen.lock().unwrap().is_empty());
    remember(work.path(), &["cfg-sealed", "cfg-open"], &["cfg-sealed"]);
    eng.release_unarchived_at(0, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "cfg-open")).await;
    assert_eq!(listed(&eng).await, ["cfg-open"]);
    let logs = logs.lock().unwrap();
    assert!(!logs.iter().any(|l| l.contains("小雙") && l.contains("取消封存")), "等查完才啟動的不算取消封存：{logs:?}");
    drop(logs);
    eng.stop();
}

#[tokio::test]
async fn _5983_開機等著的接手工作者_查完建回時沿用設定檔那份_grok_設定_即使那位本身封存中() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let agents = json!({ "workers": [{ "name": "Grok", "engine": "acp", "command": "grok-from-agents", "protocol": "acp", "roster_engine": "grok", "worker_id": "base-key" }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    let adopted = json!({ "version": 1, "adopted": [{ "name": "接手甲", "session_id": "sess-grok1", "cwd": c, "worker_id": "adopted-key" }] });
    std::fs::write(work.path().join(ADOPTED_FILE), adopted.to_string()).unwrap();
    remember(work.path(), &["base-key", "adopted-key"], &[]);
    let (eng, seen, logs, cmds) = engine_checked(work.path(), &env, false);
    eng.poll();
    assert!(seen.lock().unwrap().is_empty(), "還沒查完：兩位都先等");
    remember(work.path(), &["base-key", "adopted-key"], &["base-key"]);
    eng.release_unarchived_at(0, true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "adopted-key")).await;
    assert_eq!(listed(&eng).await, ["adopted-key"], "設定檔那位封存中、不啟動：{:?}", logs.lock().unwrap());
    assert_eq!(cmds.lock().unwrap().iter().find(|(k, _)| k == "adopted-key").map(|(_, c)| c.as_str()), Some("grok-from-agents"), "接手的照開機時讀到的設定檔 Grok 建，不改用開新夥伴的預設");
    eng.stop();
}

#[tokio::test]
async fn _5983_存檔讀不到時_只啟動開機等著的_原本封存中的設定檔工作者不放() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join("agents.json"), super::agents_json(&[("小格", "cfg-sealed")])).unwrap();
    let file = work.path().join(PARTNERS_FILE);
    std::fs::create_dir(&file).unwrap();
    remember(work.path(), &["cfg-sealed", "k-open"], &["cfg-sealed"]);
    let (eng, seen, logs, _) = engine_checked(work.path(), &env, true);
    eng.poll();
    assert!(listed(&eng).await.is_empty(), "設定檔那位封存中，名冊讀不到：一位都沒有：{:?}", logs.lock().unwrap());
    eng.set_archive_checked(false);
    std::fs::remove_dir(&file).unwrap();
    std::fs::write(&file, partners_json(cwd.path(), &[("小雙", "k-open")])).unwrap();
    eng.poll();
    assert!(eng.waiting_archive_check(), "補讀到的名冊那位先等封存名單：{:?}", logs.lock().unwrap());
    let known = work.path().join(KNOWN_FILE);
    std::fs::remove_file(&known).unwrap();
    std::fs::create_dir(&known).unwrap();
    eng.release_unarchived_at(crate::heartbeat::now_ms(), true);
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "k-open")).await;
    assert_eq!(listed(&eng).await, ["k-open"], "讀不到不能當成取消封存：{:?}", logs.lock().unwrap());
    assert!(!seen.lock().unwrap().iter().any(|(_, k)| k == "cfg-sealed"));
    eng.stop();
}
