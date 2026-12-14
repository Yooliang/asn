//! #2964：終端服務本來就還沒起來時，試連失敗不算失敗；起來過再掛、逾時照算。
use super::*;
use crate::launch::cli_gate::{gated_with, not_up_yet, CliGate, ExecErr, Limits};
use std::cell::Cell;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// 真的 `wezterm cli --no-auto-start list` 在沒有服務時的錯誤輸出（aarch64 Linux 實跑，路徑換掉），結束碼 1
const NO_SERVER_STDERR: &str = "05:39:39.295  ERROR  wezterm > failed to connect to Socket(\"/h/ASN/m/sock\"): connecting to /h/ASN/m/sock; terminating";

fn no_server() -> RunOutput {
    RunOutput { success: false, stdout: String::new(), stderr: NO_SERVER_STDERR.into(), code: Some(1) }
}

/// 跟 `RealRunner` 一樣經過終端指令出口（`cli_gate`）的假執行器
struct Gated {
    gate: CliGate,
    lines: Arc<Mutex<Vec<String>>>,
    /// 前幾條指令連不上（`usize::MAX`＝永遠連不上）
    down_for: usize,
    calls: Cell<usize>,
}

impl Gated {
    fn new(down_for: usize) -> Self {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let gate = CliGate::with(Limits::production(), Box::new(Instant::now), Box::new(move |l| sink.lock().unwrap().push(l.to_string())));
        Gated { gate, lines, down_for, calls: Cell::new(0) }
    }

    fn lines(&self) -> Vec<String> {
        self.lines.lock().unwrap().clone()
    }

    fn mux(&self, d: &Path) -> Mux<'_> {
        Mux { runner: self, cli: d.join("wezterm"), server: d.join(MUX_EXE), paths: paths(d).unwrap(), base_env: EnvVars::new() }
    }

    fn paused(&self, m: &Mux<'_>) -> Option<Duration> {
        self.gate.cooldown_left(&m.paths.sock.to_string_lossy())
    }
}

impl Runner for Gated {
    fn run(&self, _program: &Path, args: &[String], env: &EnvVars, _t: Duration) -> Result<RunOutput, String> {
        gated_with(&self.gate, args, env, || {
            let n = self.calls.get();
            self.calls.set(n + 1);
            Ok(if n < self.down_for { no_server() } else { RunOutput { success: true, stdout: "[]".into(), stderr: String::new(), code: Some(0) } })
        })
    }
    fn spawn(&self, _p: &Path, _a: &[String], _e: &EnvVars) -> Result<u32, String> {
        unreachable!("mux 一律用 spawn_detached 起")
    }
    fn spawn_detached(&self, _p: &Path, _a: &[String], _e: &EnvVars) -> Result<u32, String> {
        Ok(4000)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        // 4000＝這次起的服務；ASN 自己的編號給啟動鎖用
        (pid == 4000 || pid == std::process::id()).then_some(777)
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn kill_tree(&self, _pid: u32) {}
    fn sleep(&self, _d: Duration) {}
}

#[test]
fn t2964_第一次開窗_服務還沒起來_不記失敗也不暫停() {
    let d = tempfile::tempdir().unwrap();
    // 前三次試連（開頭、拿鎖後、剛起還沒接受連線）都連不上，跟實機紀錄一樣
    let r = Gated::new(3);
    let m = r.mux(d.path());
    assert!(matches!(m.ensure(), Ok(Ensure::Started { .. })));
    assert_eq!(r.lines(), Vec::<String>::new());
    assert_eq!(r.paused(&m), None);
}

#[test]
fn t2964_從沒起過_數窗格連不上也不算失敗() {
    let d = tempfile::tempdir().unwrap();
    let r = Gated::new(usize::MAX);
    let m = r.mux(d.path());
    assert_eq!(m.pane_count(), Err(NOT_RUNNING.to_string()), "呼叫端看到的結果不變");
    assert_eq!(r.lines(), Vec::<String>::new());
    assert_eq!(r.paused(&m), None);
}

#[test]
fn t2964_起來過再掛_照樣累加暫停() {
    let d = tempfile::tempdir().unwrap();
    let r = Gated::new(usize::MAX);
    let m = r.mux(d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    // 掛掉的服務：pid 檔留著
    std::fs::write(&m.paths.pid, "3999 111").unwrap();
    assert!(!m.alive());
    assert!(!m.alive());
    let l = r.lines();
    assert_eq!(l.len(), 2, "{l:?}");
    assert!(l[0].contains("暫停 30 秒") && l[1].contains("暫停 60 秒"), "{l:?}");
    assert!(r.paused(&m).is_some_and(|p| p > Duration::from_secs(30)));
}

#[test]
fn t2964_剛起的服務一直連不上_要留下紀錄() {
    let d = tempfile::tempdir().unwrap();
    let r = Gated::new(usize::MAX);
    let m = r.mux(d.path());
    assert!(m.ensure().unwrap_err().contains("起不來"));
    let log = std::fs::read_to_string(m.paths.dir.join("mux.log")).unwrap_or_default();
    assert!(log.contains("終端服務起不來"), "{log}");
}

#[test]
fn t2964_還沒起來的標記只放過非零結束_逾時照算() {
    let r = Gated::new(0);
    not_up_yet(|| r.gate.run("k", "list", false, || Ok(no_server()))).unwrap();
    assert_eq!(r.gate.cooldown_left("k"), None);
    assert!(r.lines().is_empty(), "{:?}", r.lines());
    assert!(not_up_yet(|| r.gate.run("k", "list", false, || Err(ExecErr::Timeout("逾時".into())))).is_err());
    assert!(r.gate.cooldown_left("k").is_some(), "逾時是服務卡住，不是還沒起來");
    // 出了範圍就還原
    let r = Gated::new(0);
    r.gate.run("k", "list", false, || Ok(no_server())).unwrap();
    assert!(r.gate.cooldown_left("k").is_some());
}
