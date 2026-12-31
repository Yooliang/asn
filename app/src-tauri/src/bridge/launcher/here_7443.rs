use super::*;

#[test]
fn _7443_這台自己用的啟動設定_不看允許其他設備的開關_也認這台同意過的資料夾() {
    let d = tempfile::tempdir().unwrap();
    let (listed, picked) = (d.path().join("listed"), d.path().join("picked"));
    std::fs::create_dir_all(&listed).unwrap();
    std::fs::create_dir_all(&picked).unwrap();
    let file = d.path().join("launcher.json");
    let profile = json!({ "label": "Claude", "command": "claude", "args": ["-n", "{name}"] });
    std::fs::write(&file, json!({ "profiles": { "claude": profile }, "cwd_allow": [listed.display().to_string()] }).to_string()).unwrap();
    std::fs::write(d.path().join("launch-prefs.json"), json!({ "cwdAllow": [picked.display().to_string()] }).to_string()).unwrap();
    let env = SystemEnv { data_dir: d.path().to_path_buf(), file: Some(file), cache: Mutex::new(None) };
    let canon = |p: &Path| crate::launch::config::canonical_launch_cwd(&p.to_string_lossy()).unwrap();

    let remote_gets = |fresh: bool| env.config(fresh).is_ok_and(|c| c.cwd_allow.contains(&canon(&picked)));
    assert!(!remote_gets(true), "開關沒開：別台不能用這台同意過的資料夾");
    let here = env.config_here().unwrap();
    assert!(here.cwd_allow.contains(&canon(&listed)) && here.cwd_allow.contains(&canon(&picked)), "{:?}", here.cwd_allow);
    assert!(here.profiles.contains_key("claude"));
    assert!(!remote_gets(false), "這台用的那一份不能留在快取給別台用");
}
