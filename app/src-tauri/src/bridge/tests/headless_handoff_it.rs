use super::*;
use crate::headless_remote::{execute, parse};

fn ops_in(h: &H, d: &std::path::Path) -> Arc<crate::bridge::partner_ops::PartnerOps> {
    let relay = Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
    crate::bridge::partner_ops::PartnerOps::system(relay, h.core.log.clone(), d.into(), d.into(), d.join("sessions"), d.join("status"), d, "T-收發室".into(), Arc::new(|| 0))
}

#[tokio::test]
async fn _8607_用指令改的自動交接_橋啟動時讀的是同一份() {
    for (args, want) in [(&["handoff", "on", "5", "90"][..], "壓縮太多次就自動交接：開（次數 5、總額度 90%）"), (&["handoff", "off"], "壓縮太多次就自動交接：關，只寄信提醒（次數 3、總額度 98%）")] {
        let mut h = harness(&[]).await;
        let d = h.work.path().to_path_buf();
        execute(&d, parse(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap()).unwrap();
        h.core.cfg.data_dir = Some(d.clone());
        let ops = ops_in(&h, &d);
        h.core.set_partner_ops(ops);
        assert!(h.core.log.has(want), "{:?}", h.core.log.recent());
    }
}

#[cfg(target_os = "linux")]
struct Window(std::process::Child);

#[cfg(target_os = "linux")]
impl Drop for Window {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(target_os = "linux")]
fn claude_window(d: &std::path::Path) -> Window {
    use crate::nowin::NoWindow;
    let exe = d.join("claude");
    std::fs::copy("/bin/sleep", &exe).unwrap();
    let w = Window(crate::agent_setup::proc::spawn_retrying_busy(|| std::process::Command::new(&exe).no_window().arg("60").spawn()).unwrap());
    for _ in 0..250 {
        if crate::heartbeat::process_image(w.0.id()).as_deref() == Some("claude") {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    w
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn _8607_沒畫面的橋也巡檢壓縮次數_跟電腦版一樣_只有引擎的不巡() {
    for engine_only in [false, true] {
        let mut h = harness(&[]).await;
        let d = tempfile::tempdir().unwrap();
        for p in ["sessions", "projects/work", "status"] {
            std::fs::create_dir_all(d.path().join(p)).unwrap();
        }
        let window = claude_window(d.path());
        let (pid, sid, now) = (window.0.id(), "8607aaaa-0000-4000-8000-000000000001", crate::heartbeat::now_ms());
        std::fs::write(d.path().join(format!("sessions/{pid}.json")), json!({ "pid": pid, "name": "T-甲", "sessionId": sid, "kind": "interactive", "startedAt": now, "cwd": d.path() }).to_string()).unwrap();
        let lines = [json!({ "type": "user", "cwd": d.path() }), json!({ "type": "system", "subtype": "compact_boundary", "timestamp": crate::quota_core::iso_secs((now + 60_000) as i64) })];
        std::fs::write(d.path().join(format!("projects/work/{sid}.jsonl")), lines.map(|l| l.to_string() + "\n").concat()).unwrap();
        let ops = ops_in(&h, d.path());
        h.core.set_partner_ops(ops.clone());
        h.core.cfg.engine_only = engine_only;
        h.core.compact_handoff_tick().await;
        assert_eq!(ops.compact_probe().0.get(sid).map(|v| v.count), (!engine_only).then_some(1), "{:?}", h.core.log.recent());
    }
}
