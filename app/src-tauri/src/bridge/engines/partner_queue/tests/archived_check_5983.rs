use super::*;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::known::{test_id, Known, KNOWN_FILE};
use std::collections::HashSet;

fn partners_json(cwd: &Path, rows: &[(&str, &str)]) -> String {
    let c = cwd.to_string_lossy().to_string();
    let list: Vec<Value> = rows.iter().map(|(n, k)| json!({ "name": n, "profile": "grok", "cwd": c, "worker_id": k })).collect();
    json!({ "version": 1, "partners": list }).to_string()
}

fn remember(work: &Path, workers: &[&str], archived: &[&str]) {
    let f = work.join(KNOWN_FILE);
    let mut k = Known::load(&f, 1000);
    for w in workers {
        k.touch(&test_id(w), w, "acp", 1000);
    }
    k.note_acp_workers(workers.iter().map(|w| (WorkerKey::new(w).unwrap(), test_id(w))));
    k.set_archived(archived.iter().map(|w| test_id(w)).collect::<HashSet<_>>());
    k.save_if_dirty(&f, 1000).unwrap();
}

fn waiting_engine(work: &Path, env: &Arc<FakeEnv>) -> (AcpEngine, Ids, Arc<Mutex<Vec<String>>>) {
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
    let s2 = seen.clone();
    let md: MakeDriver = Arc::new(move |a: DriverArgs| {
        s2.lock().unwrap().push((a.cfg.name.clone(), a.cfg.worker_id.clone()));
        Arc::new(ModelDriver { a, alive: AtomicBool::new(true), hold: Arc::new(AtomicBool::new(false)), fail: false })
    });
    let eng = AcpEngine::new(ctx, Some(md));
    eng.set_queue_env(env.clone());
    eng.set_archive_checked(false);
    eng.start();
    (eng, seen, logs)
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
    remember(work.path(), &["k-sealed", "k-open"], &["k-sealed"]);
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

#[test]
fn _5983_存檔記著每位內建通道工作者的固定編號_不只封存中的() {
    let d = tempfile::tempdir().unwrap();
    remember(d.path(), &["k-a", "k-b"], &[]);
    let k = Known::load(&d.path().join(KNOWN_FILE), 2000);
    assert!(k.archived_worker_keys().is_empty(), "還沒封存");
    let mut k = k;
    k.set_archived([test_id("k-a")].into());
    assert_eq!(k.archived_worker_keys(), [WorkerKey::new("k-a").unwrap()].into(), "電腦關著時才封存的，也對得到固定編號");
    let mut gone = Known::default();
    gone.note_acp_workers([(WorkerKey::new("k-x").unwrap(), test_id("k-x"))]);
    gone.set_archived(HashSet::new());
    assert!(gone.archived_worker_keys().is_empty());
    let f = d.path().join("gone.json");
    gone.save_if_dirty(&f, 3000).unwrap();
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert!(raw.get("archived_workers").is_none(), "存檔裡已不認得、也沒封存的不留：{raw}");
}
