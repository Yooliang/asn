use super::*;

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
#[tokio::test]
async fn _8607_沒畫面的橋也照設定巡檢壓縮次數_跟電腦版一樣() {
    let mut h = harness(&[]).await;
    let d = tempfile::tempdir().unwrap();
    let (sessions, projects, status) = (d.path().join("sessions"), d.path().join("projects/work"), d.path().join("status"));
    for p in [&sessions, &projects, &status] {
        std::fs::create_dir_all(p).unwrap();
    }
    let claude = d.path().join("claude");
    std::fs::copy("/bin/sleep", &claude).unwrap();
    let window = Window(std::process::Command::new(&claude).arg("60").spawn().unwrap());
    let (pid, sid, now) = (window.0.id(), "8607aaaa-0000-4000-8000-000000000001", crate::heartbeat::now_ms());
    std::fs::write(sessions.join(format!("{pid}.json")), json!({ "pid": pid, "name": "T-甲", "sessionId": sid, "kind": "interactive", "startedAt": now, "cwd": d.path() }).to_string()).unwrap();
    let marks: String = (1..=2).map(|i| json!({ "type": "system", "subtype": "compact_boundary", "timestamp": crate::quota_core::iso_secs((now + 60_000 * i) as i64) }).to_string() + "\n").collect();
    std::fs::write(projects.join(format!("{sid}.jsonl")), json!({ "type": "user", "cwd": d.path() }).to_string() + "\n" + &marks).unwrap();
    let relay = Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
    let ops = crate::bridge::partner_ops::PartnerOps::system(relay, h.core.log.clone(), d.path().into(), d.path().into(), sessions, status, d.path(), "T-收發室".into(), Arc::new(|| 0));
    h.core.set_partner_ops(ops.clone());
    h.core.compact_handoff_tick().await;
    assert_eq!(ops.compact_probe().0.get(sid).map(|v| v.count), Some(2), "這一輪要數到那個視窗壓縮了 2 次：{:?}", h.core.log.recent());
}
