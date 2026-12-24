use super::*;

fn with_versions(r: &Rig, versions: &[&str], current: &str) {
    for v in versions {
        let bin = tools(r).join(v).join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("codex.exe"), v.as_bytes()).unwrap();
    }
    std::fs::write(tools(r).join(CURRENT_FILE), current).unwrap();
}

fn sorted_entries(r: &Rig) -> Vec<String> {
    let mut names = tools_entries(r);
    names.sort();
    names
}

#[test]
fn 更新完只留現在與更新前那兩版_不是版本的一律不碰_7071() {
    let r = rig(tar_gz(&good_files()));
    with_versions(&r, &["0.1.0", "0.2.0", "0.3.0"], "0.3.0");
    std::fs::create_dir_all(tools(&r).join("my-notes").join("bin")).unwrap();
    std::fs::write(tools(&r).join("my-notes").join("bin").join("codex.exe"), b"x").unwrap();
    std::fs::create_dir_all(tools(&r).join("0.0.9")).unwrap();
    std::fs::write(tools(&r).join("0.0.8"), b"file").unwrap();
    let (res, rec) = run(&r);
    assert_eq!(res.unwrap(), format!("已安裝 Codex {V}。"));
    let mut want = vec!["0.0.8", "0.0.9", "0.3.0", V, CURRENT_FILE, "my-notes"];
    want.sort();
    assert_eq!(sorted_entries(&r), want);
    assert_eq!(installed_in(&tools(&r)), Some(tools(&r).join(V).join("bin").join("codex.exe")));
    assert!(!rec.detail.contains("清不掉"));
}

#[cfg(unix)]
#[test]
fn 連到別處的資料夾不跟進去_7071() {
    let r = rig(tar_gz(&good_files()));
    with_versions(&r, &["0.3.0"], "0.3.0");
    let away = r.dir.path().join("away");
    std::fs::create_dir_all(away.join("bin")).unwrap();
    std::fs::write(away.join("bin").join("codex.exe"), b"x").unwrap();
    std::os::unix::fs::symlink(&away, tools(&r).join("0.1.0")).unwrap();
    run(&r).0.unwrap();
    assert!(tools(&r).join("0.1.0").exists() && away.join("bin").join("codex.exe").is_file());
}

#[test]
fn 舊版還在用清不掉_更新照樣成功_記一筆_下次再清_7071() {
    let r = rig(tar_gz(&good_files()));
    with_versions(&r, &["0.1.0", "0.2.0", "0.3.0"], "0.3.0");
    let go = |retire: &dyn Fn(&Path, &Path) -> std::io::Result<()>| install_and_tidy(&Deps { fetch: &r.fetch, sig: &r.sig, exec: &r.exec }, &tools(&r), &r.dir.path().join("work"), T, retire);
    let (res, rec) = go(&|_, _| Err(std::io::ErrorKind::PermissionDenied.into()));
    assert_eq!(res.unwrap(), format!("已安裝 Codex {V}。"), "畫面上照樣是成功");
    assert!(rec.ok && rec.line().contains("舊版 0.1.0、0.2.0 還清不掉"), "{}", rec.line());
    assert_eq!(std::fs::read(tools(&r).join("0.1.0").join("bin").join("codex.exe")).unwrap(), b"0.1.0", "清不掉的那一版還是完整的");
    std::fs::write(tools(&r).join(CURRENT_FILE), "0.3.0").unwrap();
    go(&retire).0.unwrap();
    let mut want = vec!["0.3.0", V, CURRENT_FILE];
    want.sort();
    assert_eq!(sorted_entries(&r), want);
}

#[test]
fn 更新沒成功_或重裝同一版_舊版一個都不少_7071() {
    let mut bad = rig(tar_gz(&good_files()));
    bad.exec = FakeExec(Ok("codex-cli 9.9.9".into()));
    with_versions(&bad, &["0.1.0", "0.2.0", "0.3.0"], "0.3.0");
    assert!(run(&bad).0.is_err());
    assert_eq!(sorted_entries(&bad), ["0.1.0", "0.2.0", "0.3.0", CURRENT_FILE]);

    let no_current = rig(tar_gz(&good_files()));
    with_versions(&no_current, &["0.1.0", "0.2.0"], "0.2.0");
    std::fs::remove_file(tools(&no_current).join(CURRENT_FILE)).unwrap();
    std::fs::create_dir_all(tools(&no_current).join(CURRENT_FILE).join("佔住")).unwrap();
    assert!(run(&no_current).0.is_err(), "current 寫不進去");
    assert!(tools(&no_current).join("0.1.0").is_dir() && tools(&no_current).join("0.2.0").is_dir());

    let same = rig(tar_gz(&good_files()));
    with_versions(&same, &["0.1.0", V], V);
    run(&same).0.unwrap();
    assert!(tools(&same).join("0.1.0").is_dir(), "不知道更新前是哪一版時不清");
}
