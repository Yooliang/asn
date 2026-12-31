use super::*;

const NOW: u64 = 1_800_000_000_000;
const DAY: u64 = 86_400_000;

fn row(who: &str, session: &str) -> Row {
    Row { name: who.into(), engine: "claude".into(), session: session.into(), cwd: "/w".into(), perm: vec!["--dangerously-skip-permissions".into()], hidden: true, ..Row::default() }
}

fn names(v: &[KnownEntry]) -> Vec<&str> {
    v.iter().map(|e| e.name.as_str()).collect()
}

fn id(tag: &str) -> PartnerId {
    crate::bridge::known::test_id(tag)
}

#[test]
fn _9045_關掉登出_隔八天又重開過機_登入照名單接回同一段對話() {
    let d = tempfile::tempdir().unwrap();
    let mut a = row("甲", "s-1");
    a.id = Some(id("甲"));
    note(d.path(), State::Closing, &[a], Some(1_000), NOW).unwrap();
    mark(d.path(), State::Closed, NOW).unwrap();
    assert!(stopped(d.path()), "登入之前都停著");

    let later = NOW + 8 * DAY;
    let back = signed_in(d.path(), Some(later - 60_000), true, later);
    assert_eq!(names(&back), ["甲"]);
    let f = &back[0].facts;
    assert_eq!((f.session.as_str(), f.cwd.as_str(), f.hidden, f.asn_opened), ("s-1", "/w", true, true));
    assert_eq!(f.perm, ["--dangerously-skip-permissions"]);
    assert!(!stopped(d.path()), "登入後就收發信");
    assert_eq!(load(d.path()).unwrap().state, State::Restoring, "接到一半當掉，下次還接得下去");
    let known = Known::load(&d.path().join(KNOWN_FILE), later);
    assert!(known.contains(&id("甲")), "認得他，接回來之前寄給他的信才會留著");
    assert_eq!(names(&signed_in(d.path(), Some(later - 60_000), true, later + 1)), ["甲"], "還沒接完就再開一次：接著接");
}

#[test]
fn _9045_沒勾_沒重開過機就不自己開回來_重開過機才接() {
    let d = tempfile::tempdir().unwrap();
    note(d.path(), State::Open, &[row("甲", "s-1")], Some(1_000), NOW).unwrap();
    assert!(!stopped(d.path()), "夥伴照常工作、照常收發信");
    let list = load(d.path()).unwrap();
    assert!(to_reopen(&list, Some(1_000), false, NOW).is_empty(), "同一次開機，不見的是有人關掉");
    assert!(to_reopen(&list, None, false, NOW).is_empty(), "查不到開機時間就不猜");
    assert!(to_reopen(&list, Some(NOW), true, NOW).is_empty(), "本人關掉重開機接回，就不接");
    assert_eq!(names(&to_reopen(&list, Some(NOW), false, NOW)), ["甲"]);
    assert!(signed_in(d.path(), Some(1_000), false, NOW).is_empty());
    assert!(load(d.path()).is_none(), "用完就清掉");
}

#[test]
fn _9045_有人關不掉後再按一次_先前關掉的還在名單() {
    let d = tempfile::tempdir().unwrap();
    note(d.path(), State::Closing, &[row("甲", "s-1"), row("乙", "s-2")], Some(1), NOW).unwrap();
    mark(d.path(), State::Failed, NOW).unwrap();
    assert!(!stopped(d.path()), "沒登出成功，照常收發信");
    assert!(signed_in(d.path(), Some(1), false, NOW).is_empty() && load(d.path()).is_some(), "還登入著，不自己開回來");

    note(d.path(), State::Open, &[row("乙", "s-2")], Some(1), NOW + 60_000).unwrap();
    assert_eq!(names(&signed_in(d.path(), Some(1), false, NOW + 90_000)), ["甲"], "是登出時關掉的那位才接回，還開著的不動");

    note(d.path(), State::Closing, &[row("甲", "s-1")], Some(1), NOW).unwrap();
    mark(d.path(), State::Failed, NOW).unwrap();
    note(d.path(), State::Closing, &[row("乙", "s-2")], Some(1), NOW + DAY).unwrap();
    assert_eq!(load(d.path()).unwrap().partners.len(), 1, "隔很久的上一次不算");
}

#[test]
fn _9045_有人關不掉_畫面說的十分鐘和名單留的時間一樣() {
    let d = tempfile::tempdir().unwrap();
    let again = |after: u64| {
        clear(d.path());
        note(d.path(), State::Closing, &[row("甲", "s-1")], Some(1), NOW).unwrap();
        mark(d.path(), State::Failed, NOW).unwrap();
        note(d.path(), State::Closing, &[], Some(1), NOW + after).unwrap();
        load(d.path()).unwrap().partners.len()
    };
    assert_eq!((again(10 * 60_000 - 1), again(10 * 60_000)), (1, 0));
    let said = crate::i18n::text("zh-Hant", "logout.left", &[("names", "「乙」")]);
    assert!(said.contains("十分鐘內登出的話，下次登入會接回來"), "{said}");
}

