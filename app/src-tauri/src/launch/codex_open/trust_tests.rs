//! 開窗前信任工作資料夾（#3113）
use super::{apply_codex_open_real, TEST_ENV};

fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

fn win_args() -> Vec<String> {
    sv(&["/c", "codex.cmd", "-a", "on-request"])
}

fn trusted(command: &str, args: Vec<String>, cwd: &str, windows: bool) -> (Vec<String>, usize) {
    let (mut a, logs) = (args, std::cell::Cell::new(0));
    let home = tempfile::tempdir().unwrap();
    super::trust::add_trust(&mut a, command, cwd, windows, home.path(), &|_| logs.set(logs.get() + 1));
    (a, logs.get())
}

#[test]
fn 唯一出口開出來的參數帶著只限這次的資料夾信任與寄信工具() {
    let mut a = sv(&["/c", r"C:\npm\codex.cmd", "resume", "--last"]);
    let home = tempfile::tempdir().unwrap();
    TEST_ENV.with(|e| *e.borrow_mut() = Some(vec![("CODEX_HOME".to_string(), home.path().to_string_lossy().into_owned())]));
    assert_eq!(apply_codex_open_real(&mut a, "cmd.exe", "codex", "小信任", r"C:\w\專 案", None), Ok(()));
    let tool = a.iter().position(|x| x.starts_with("mcp_servers.asn_mail={")).expect("開窗要帶寄信工具（#7814）");
    a.drain(tool - 1..=tool);
    assert_eq!(a, sv(&["/c", r"C:\npm\codex.cmd", "-c", r"projects={'C:\w\專 案'={trust_level='trusted'}}", "resume", "--last"]));
}

#[test]
fn 信任參數_路徑改成反斜線_字串形包進整串命令_使用者自己寫的不蓋() {
    let (a, n) = trusted("cmd.exe", win_args(), r"\\?\C:/w/proj.v1", true);
    assert_eq!((&a[a.len() - 2..], n), (&sv(&["-c", r"projects={'C:\w\proj.v1'={trust_level='trusted'}}"])[..], 0));
    let sh = sv(&["-lc", "codex -a on-request resume t-1"]);
    let (a, _) = trusted("/bin/sh", sh, "/w/p q", false);
    assert_eq!(a[1], r"codex -a on-request -c 'projects={'\''/w/p q'\''={trust_level='\''trusted'\''}}' resume t-1");
    let own = sv(&["-c", "projects={'x'={trust_level='untrusted'}}"]);
    assert_eq!(trusted("codex", own.clone(), "/w/p", false), (own, 0));
}

#[test]
fn 信任參數_放不進命令列的路徑不加_但要留紀錄() {
    for bad in [r"C:\a&b", r"C:\it's", r"C:\100%", r"C:\a<b", r"C:\a>b", r"C:\a|b", r"C:\a^b", "C:\\a\"b", "C:\\a\nb", ""] {
        assert_eq!(trusted("cmd.exe", win_args(), bad, true), (win_args(), 1), "{bad}");
    }
}

#[test]
fn 信任參數_cmd_的執行檔與資料夾都含空白時不加_只有一邊含空白照加() {
    let spaced = sv(&["/c", r"C:\Program Files\nodejs\codex.cmd", "-a", "on-request"]);
    assert_eq!(trusted("cmd.exe", spaced.clone(), r"C:\w\a b", true), (spaced.clone(), 1));
    assert_eq!(trusted("cmd.exe", spaced, r"C:\w\ab", true).0.len(), 6);
    assert_eq!(trusted("cmd.exe", win_args(), r"C:\w\a b", true).0.len(), 6);
}

#[test]
fn 信任參數_使用者用_config_或引號寫的_projects_也不蓋() {
    for (cmd, own) in [("codex", sv(&["--config=projects.x.trust_level=untrusted"])), ("/bin/sh", sv(&["-lc", "codex -c 'projects={}'"]))] {
        assert_eq!(trusted(cmd, own.clone(), "/w/p", false), (own, 0));
    }
}

/// 用一份寫好的 config.toml 跑，回（有沒有加上信任, 紀錄的行）
fn with_config(config: &str, cwd: &std::path::Path) -> (bool, Vec<String>) {
    let home = tempfile::tempdir().unwrap();
    std::fs::write(home.path().join("config.toml"), config).unwrap();
    let (mut a, logs) = (sv(&["-a", "on-request"]), std::cell::RefCell::new(Vec::new()));
    super::trust::add_trust(&mut a, "codex", &cwd.to_string_lossy(), cfg!(windows), home.path(), &|m| logs.borrow_mut().push(m));
    (a.len() == 4, logs.into_inner())
}

