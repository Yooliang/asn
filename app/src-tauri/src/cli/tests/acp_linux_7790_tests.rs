#![cfg(target_os = "linux")]
use super::acp_caller_tests::{acp_entry, acp_env, pid_of, ACP_ST};
use super::*;
use crate::bridge::directory_snapshot::{self, Ticks};
use crate::heartbeat::start_tick;
use crate::nowin::NoWindow;

struct Worker(std::process::Child);
impl Drop for Worker {
    fn drop(&mut self) {
        self.0.kill().unwrap();
        self.0.wait().unwrap();
    }
}

fn linux(url: &str, worker: &Worker, change: impl Fn(Ticks) -> Option<Ticks>) -> Fx {
    let (me, pid) = (std::process::id(), worker.0.id());
    let mut f = acp_env(url, pid, &[]);
    let mut e = acp_entry(pid, pid_of('a'), ACP_ST, Some("Grok"));
    e.bridge_pid = me;
    directory_snapshot::add_ticks(std::slice::from_mut(&mut e), &start_tick);
    e.ticks = change(e.ticks.expect("真的程序查得到開機後的時間"));
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f.env.started = Arc::new(move |p| if p == me { Some(BRIDGE_ST) } else { (p == pid).then_some(ACP_ST) });
    f.env.is_asn = Arc::new(move |p| Some(p == me));
    f.env.started_confirm = false;
    f
}

fn worker() -> Worker {
    Worker(std::process::Command::new("sleep").no_window().arg("60").spawn().unwrap())
}

fn send(f: &Fx) -> (i32, String) {
    let (code, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "結果", "--no-reply"], "");
    (code, err)
}

#[test]
fn _7790_linux的背景夥伴_開機後的時間對得上就寄得出去_寄件人是自己() {
    let (b, w) = (backend(200), worker());
    assert_eq!(send(&linux(&b.url(), &w, Some)), (0, String::new()));
    assert_eq!(b.of("send")[0].json()["from_agent"], "Grok");
}

#[test]
fn _7790_時間差百分之一秒_沒寫時間_橋不在了_都照舊拒絕() {
    let (b, w) = (backend(200), worker());
    let mut gone = linux(&b.url(), &w, Some);
    gone.env.alive = Arc::new(|p| p != std::process::id());
    let mut not_bridge = linux(&b.url(), &w, Some);
    not_bridge.env.is_asn = Arc::new(|_| Some(false));
    let refused = [
        linux(&b.url(), &w, |t| Some(Ticks { bridge: t.bridge + 1, ..t })),
        linux(&b.url(), &w, |t| Some(Ticks { worker: t.worker + 1, ..t })),
        linux(&b.url(), &w, |_| None),
        gone,
        not_bridge,
    ];
    for (i, f) in refused.iter().enumerate() {
        assert_eq!(send(f).0, 2, "第 {i} 種");
    }
    assert_eq!(b.count(), 0);
}