#[test]
fn _9045_接到一半又登出_還沒接到的留在名單() {
    let d = tempfile::tempdir().unwrap();
    note(d.path(), State::Closing, &[row("甲", "s-1"), row("乙", "s-2")], Some(1), NOW).unwrap();
    mark(d.path(), State::Restoring, NOW).unwrap();
    note(d.path(), State::Closing, &[row("甲", "s-1")], Some(1), NOW + DAY).unwrap();
    let mut got: Vec<String> = load(d.path()).unwrap().partners.into_iter().map(|r| r.name).collect();
    got.sort();
    assert_eq!(got, ["乙", "甲"]);
}

#[test]
fn _9045_背景工作者跟著收發室回來_不另外開() {
    let d = tempfile::tempdir().unwrap();
    let worker = Row { name: "小助".into(), engine: "acp".into(), ..Row::default() };
    let pi = Row { engine: "pi".into(), ..row("丙", "s-3") };
    note(d.path(), State::Closing, &[worker, pi], None, NOW).unwrap();
    assert_eq!(names(&signed_in(d.path(), None, false, NOW)), ["丙"]);
}

#[test]
fn _9045_名單寫不進去要回錯_壞檔和新版的檔不擋收發信() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("不是資料夾");
    std::fs::write(&file, "x").unwrap();
    assert!(note(&file, State::Closing, &[row("甲", "s-1")], None, NOW).is_err());
    assert!(note(Path::new(""), State::Closing, &[], None, NOW).is_err());
    assert!(mark(d.path(), State::Closed, NOW).is_err(), "名單不見了不能當成關好");
    for text in ["{", r#"{"version":9,"state":"closed","at":1,"partners":[]}"#] {
        std::fs::write(d.path().join(LIST_FILE), text).unwrap();
        assert!(!stopped(d.path()), "{text}");
    }
}

#[test]
fn _9045_名單沒有對話內容() {
    let d = tempfile::tempdir().unwrap();
    note(d.path(), State::Closed, &[row("甲", "s-1")], Some(1), NOW).unwrap();
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(d.path().join(LIST_FILE)).unwrap()).unwrap();
    let mut keys: Vec<&str> = v["partners"][0].as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["cwd", "ended", "engine", "hidden", "id", "name", "perm", "session"]);
}

#[test]
fn _9173_codex_照名單接回同一段對話_開關沒開就不接() {
    use crate::launch::codex_open::desk::TEST_MANAGE;
    let d = tempfile::tempdir().unwrap();
    let mut talk = row("小寇", "01a2b5d4-c0c5-7192-893f-f8e5443265ff");
    talk.engine = "codex".into();
    talk.id = Some(id("小寇"));
    let mut other = row("小葛", "");
    other.engine = "terminal".into();
    note(d.path(), State::Closed, &[row("甲", "s-1"), talk.clone(), other], Some(1), NOW).unwrap();
    let list = load(d.path()).unwrap();
    TEST_MANAGE.set(Some(false));
    let off = names(&to_reopen(&list, Some(1), false, NOW)).join("、");
    TEST_MANAGE.set(Some(true));
    let back = signed_in(d.path(), Some(1), false, NOW);
    TEST_MANAGE.set(None);
    assert_eq!((off.as_str(), names(&back)), ("甲", vec!["甲", "小寇"]));
    let known = Known::load(&d.path().join(KNOWN_FILE), NOW).entries();
    let kept = known.iter().find(|e| e.id == talk.id).unwrap();
    assert_eq!((kept.facts.session.as_str(), kept.facts.asn_opened), (talk.session.as_str(), true), "接到一半重開機，也還接得回來");
}

#[test]
fn _7863_登入接回_pi_還沒上線又重開機_下次開機照樣接它() {
    let d = tempfile::tempdir().unwrap();
    let pi = Row { id: Some(id("丙")), engine: "pi".into(), perm: Vec::new(), ..row("丙", "s-3") };
    note(d.path(), State::Closing, &[pi], None, NOW).unwrap();
    signed_in(d.path(), None, false, NOW);
    let known = Known::load(&d.path().join(KNOWN_FILE), NOW);
    let facts = known.facts_of(&id("丙")).unwrap();
    assert_eq!((facts.session.as_str(), facts.cwd.as_str(), facts.asn_opened), ("s-3", "/w", true));
}
