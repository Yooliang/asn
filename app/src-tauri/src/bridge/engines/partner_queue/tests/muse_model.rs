use super::*;

struct MuseEnv {
    allow: PathBuf,
    program: String,
}

impl QueueEnv for MuseEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let muse = Profile { label: "Muse".into(), command: "node".into(), args: vec![self.program.clone()], engine: "muse-code".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        Ok(LaunchConfig { profiles: HashMap::from([("muse".to_string(), muse)]), cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.allow.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

async fn asked_for(model: &str, offered: &str) -> Seen {
    let (first, _) = asked_then_reopened(model, offered, offered).await;
    first
}

type Seen = (Option<String>, Option<String>);

async fn asked_then_reopened(model: &str, offered: &str, later: &str) -> (Seen, Seen) {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let program = work.path().join("fake-muse.mjs");
    let worker = json!(fake_worker());
    let install = |list: &str| std::fs::write(&program, format!("import {{ pathToFileURL }} from 'node:url'\nprocess.env.FAKE_ACP_OPTIONS = '{list}'\nawait import(pathToFileURL({worker}).href)\n")).unwrap();
    install(offered);
    std::fs::write(work.path().join(QUEUE_FILE), format!("{}\n", queue_line_model("muse", "小繆", cwd.path(), model))).unwrap();
    let first = run_once(work.path(), cwd.path(), &program).await;
    install(later);
    (first, run_once(work.path(), cwd.path(), &program).await)
}

async fn run_once(work: &Path, cwd: &Path, program: &Path) -> Seen {
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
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
    let eng = AcpEngine::new(ctx, None);
    eng.set_queue_env(Arc::new(MuseEnv { allow: cwd.to_path_buf(), program: program.display().to_string() }));
    eng.start();
    eng.poll();
    let admin = ByShown(eng.acp_admin().unwrap());
    for _ in 0..400 {
        if admin.info("小繆").is_some_and(|i| i["pid"].as_u64().is_some_and(|p| p > 0)) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let shown = admin.info("小繆").and_then(|i| i["model"].as_str().map(String::from));
    let kept = newest_key(work).and_then(|k| models_of(work).get(&k).cloned());
    eng.stop();
    (shown, kept)
}

#[tokio::test]
async fn 開_muse_時指定的型號_套上了才記下_沒套上就顯示它真正在用的() {
    let some = |m: &str| Some(m.to_string());
    let two = "muse-spark-1.2,muse-ember-1.1";
    assert_eq!(asked_for("muse-ember-1.1", two).await, (some("muse-ember-1.1"), some("muse-ember-1.1")));
    assert_eq!(asked_for("muse-gone-1", two).await, (some("muse-spark-1.2"), None));
    let (shown, kept) = asked_for("muse-ember-1.1", "").await;
    assert!(shown.is_none_or(|m| m.is_empty()) && kept.is_none(), "它沒說有哪些型號，就不能說已經換好");
}

#[tokio::test]
async fn 記住的型號_重開後_muse_已經沒有_顯示它真正在用的() {
    let some = |m: &str| Some(m.to_string());
    let (first, again) = asked_then_reopened("muse-ember-1.1", "muse-spark-1.2,muse-ember-1.1", "muse-spark-1.2").await;
    assert_eq!(first.0, some("muse-ember-1.1"));
    assert_eq!(again.0, some("muse-spark-1.2"));
}
