use super::*;

struct Home {
    _d: tempfile::TempDir,
    home: PathBuf,
    work: PathBuf,
    roots: SensitiveRoots,
}

fn home() -> Home {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().join("home");
    let work = d.path().join("work");
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    std::fs::create_dir_all(&work).unwrap();
    let roots = SensitiveRoots::build(&[home.clone()], &[]);
    Home { _d: d, home, work, roots }
}

fn read_blocked(h: &Home, raw: &str) -> bool {
    is_sensitive_read(raw, &ReadCtx { roots: &h.roots, base: &h.work, tool: ReadTool::Single })
}

pub(in crate::bridge::engines) fn slashed(abs: &str) -> String {
    let p = abs.replace('\\', "/");
    if p.starts_with('/') { p } else { format!("/{p}") }
}

pub(in crate::bridge::engines) fn odd_forms(abs: &str) -> Vec<(String, bool)> {
    let abs = slashed(abs);
    let bs = abs.replace('/', "\\");
    let bare = abs.trim_start_matches('/');
    let mut v = vec![
        (format!("file:{bare}"), true),
        (format!("FILE:{bare}"), true),
        (format!("file:\\\\\\{}", bs.trim_start_matches('\\')), false),
        (format!("file:///{}", bs.trim_start_matches('\\')), false),
        (format!("file://localhost{abs}"), true),
        (format!("file://LOCALHOST{abs}"), true),
        (format!(" file://{abs}"), cfg!(not(windows))),
        (format!("\u{1}file://{abs}"), cfg!(not(windows))),
        (format!("file:\t//{abs}"), cfg!(not(windows))),
        (format!("fi\tle://{abs}"), cfg!(not(windows))),
        (format!("file://{abs}\n"), false),
    ];
    if cfg!(not(windows)) {
        v.push((format!("file:W\\..\\{}", bs.trim_start_matches('\\')), false));
    }
    v
}

#[test]
fn 檔案網址_無斜線_反斜線_夾空白與控制字元的寫法_讀取判定照擋() {
    let h = home();
    let sensitive = h.home.join(".ssh").join("id").display().to_string();
    for (f, _) in odd_forms(&sensitive) {
        assert!(read_blocked(&h, &f), "{f:?}");
    }
    let split = slashed(&sensitive).replace(".ssh", ".s\tsh");
    assert!(read_blocked(&h, &format!("file://{split}")));
    let ordinary = h.work.join("a.txt").display().to_string();
    let plain: Vec<String> = odd_forms(&ordinary).into_iter().filter(|(_, ok)| *ok).map(|(f, _)| f).collect();
    assert!(plain.len() >= if cfg!(windows) { 4 } else { 8 });
    for f in plain {
        assert!(!read_blocked(&h, &f), "正常工作資料夾的檔照樣放行：{f:?}");
    }
}

#[test]
fn 檔案網址_各種寫法的形式清單() {
    assert_eq!(file_url_forms("file:tmp/a"), ["tmp/a", "/tmp/a"]);
    assert_eq!(file_url_forms(" fi\tle:///a/b \n"), [" fi\tle:///a/b \n", "/a/b"]);
    assert!(file_url_forms("file:\\\\\\a\\b").contains(&"/a/b".to_string()));
    assert_eq!(file_url_forms("/plain/a"), ["/plain/a"]);
    assert!(file_url_has_mark(" file:///w#1/a") && file_url_has_mark("FILE:///w?x") && !file_url_has_mark("file:///w/a") && !file_url_has_mark("/w#1/a"));
}

#[cfg(unix)]
#[test]
fn 硬連結_工作資料夾裡的檔是敏感檔的硬連結_讀取照擋_每次請求重比() {
    let h = home();
    let secret = h.home.join(".ssh").join("id");
    std::fs::write(&secret, "k").unwrap();
    let link = h.work.join("copy");
    std::fs::hard_link(&secret, &link).unwrap();
    let path = link.display().to_string();
    assert!(read_blocked(&h, &path));
    assert!(read_blocked(&h, &format!("file://{path}")));
    std::os::unix::fs::symlink(&link, h.work.join("sym")).unwrap();
    assert!(read_blocked(&h, &h.work.join("sym").display().to_string()), "先跟完捷徑再比");
    let a = h.work.join("a.txt");
    std::fs::write(&a, "x").unwrap();
    std::fs::hard_link(&a, h.work.join("b.txt")).unwrap();
    assert!(!read_blocked(&h, &a.display().to_string()), "兩個都是工作資料夾裡的檔，連結數大於 1 也放行");
    assert!(!read_blocked(&h, &h.work.join("none.txt").display().to_string()));
    let swap = h.work.join("swap");
    std::fs::write(&swap, "x").unwrap();
    assert!(!read_blocked(&h, &swap.display().to_string()));
    std::fs::remove_file(&swap).unwrap();
    std::fs::hard_link(&secret, &swap).unwrap();
    assert!(read_blocked(&h, &swap.display().to_string()), "同一個名字換成敏感檔的硬連結，下一次請求要擋");
}

