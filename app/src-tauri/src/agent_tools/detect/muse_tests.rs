use super::*;

#[test]
fn muse_不在_path_時看官方安裝程式放的位置() {
    let home = tempfile::tempdir().unwrap();
    assert_eq!(known_home_binary(home.path(), "muse"), None);
    let bin = home.path().join(".local").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let exe = bin.join(if cfg!(windows) { "muse.exe" } else { "muse" });
    std::fs::write(&exe, b"x").unwrap();
    assert_eq!(known_home_binary(home.path(), "muse"), Some(exe));
}

#[test]
fn 開_muse_走官方的_acp_介面_引擎名和雲端的分開() {
    let p = crate::launch::profiles::muse_profile("/home/u/.local/bin/muse");
    assert_eq!((p.command.as_str(), p.args, p.engine.as_str()), ("/home/u/.local/bin/muse", vec!["acp".to_string()], "muse-code"));
    assert_eq!(p.mode, crate::launch::profiles::LaunchMode::Background);
    let tool = crate::agent_tools::catalog::tool("muse").unwrap();
    assert_eq!((tool.engine.as_str(), tool.login_argv.join(" ")), ("muse-code", "muse login".to_string()));
}
