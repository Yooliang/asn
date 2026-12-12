use crate::bridge::known::{test_id, WindowFacts};

const SID_OTHER: &str = "cccccccc-3333-4333-8333-cccccccccccc";
const SID_MINE: &str = "dddddddd-4444-4444-8444-dddddddddddd";

fn win(file: &str, sid: &str) -> Vec<(String, Option<String>)> {
    vec![(file.to_string(), Some(sid.to_string()))]
}

fn name_blocked_alias(live: &[(String, Option<String>)], file: &str, session: &str, show: bool, last_good: impl Fn(&str) -> Option<String>, alias: impl Fn(&str) -> Option<String>) -> bool {
    let seen = super::super::resume_name::live_seen_as(live.to_vec(), file, show, last_good, alias);
    super::super::resume_name::name_held_by_other(&seen, file, session)
}

fn known_with_alias(raw: &str, sid: &str) -> (tempfile::TempDir, crate::bridge::known::Known) {
    let dir = tempfile::tempdir().unwrap();
    let mut k = crate::bridge::known::Known::default();
    k.touch(&test_id(raw), raw, "claude", 100);
    k.set_facts(&test_id(raw), WindowFacts { session: sid.into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
    k.assign_all(&[]);
    let f = dir.path().join(crate::bridge::known::KNOWN_FILE);
    k.save_if_dirty(&f, 200).unwrap();
    let back = crate::bridge::known::Known::load(&f, 200);
    (dir, back)
}

#[test]
fn _2622_開窗前撞名_名單顯示轉好的名字的那位還在_不能再開出第二個同名() {
    let (_d, k) = known_with_alias("my partner", SID_OTHER);
    assert_eq!(k.alias_for_session(SID_OTHER).as_deref(), Some("my-partner"), "前提：存檔記著轉好的名字");
    let live = win("my partner", SID_OTHER);
    assert!(name_blocked_alias(&live, "my-partner", SID_MINE, true, |s| k.last_good_for(s), |s| k.alias_for_session(s)), "開著：轉好的名字算佔用");
    assert!(!name_blocked_alias(&live, "my-partner", SID_OTHER, true, |s| k.last_good_for(s), |s| k.alias_for_session(s)), "同一段對話自己的視窗不算別人");
    assert!(!name_blocked_alias(&live, "other-name", SID_MINE, true, |s| k.last_good_for(s), |s| k.alias_for_session(s)), "別的名字不算");
}

#[test]
fn _2622_開窗前撞名_開關關著_轉好的名字不算佔用_也不讀存檔() {
    let (_d, k) = known_with_alias("my partner", SID_OTHER);
    let called = std::cell::Cell::new(false);
    let live = win("my partner", SID_OTHER);
    assert!(!name_blocked_alias(&live, "my-partner", SID_MINE, false, |_| None, |s| {
        called.set(true);
        k.alias_for_session(s)
    }));
    assert!(!called.get(), "開關關著連轉好的名字都不查");
}

#[test]
fn _2622_認回換名_開關關著不讀存檔_開著先用轉好的名字() {
    let boom = || -> Option<crate::bridge::known::Known> { panic!("開關關著，不該讀存檔") };
    assert_eq!(crate::launch::term::asn_name_with(false, "sid-1", "my partner", boom), "my partner");
    let mut k = crate::bridge::known::Known::default();
    let id = crate::bridge::known::test_id("my partner");
    k.touch(&id, "my partner", "claude", 100);
    k.set_facts(&id, crate::bridge::known::WindowFacts { session: "sid-1".into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
    k.assign_all(&[]);
    assert_eq!(crate::launch::term::asn_name_with(true, "sid-1", "my partner", || Some(k)), "my-partner");
    assert_eq!(crate::launch::term::asn_name_with(true, "sid-1", "T-甲", boom), "T-甲", "現名合規：不讀存檔");
}
