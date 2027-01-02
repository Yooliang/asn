use super::*;

const OLD: &str = "0198f000-1111-7222-8333-444444444444";
const NEW: &str = "0198f000-2222-7222-8333-444444444444";

fn talked(agent: &Path, sid: &str) {
    let dir = agent.join("sessions").join("--g-x--");
    std::fs::create_dir_all(&dir).unwrap();
    let head = serde_json::json!({ "type": "session", "version": 3, "id": sid, "cwd": "D:/g/x" });
    std::fs::write(dir.join(format!("2026-12-30T00-00-00-000Z_{sid}.jsonl")), format!("{head}\n")).unwrap();
}

#[test]
fn _1918_pi_換班接到一半就重開機_新的講過話才接新的_不然接回舊的() {
    let (dir, agent) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let who = crate::bridge::alert_key::test_partner("小丙");
    note(dir.path(), &who, OLD, &NEW.parse().unwrap(), 1000).unwrap();
    let back = |engine: &str| {
        let facts = crate::bridge::known::WindowFacts { session: OLD.into(), ..Default::default() };
        let e = KnownEntry { id: Some(who.clone()), engine: engine.into(), name: "小丙".into(), facts, seen: 0 };
        apply_in(dir.path(), &dir.path().to_path_buf().into(), agent.path(), vec![e], 2000)[0].facts.session.clone()
    };
    talked(agent.path(), OLD);
    assert_eq!(back("pi"), OLD, "新的還沒講過話");
    talked(agent.path(), NEW);
    assert_eq!(back("pi"), NEW);
    assert_eq!(back("codex"), OLD);
}
