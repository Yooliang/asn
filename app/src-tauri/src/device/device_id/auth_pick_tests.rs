use super::*;

#[cfg(feature = "gui")]
#[test]
fn 手機授權_使用者選都不一樣擋住後_候選不升格_請求函式回_untrusted() {
    use crate::account::claude_auth::{adopt_key, plan_request, Plan};
    let d = tempfile::tempdir().unwrap();
    let phone = load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    let node_dir = tempfile::tempdir().unwrap();
    let node = load_or_create(node_dir.path(), &crate::auth::PlainFile).unwrap().public_b64();
    assert_eq!(adopt_key(d.path(), "TNODE", "工作機", &node, 1).unwrap().view["state"], "candidate");
    let prep = live::pick_prepare(d.path(), "TNODE", 10, crate::known_pick::options_for).unwrap().unwrap();
    let id = crate::known_pick::issue("TNODE", &prep.sign_pub, prep.answer).unwrap();
    assert_eq!(crate::known_pick::answer(&id, crate::known_pick::PICK_NONE), crate::known_pick::Outcome::NoneMatch);
    assert!(live::pick_block(d.path(), "TNODE").unwrap());
    assert!(!live::confirm(d.path(), "TNODE", &fingerprint(&node), 11).unwrap());
    let known = live::known(d.path()).unwrap();
    assert!(known.peer("TNODE").unwrap().confirmed_at.is_none());
    assert!(matches!(plan_request(&phone, &known, "TNODE", "PNODE", Some("7QK2M9XD4TH8WPVC"), 12).unwrap(), Plan::Blocked("untrusted")));
}
