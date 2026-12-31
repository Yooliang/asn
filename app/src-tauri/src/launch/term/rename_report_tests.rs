use super::facade::start_remote;
use super::tests::{count_cmd, default_profiles, make};

#[test]
fn _8955_遠端開窗_分頁名字改不成_回報沒改成_終端仍開著() {
    for (fail, named) in [(Some("遠端夥伴"), false), (None, true)] {
        let mut rig = make(default_profiles(), vec![]);
        let dir = tempfile::tempdir().unwrap();
        rig.svc.config_file = dir.path().join("cfg.lua");
        *rig.runner.inner.fail_substr.borrow_mut() = fail.map(String::from);
        let (id, renamed) = start_remote(&rig.svc, "agy", "遠端夥伴", &rig.cwd, &rig.config).unwrap();
        assert_eq!((id.as_str(), renamed), ("1", named));
        assert_eq!(rig.svc.list().len(), 1);
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), 2);
        assert!(rig.runner.killed().is_empty());
    }
}
