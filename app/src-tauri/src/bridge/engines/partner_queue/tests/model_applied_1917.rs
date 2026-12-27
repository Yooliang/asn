use super::*;

struct ProgramEnv {
    profile: &'static str,
    allow: PathBuf,
    program: PathBuf,
}

impl QueueEnv for ProgramEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let p = Profile { label: self.profile.into(), command: "node".into(), args: vec![self.program.display().to_string()], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        Ok(LaunchConfig { profiles: HashMap::from([(self.profile.to_string(), p)]), cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.allow.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

struct Computer {
    work: tempfile::TempDir,
    cwd: tempfile::TempDir,
    profile: &'static str,
}

impl Computer {
    fn asked(profile: &'static str, model: &str) -> Computer {
        let c = Computer { work: tempfile::tempdir().unwrap(), cwd: tempfile::tempdir().unwrap(), profile };
        std::fs::write(c.work.path().join(QUEUE_FILE), format!("{}\n", queue_line_model(profile, "小試", c.cwd.path(), model))).unwrap();
        c
    }

    fn program(&self, vars: Value) -> PathBuf {
        let work = self.work.path();
        let program = work.join("program.mjs");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(if self.profile == "deepseek" { "fake-acp-options.mjs" } else { "fake-acp-worker.mjs" });
        std::fs::write(&program, format!("import {{ pathToFileURL }} from 'node:url'\nObject.assign(process.env, {{ FAKE_ACP_STATE: {} }}, {vars})\nawait import(pathToFileURL({}).href)\n", json!(work), json!(fixture))).unwrap();
        program
    }

    async fn run(&self, vars: Value) -> (String, Option<String>) {
        self.run_then_restart(vars, None).await
    }

    async fn run_then_restart(&self, vars: Value, after: Option<Value>) -> (String, Option<String>) {
        let work = self.work.path();
        let program = self.program(vars);
        let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
        let eng = AcpEngine::new(
            EngineCtx {
                log: Arc::new(|_| {}),
                work_dir: work.to_path_buf(),
                home: work.to_path_buf(),
                agents_file: work.join("agents.json"),
                env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
                events,
                notify: Arc::new(|_| {}),
                pids: PidBook::new(work),
                data_dir: None,
                handoff_dir: None,
            },
            None,
        );
        eng.set_queue_env(Arc::new(ProgramEnv { profile: self.profile, allow: self.cwd.path().to_path_buf(), program }));
        eng.start();
        eng.poll();
        let admin = ByShown(eng.acp_admin().unwrap());
        let mut info = up(&admin).await;
        if let Some(vars) = after {
            self.program(vars);
            admin.restart("小試").unwrap();
            info = up(&admin).await;
        }
        let kept = newest_key(work).and_then(|k| models_of(work).get(&k).cloned());
        eng.stop();
        (info["model"].as_str().unwrap_or_default().to_string(), kept)
    }
}

async fn up(admin: &ByShown) -> Value {
    for _ in 0..400 {
        if admin.info("小試").is_some_and(|i| i["pid"].as_u64().is_some_and(|p| p > 0)) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let info = admin.info("小試").expect("夥伴要開得起來");
    assert!(info["pid"].as_u64().is_some_and(|p| p > 0), "{info}");
    info
}

fn seen(shown: &str, kept: Option<&str>) -> (String, Option<String>) {
    (shown.into(), kept.map(String::from))
}

#[tokio::test]
async fn 型號_1917_grok_套上了才記下_沒套上名單寫真正在用的() {
    let two = json!({ "FAKE_ACP_MODELS": "loc-a,loc-b" });
    assert_eq!(Computer::asked("grok", "loc-b").run(two.clone()).await, seen("loc-b", Some("loc-b")));
    assert_eq!(Computer::asked("grok", "loc-gone").run(two).await, seen("loc-a", None));
    assert_eq!(Computer::asked("grok", "loc-b").run(json!({})).await, seen("", None), "它沒說有哪些型號，就不能說已經換好");
}

#[tokio::test]
async fn 型號_1917_grok_記住的型號重開後沒有了_名單寫真正在用的() {
    let c = Computer::asked("grok", "loc-b");
    c.run(json!({ "FAKE_ACP_MODELS": "loc-a,loc-b" })).await;
    assert_eq!(c.run(json!({ "FAKE_ACP_MODELS": "loc-a" })).await.0, "loc-a");
}

#[tokio::test]
async fn 型號_1917_deepseek_套上了才記下_送出去卻沒換成也寫真正在用的() {
    let pro = "deepseek-v4-pro";
    assert_eq!(Computer::asked("deepseek", pro).run(json!({})).await, seen(pro, Some(pro)));
    let stuck = json!({ "FAKE_ACP_STUCK": r#"["deepseek-official","deepseek-v4-pro"]"# });
    assert_eq!(Computer::asked("deepseek", pro).run(stuck).await, seen("deepseek-v4-flash", None));
    assert_eq!(Computer::asked("deepseek", "deepseek-gone").run(json!({})).await, seen("deepseek-v4-flash", None));
}

#[tokio::test]
async fn 型號_1917_這次沒換成_夥伴重開時再試_換成了才記下() {
    let pro = "deepseek-v4-pro";
    let stuck = json!({ "FAKE_ACP_STUCK": r#"["deepseek-official","deepseek-v4-pro"]"# });
    assert_eq!(Computer::asked("deepseek", pro).run_then_restart(stuck.clone(), Some(json!({}))).await, seen(pro, Some(pro)));
    assert_eq!(Computer::asked("deepseek", pro).run_then_restart(stuck.clone(), Some(stuck)).await, seen("deepseek-v4-flash", None));
    let (without, with) = (json!({ "FAKE_ACP_MODELS": "loc-a" }), json!({ "FAKE_ACP_MODELS": "loc-a,loc-b" }));
    assert_eq!(Computer::asked("grok", "loc-b").run_then_restart(without, Some(with)).await, seen("loc-b", Some("loc-b")));
}
