use super::*;
use crate::launch::profiles::{LaunchMode, Profile};
use crate::launch::wezterm::RunOutput;
use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Clone, Default)]
struct CountingRunner {
    calls: Rc<Cell<usize>>,
}

impl Runner for CountingRunner {
    fn run(&self, _program: &Path, _args: &[String], _env: &EnvVars, _timeout: Duration) -> Result<RunOutput, String> {
        self.calls.set(self.calls.get() + 1);
        Ok(RunOutput::default())
    }
    fn spawn(&self, _program: &Path, _args: &[String], _env: &EnvVars) -> Result<u32, String> {
        self.calls.set(self.calls.get() + 1);
        Ok(42)
    }
    fn kill_tree(&self, _pid: u32) {
        self.calls.set(self.calls.get() + 1);
    }
    fn started_ms(&self, _pid: u32) -> Option<u64> {
        Some(1)
    }
    fn sleep(&self, _d: Duration) {}
}

struct NoFs;

impl Fs for NoFs {
    fn exists(&self, _p: &Path) -> bool {
        true
    }
}

fn profile(command: &str) -> Profile {
    Profile {
        label: command.into(),
        command: command.into(),
        args: Vec::new(),
        engine: String::new(),
        mode: LaunchMode::Window,
        disabled: false,
        disabled_reason: String::new(),
    }
}

#[test]
fn _4085_面板服務沒在用_走真入口回錯且不啟動任何東西() {
    for (service, needle) in [(win_term::Service::TurnedOff, "打開終端服務"), (win_term::Service::Unavailable, "設定頁")] {
        let dir = tempfile::tempdir().unwrap();
        let cwd = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
        let mut profiles = HashMap::new();
        profiles.insert("gemini".into(), profile("C:/bin/agy.exe"));
        profiles.insert("grok".into(), profile("C:/bin/grok.exe"));
        let config = LaunchConfig { profiles, cwd_allow: vec![cwd.clone()], max_per_hour: 6 };
        let runner = CountingRunner::default();
        let mut svc = TermService::fixed(
            WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() },
            "cfg.lua".into(),
            dir.path().join("wezterm-terms.json"),
            PathBuf::from("H"),
            runner.clone(),
            NoFs,
        );
        svc.set_panel_service(service);
        for name in ["agy", "grok"] {
            let err = svc.start(name, &cwd.to_string_lossy(), &config).unwrap_err();
            assert!(err.contains(needle), "{service:?} {name}: {err}");
        }
        assert_eq!(runner.calls.get(), 0, "{service:?} 不該啟動任何東西");
    }
}
