use super::super::tests::{default_profiles, make};
use super::WithModel;

#[test]
fn _8957_開_agy_帶型號只多一組_別家或怪代號就不開() {
    let mut rig = make(default_profiles(), vec![]);
    rig.svc.set_agy_args(Box::new(|| vec!["--settings".into(), "x.json".into()]));
    let argv = |profile: &str, model: Option<&str>| rig.svc.argv_for(profile, "agy".into(), model);
    assert_eq!(argv("agy", Some("gemini-3.8-flash")).unwrap(), ["agy", "--settings", "x.json", "--model", "gemini-3.8-flash"]);
    assert_eq!(argv("agy", None).unwrap(), ["agy", "--settings", "x.json"]);
    for (profile, model) in [("grok", "grok-5"), ("agy", ""), ("agy", "a b"), ("agy", "--yolo")] {
        assert!(argv(profile, Some(model)).is_err(), "{profile} {model:?}");
    }
}

#[test]
fn _8957_開_agy_選的型號真的帶進終端的啟動指令() {
    let rig = make(default_profiles(), vec![]);
    let with = |model| WithModel(&rig.config, model);
    rig.svc.start("agy", &rig.cwd, &with(Some("gemini-3.8-flash"))).unwrap();
    rig.svc.start("agy", &rig.cwd, &with(None)).unwrap();
    assert!(rig.svc.start("grok", &rig.cwd, &with(Some("grok-5"))).is_err());
    let tails: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a[0] == "start").map(|a| a.into_iter().skip_while(|x| x != "--").skip(1).collect()).collect();
    assert_eq!(tails, [vec!["C:/bin/agy.exe", "--model", "gemini-3.8-flash"], vec!["C:/bin/agy.exe"]]);
}
