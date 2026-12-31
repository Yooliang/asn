use super::takeover_4974::{case, site};
use super::*;

const SWITCH_OFF: &str = "這台電腦還沒有可用的啟動設定";

struct SwitchOff(Arc<FakeEnv>);

impl OpsEnv for SwitchOff {
    fn os(&self) -> &dyn Os { self.0.os() }
    fn allow_remote(&self) -> bool { false }
    fn launch(&self, plan: &Plan) -> Result<(), String> { self.0.launch(plan) }
    fn now_ms(&self) -> u64 { self.0.now_ms() }
    fn timing(&self) -> Timing { self.0.timing() }
    fn mod_wait_ms(&self) -> u64 { self.0.mod_wait_ms() }
    fn mod_probe_ms(&self) -> u64 { self.0.mod_probe_ms() }
    fn launch_config(&self) -> Result<LaunchConfig, String> { Err(SWITCH_OFF.into()) }
    fn launch_config_here(&self) -> Result<LaunchConfig, String> { self.0.launch_config() }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> { self.0.tell(to, text) }
    fn progress(&self, id: &str, detail: &str) -> Result<(), String> { self.0.progress(id, detail) }
    fn handoff_wait_ms(&self) -> u64 { self.0.handoff_wait_ms() }
    fn handoff_poll_ms(&self) -> u64 { self.0.handoff_poll_ms() }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool { self.0.claim_opening(session, who) }
    fn release_opening(&self, session: &str, who: &PartnerId) { self.0.release_opening(session, who) }
}

fn switched_off(c: &takeover_4974::Case) -> Arc<PartnerOps> {
    ops_over(c, Arc::new(SwitchOff(c.r.env.clone())))
}

pub(super) fn ops_over(c: &takeover_4974::Case, env: Arc<dyn OpsEnv>) -> Arc<PartnerOps> {
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let dirs = OpsDirs { sessions: (&c.r.sessions).into(), status: c.r.status.clone(), control: c.r.control.clone(), projects: (&c.r.projects).into() };
    let ops = PartnerOps::new(relay, c.r.log.clone(), c.r.handoff.clone(), env, dirs, Arc::new(|_, _| false));
    ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
    ops
}

#[test]
fn _7443_沒開允許其他設備_在這台按接手照常接回() {
    let c = case();
    let ops = switched_off(&c);
    let look = ops.takeover_look_at(&c.req.partner_id, &site(&c.r, "linux"));
    assert_eq!((look["ok"].as_bool(), look["reason"].as_str()), (Some(true), Some("")), "{look}");
    let v = ops.takeover_at(&c.req, &site(&c.r, "linux"));
    assert_eq!(v["ok"], true, "{v}");
    assert!(c.r.terminated().contains(&220) && c.r.launched().len() == 1, "{v}");
}

#[test]
fn _7443_沒開允許其他設備_遠端送來的喚醒照舊擋下() {
    let c = case();
    let ops = switched_off(&c);
    let res = ops.execute(&mk_op("resume", json!({ "partner_id": c.req.partner_id.to_string(), "session_id": "sid-220" })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    assert!(c.r.launched().is_empty());
}
