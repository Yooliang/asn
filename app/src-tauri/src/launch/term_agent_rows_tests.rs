use super::*;
use crate::launch::typing::AgentTerms;

const NONCE: &str = "n0nce";

#[test]
fn _8955_只列取了名字又還活著的_agy_終端() {
    TEST_NONCE.with(|n| *n.borrow_mut() = Some(NONCE.to_string()));
    let rig = mux_rig().0;
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    let names = |profile: &str| rig.svc.agent_terms(profile).into_iter().map(|t| (t.id, t.name)).collect::<Vec<_>>();
    assert_eq!(names("agy"), [], "沒名字的不列");
    rig.svc.rename(&id, "小明").unwrap();
    assert_eq!(names("agy"), [(id.clone(), "小明".to_string())]);
    assert_eq!(names("grok"), []);
    *rig.runner.inner.screen.borrow_mut() = format!("[ASN] 程式已結束（結束碼 1）\n[asn-exit {NONCE} 1]\n");
    assert_eq!(names("agy"), [], "程式結束、窗格留著的不列");
}
