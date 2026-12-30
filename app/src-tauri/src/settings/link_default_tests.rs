use super::*;
use std::path::Path;

fn put(dir: &Path, text: &str) {
    std::fs::write(dir.join("settings.json"), text).unwrap();
}

fn rename(dir: &Path) -> String {
    crate::settings::update_in::<NamesDoc, _>(dir, |x| x.window_name = Some("乙".into())).unwrap();
    std::fs::read_to_string(dir.join("settings.json")).unwrap()
}

#[test]
fn _8817_即時連線旗標預設開_寫明關著的改名重寫後仍是關著_開著時不寫進檔() {
    let d = NamesDoc::default();
    assert_eq!((d.link_enabled, d.link_uplink, d.link_slow_poll), (true, false, false));
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), r#"{"version":1,"link_enabled":false,"window_name":"甲"}"#);
    let text = rename(dir.path());
    assert!(text.contains("\"link_enabled\": false") || text.contains("\"link_enabled\":false"), "{text}");
    assert!(!crate::settings::load_in::<NamesDoc>(dir.path()).value.link_enabled);
    put(dir.path(), r#"{"version":1,"link_enabled":true,"window_name":"甲"}"#);
    let text = rename(dir.path());
    assert!(!text.contains("link_enabled"), "{text}");
    assert!(crate::settings::load_in::<NamesDoc>(dir.path()).value.link_enabled);
}
