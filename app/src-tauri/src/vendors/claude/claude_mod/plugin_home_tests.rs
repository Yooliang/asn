use super::*;

#[test]
fn 外掛裝在跑的這個帳號底下_查裝了沒也看同一處_不跟著_ASN_CLAUDE_HOME_8607() {
    let d = tempfile::tempdir().unwrap();
    let before = std::env::var_os("ASN_CLAUDE_HOME");
    std::env::set_var("ASN_CLAUDE_HOME", d.path());
    let (home, dir) = (plugin_home(), plugin_config_dir());
    match before {
        Some(v) => std::env::set_var("ASN_CLAUDE_HOME", v),
        None => std::env::remove_var("ASN_CLAUDE_HOME"),
    }
    assert_eq!(home, crate::identity::home_dir());
    assert_eq!(dir, crate::compact_window::config_dir_from(crate::claude_dirs::env_value(), &home));
    assert!(!dir.unwrap().starts_with(d.path()), "裝在跑的帳號底下，卻去 ASN_CLAUDE_HOME 那邊查");
}

#[test]
fn 跑的帳號底下列著外掛_就算已安裝_沒列才算使用者拿掉了_8607() {
    let d = tempfile::tempdir().unwrap();
    let cfg = d.path().join(".claude");
    std::fs::create_dir_all(cfg.join("plugins")).unwrap();
    std::fs::write(cfg.join("plugins/installed_plugins.json"), serde_json::json!({ "plugins": { PLUGIN_ID: [] } }).to_string()).unwrap();
    let at = crate::compact_window::config_dir_from(None, d.path());
    assert!(matches!(plugin_file::settle(Outcome::Installed("1".into()), plugin_file::listed(at.as_deref())), Outcome::Installed(_)));
    std::fs::write(cfg.join("plugins/installed_plugins.json"), r#"{"plugins":{}}"#).unwrap();
    assert!(matches!(plugin_file::settle(Outcome::Installed("1".into()), plugin_file::listed(at.as_deref())), Outcome::Uninstalled));
}