#[test]
fn 設定檔已有紀錄就照使用者的_本身或_git_根目錄_信任與否都算() {
    let d = tempfile::tempdir().unwrap();
    let (root, sub) = (d.path().join("Repo"), d.path().join("Repo").join("sub"));
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::create_dir_all(root.join(".git")).unwrap();
    let path = |p: &std::path::Path| p.to_string_lossy().into_owned();
    for level in ["untrusted", "trusted"] {
        let own = format!("[projects.'{}']\ntrust_level = \"{level}\"\n", path(&sub));
        assert_eq!(with_config(&own, &sub), (false, vec![]), "{level}");
        let parent = format!("[projects.'{}']\ntrust_level = \"{level}\"\n", path(&root));
        assert_eq!(with_config(&parent, &sub), (false, vec![]), "根目錄有紀錄 {level}");
    }
    let other = format!("[projects.'{}']\ntrust_level = \"untrusted\"\n", path(&d.path().join("別的")));
    assert_eq!(with_config(&other, &sub), (true, vec![]));
    assert_eq!(with_config("model = \"x\"\n", &sub), (true, vec![]));
    if cfg!(windows) {
        // 雙引號表頭、大小寫、斜線、\\?\ 前綴都要對得上
        let key = format!("//?/{}/", path(&sub).replace('\\', "/").to_uppercase()).replace("//?/", r"\\\\?\\");
        assert_eq!(with_config(&format!("[projects.\"{key}\"]\ntrust_level = \"untrusted\"\n"), &sub), (false, vec![]), "{key}");
    }
}

#[test]
fn git_worktree_主專案有紀錄也照使用者的() {
    let d = tempfile::tempdir().unwrap();
    let (main, wt) = (d.path().join("main"), d.path().join("wt"));
    std::fs::create_dir_all(main.join(".git").join("worktrees").join("wt")).unwrap();
    std::fs::create_dir_all(&wt).unwrap();
    std::fs::write(wt.join(".git"), format!("gitdir: {}\n", main.join(".git").join("worktrees").join("wt").display())).unwrap();
    let config = format!("[projects.'{}']\ntrust_level = \"untrusted\"\n", main.display());
    assert_eq!(with_config(&config, &wt), (false, vec![]));
}

/// 做一個指向 target 的資料夾連結（Windows 用 junction，不需要特別權限）
fn link_dir(target: &std::path::Path, link: &std::path::Path) {
    #[cfg(windows)]
    {
        use crate::nowin::NoWindow;
        let out = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(link).arg(target).no_window().output().unwrap();
        assert!(out.status.success(), "mklink 失敗：{out:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn 比對也看實際路徑_本身與_git_根目錄() {
    let d = tempfile::tempdir().unwrap();
    // 暫存資料夾本身可能不是實際寫法，設定檔的鍵一律用解析後的
    let base = std::path::PathBuf::from(crate::launch::local::strip_verbatim_prefix(&d.path().canonicalize().unwrap().to_string_lossy()));
    let (root, sub, link) = (base.join("repo"), base.join("repo").join("sub"), base.join("link"));
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::create_dir_all(root.join(".git")).unwrap();
    link_dir(&sub, &link);
    for key in [&sub, &root, &link] {
        let config = format!("[projects.'{}']\ntrust_level = \"untrusted\"\n", key.display());
        assert_eq!(with_config(&config, &link), (false, vec![]), "{}", key.display());
    }
}

#[test]
fn 實際路徑解析不了_照原路徑比並留紀錄() {
    let d = tempfile::tempdir().unwrap();
    let gone = d.path().join("gone");
    let (added, logs) = with_config(&format!("[projects.'{}']\ntrust_level = \"untrusted\"\n", gone.display()), &gone);
    assert!(!added && logs.len() == 1, "{logs:?}");
    let other = format!("[projects.'{}']\ntrust_level = \"untrusted\"\n", d.path().join("別的").display());
    let (added, logs) = with_config(&other, &gone);
    assert!(added && logs.len() == 1, "{logs:?}");
}

#[test]
fn 設定檔解析不了就不加_紀錄不帶檔案內容() {
    let d = tempfile::tempdir().unwrap();
    let (added, logs) = with_config("key = \"機密\n[[[", d.path());
    assert!(!added);
    assert!(logs.len() == 1 && !logs[0].contains("機密"), "{logs:?}");
}
