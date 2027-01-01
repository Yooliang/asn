use super::*;
use std::path::PathBuf;
use crate::bridge::partner_ops::{OpsDirs, OpsEnv, PartnerOps};
use crate::launch::config::LaunchConfig;
use crate::launch::switch::{Os, Plan, RealOs, Timing};

struct Env(PathBuf);

impl OpsEnv for Env {
    fn os(&self) -> &dyn Os {
        &RealOs
    }
    fn allow_remote(&self) -> bool {
        true
    }
    fn launch(&self, _plan: &Plan) -> Result<(), String> {
        Err("測試不開視窗".into())
    }
    fn now_ms(&self) -> u64 {
        T0
    }
    fn timing(&self) -> Timing {
        Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 }
    }
    fn mod_wait_ms(&self) -> u64 {
        0
    }
    fn mod_probe_ms(&self) -> u64 {
        0
    }
    fn launch_config(&self) -> Result<LaunchConfig, String> {
        Err("測試沒有啟動設定".into())
    }
    fn tell(&self, _name: &str, _text: &str) -> Result<(), String> {
        Ok(())
    }
    fn progress(&self, _op_id: &str, _detail: &str) -> Result<(), String> {
        Ok(())
    }
    fn handoff_wait_ms(&self) -> u64 {
        0
    }
    fn handoff_poll_ms(&self) -> u64 {
        1
    }
    fn pi_home(&self) -> PathBuf {
        self.0.join("pihome")
    }
    fn handover_record(&self) -> Option<PathBuf> {
        Some(self.0.join("remote-handovers.json"))
    }
}

#[tokio::test]
async fn _8673_橋的定時檢查會替排隊的_pi_操作下結論() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let home = h.work.path().to_path_buf();
    let ctl = home.join("pihome/.asn/pi-control/psid");
    std::fs::create_dir_all(&ctl).unwrap();
    std::fs::write(ctl.join("m1.result.json"), json!({"v": 1, "id": "m1", "ok": false, "error": "not_found"}).to_string()).unwrap();
    let order = json!({"id": "op-1", "name": "小丙", "op": "model", "model": "nope", "partner_id": "p_0123456789abcdef0123"});
    std::fs::write(home.join("queued-pi-ops.json"), json!([{"request": "m1", "sid": "psid", "pid": 4001, "at_ms": T0, "order": order}]).to_string()).unwrap();
    let dirs = OpsDirs { sessions: h.sessions.path().into(), status: home.join("status"), control: home.join("control"), projects: home.join("projects").into() };
    h.core.set_partner_ops(PartnerOps::new(h.core.relay.clone(), h.core.log.clone(), home.join("handoff"), Arc::new(Env(home)), dirs, Arc::new(|_, _| false)));
    h.core.tick(T0 + 1_000).await;
    assert!(h.core.log.has("partner_op op-1") && h.core.log.has("pi 找不到這個模型"));
    assert!(h.core.log.has("pi queue m1 chat-note fail_model_not_found"));
}
