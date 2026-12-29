use super::tests::{count_cmd, default_profiles, make};
use super::*;

const FIRST: &str = "Run rm -rf build?\n> Yes\n  No\n";
const SECOND: &str = "Push to main?\n> Yes\n  No\n";

fn opts(labels: &[&str]) -> Vec<TermOption> {
    labels.iter().enumerate().map(|(i, l)| TermOption { n: i as u32 + 1, label: l.to_string() }).collect()
}

#[test]
fn _7430_畫面換成別的題目_舊的答案一個鍵都不送() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let before = count_cmd(&rig.runner, "send-text");
    let yes_no = opts(&["Yes", "No"]);
    *rig.runner.inner.screen.borrow_mut() = SECOND.into();
    let e = rig.svc.answer(&id, Asked::shown("menu", "Run rm -rf build?", &yes_no), 1).unwrap_err();
    assert!(e.contains("不在畫面上"), "{e}");
    let e = rig.svc.answer(&id, Asked::shown("menu", "Push to main?", &opts(&["No", "Yes"])), 1).unwrap_err();
    assert!(e.contains("不在畫面上"), "選項對調也不送：{e}");
    assert!(rig.svc.answer(&id, Asked::shown("menu", "Push to main?", &opts(&["Yes", "No", "Always"])), 1).is_err());
    assert!(rig.svc.answer(&id, Asked::shown("menu", "Push to main?", &[]), 1).is_err());
    assert_eq!(count_cmd(&rig.runner, "send-text"), before);
    rig.svc.answer(&id, Asked::shown("menu", "Push to main?", &yes_no), 1).unwrap();
    assert_eq!(count_cmd(&rig.runner, "send-text"), before + 1);
}

#[test]
fn _7430_狀態回的題目原樣帶回來就認得() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let long = format!("{}\n> {}\n  No\n", "問".repeat(600), "y".repeat(150));
    for screen in [FIRST, long.as_str()] {
        *rig.runner.inner.screen.borrow_mut() = screen.into();
        let p = rig.svc.status(&id).unwrap().prompt.expect("有題目");
        let shown: Vec<TermOption> = p.options.iter().map(|o| TermOption { n: o.n, label: o.label.chars().take(120).collect::<String>().trim().into() }).collect();
        rig.svc.answer(&id, Asked::shown(&p.kind, &p.text, &shown), 2).unwrap();
    }
}

#[test]
fn _7430_題目不在了_只認真的讀到畫面的時候() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = FIRST.into();
    assert!(!rig.svc.status(&id).unwrap().prompt_gone());
    *rig.runner.inner.screen.borrow_mut() = "building [stop]\n".into();
    assert!(rig.svc.status(&id).unwrap().prompt_gone());
    assert!(!unknown_status("grok", "讀不到畫面或游標，無法判斷：x").prompt_gone());
    assert!(unknown_status("pi", PI_STATE_ELSEWHERE).prompt_gone());
}