#[cfg(unix)]
#[test]
fn 硬連結_每個根各有自己的比對上限_先淺後深_一個根塞滿不影響別的根() {
    for reversed in [false, true] {
        let mut h = home();
        if reversed {
            h.roots.roots.reverse();
            h.roots.env_roots.reverse();
        }
        let secret = h.home.join(".ssh").join("id");
        std::fs::write(&secret, "k").unwrap();
        let link = h.work.join("copy");
        std::fs::hard_link(&secret, &link).unwrap();
        let deep = h.home.join(".claude").join("a").join("b");
        std::fs::create_dir_all(&deep).unwrap();
        for i in 0..40 {
            std::fs::write(deep.join(format!("f{i}")), "x").unwrap();
        }
        assert!(h.roots.hardlink_hit_within(&link, 30), "一個根塞滿，別的根的金鑰照樣看得到：根的順序反過來={reversed}");
        assert!(!h.roots.hardlink_hit_within(&h.work.join("a.txt"), 30));
    }
    let h = home();
    let secret = h.home.join(".ssh").join("id");
    std::fs::write(&secret, "k").unwrap();
    let nested = h.home.join(".ssh").join("d1").join("d2").join("hidden");
    std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
    std::fs::write(&nested, "k").unwrap();
    let link2 = h.work.join("copy2");
    std::fs::hard_link(&nested, &link2).unwrap();
    assert!(h.roots.hardlink_hit_within(&link2, 100), "深一點的也比得到");
    assert!(!h.roots.hardlink_hit_within(&link2, 2), "超過上限放行（並寫一行 log）");
}

#[test]
fn 大小寫_讀取側在不分大小寫的系統上換了大小寫仍擋_分大小寫的系統不變() {
    use super::build::FOLD_FOR_TEST;
    for (fold, want) in [(true, true), (false, cfg!(windows))] {
        FOLD_FOR_TEST.with(|c| c.set(Some(fold)));
        let h = home();
        let upper = h.home.join(".SSH").join("id").display().to_string();
        assert_eq!(read_blocked(&h, &upper), want, "fold={fold}");
        assert_eq!(read_blocked(&h, &format!("file://{}", slashed(&upper))), want, "fold={fold}");
        assert!(read_blocked(&h, &h.home.join(".ssh").join("id").display().to_string()), "原寫法每個系統都擋：fold={fold}");
        assert!(!read_blocked(&h, &h.work.join("a.txt").display().to_string()));
        FOLD_FOR_TEST.with(|c| c.set(None));
    }
}

#[cfg(unix)]
#[test]
fn 硬連結_前綴檔也掃_讀寫兩側都擋() {
    let h = home();
    std::fs::create_dir_all(h.home.join(".cargo")).unwrap();
    std::fs::create_dir_all(h.home.join(".terraform.d")).unwrap();
    let roots = SensitiveRoots::build(&[h.home.clone()], &[]);
    for (dir, name) in [(".cargo", "credentials.toml"), (".cargo", "credentials"), (".terraform.d", "credentials.tfrc.json")] {
        let secret = h.home.join(dir).join(name);
        std::fs::write(&secret, "k").unwrap();
        let link = h.work.join(format!("copy-{name}"));
        std::fs::hard_link(&secret, &link).unwrap();
        assert!(roots.hardlink_hit(&link), "{dir}/{name}");
        assert!(is_sensitive_read(&link.display().to_string(), &ReadCtx { roots: &roots, base: &h.work, tool: ReadTool::Single }), "讀取：{dir}/{name}");
        assert!(crate::bridge::engines::acp_policy::sensitive_write(&[link.display().to_string()], &h.home, &h.work, Some(&roots)), "寫入：{dir}/{name}");
    }
    let other = h.home.join(".cargo").join("config.toml");
    std::fs::write(&other, "x").unwrap();
    let link = h.work.join("copy-config");
    std::fs::hard_link(&other, &link).unwrap();
    assert!(!roots.hardlink_hit(&link), "前綴不符的檔不算");
}

#[cfg(unix)]
#[test]
fn 硬連結_同一個根淺層有金鑰_深層塞滿_先淺後深才看得到() {
    let h = home();
    let mut links = vec![];
    for i in 0..8 {
        let key = h.home.join(".ssh").join(format!("k{i}"));
        std::fs::write(&key, "k").unwrap();
        let link = h.work.join(format!("l{i}"));
        std::fs::hard_link(&key, &link).unwrap();
        links.push(link);
        let deep = h.home.join(".ssh").join(format!("d{i}")).join("e").join("f");
        std::fs::create_dir_all(&deep).unwrap();
        for j in 0..20 {
            std::fs::write(deep.join(format!("x{j}")), "x").unwrap();
        }
    }
    for link in &links {
        assert!(h.roots.hardlink_hit_within(link, 30), "{}", link.display());
    }
}
