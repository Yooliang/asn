use super::*;

#[test]
fn _9046_記得每個人用過的節點_最新的在前面_一個節點只算一個人的() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path();
    assert!(alone(home) && same_person(home, "a1") == ["a1"]);
    for (who, node) in [("甲", "a1"), ("乙", "b1"), ("甲", "a2"), ("甲", "a1"), ("乙", "a1")] {
        note(home, Some(who), node).unwrap();
    }
    assert_eq!((nodes_of(home, Some("甲")), nodes_of(home, Some("乙"))), (vec!["a2".to_string()], vec!["a1".to_string(), "b1".into()]));
    assert_eq!(same_person(home, "b1"), ["a1", "b1"]);
    assert!(!alone(home) && nodes_of(home, None).is_empty() && nodes_of(home, Some("丙")).is_empty());
}

#[test]
fn _9046_不知道是誰_編號不合規都不記() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path();
    note(home, None, "a1").unwrap();
    note(home, Some("甲"), "../x").unwrap();
    assert!(!home.join(FILE).exists());
    std::fs::write(home.join(FILE), r#"{"people":[{"who":"甲","nodes":["../x","a1"]}]}"#).unwrap();
    assert_eq!(nodes_of(home, Some("甲")), ["a1"]);
}

#[test]
fn _9046_壞掉的檔重新開始記_讀不到就回報_不蓋掉() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path();
    std::fs::write(home.join(FILE), "壞掉").unwrap();
    note(home, Some("甲"), "a1").unwrap();
    assert_eq!(nodes_of(home, Some("甲")), ["a1"]);
    std::fs::remove_file(home.join(FILE)).unwrap();
    std::fs::create_dir(home.join(FILE)).unwrap();
    assert!(note(home, Some("甲"), "a1").is_err());
}

#[test]
fn _9046_最新的節點要有金鑰才算() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path();
    note(home, Some("甲"), "a1").unwrap();
    note(home, Some("甲"), "a2").unwrap();
    assert_eq!(newest(home, "a1"), "a1", "都沒有金鑰就用原本那個");
    std::fs::write(home.join("a1.key"), "k").unwrap();
    assert_eq!(newest(home, "a2"), "a1");
    std::fs::write(home.join("a2.key"), "k").unwrap();
    assert_eq!((newest(home, "a1"), newest(home, "b1")), ("a2".to_string(), "b1".to_string()));
}
