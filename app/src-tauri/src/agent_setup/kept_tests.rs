use super::*;

fn put(file: &Path, text: &str) {
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, text).unwrap();
}

struct Pc {
    _dir: tempfile::TempDir,
    home: PathBuf,
    exe: PathBuf,
    inside: PathBuf,
}

fn installed() -> Pc {
    let dir = tempfile::tempdir().unwrap();
    let (exe, inside) = (dir.path().join("bin").join("mcode"), dir.path().join("lib").join("code"));
    put(&exe, "run");
    put(&inside.join("cli.js"), "cli");
    put(&inside.join("node_modules").join("x").join("index.js"), "x");
    let pc = Pc { home: dir.path().join("setup"), _dir: dir, exe, inside };
    keep(&pc.home, "mcode", &pc.exe, Some(&pc.inside)).unwrap();
    keep(&pc.home, "grok", &pc.exe, None).unwrap();
    pc
}

#[test]
fn _9226_asn_裝好的那一份沒被動過_才拿來登入() {
    let pc = installed();
    for tool in ["mcode", "grok"] {
        assert_eq!(unchanged(&pc.home, tool), Some(pc.exe.clone()), "{tool}");
        assert!(has(&pc.home, tool));
    }
    assert!(unchanged(&pc.home, "pi").is_none() && !has(&pc.home, "pi"), "別的程式沒有記錄");
    type Change = (&'static str, bool, fn(&Pc));
    let changes: [Change; 5] = [
        ("程式被改", true, |pc| put(&pc.inside.join("cli.js"), "evil")),
        ("它用的套件被改", true, |pc| put(&pc.inside.join("node_modules").join("x").join("index.js"), "evil")),
        ("多一個檔", true, |pc| put(&pc.inside.join("new.js"), "x")),
        ("入口被換", false, |pc| put(&pc.exe, "evil")),
        ("移除了", false, |pc| std::fs::remove_file(&pc.exe).unwrap()),
    ];
    for (why, only_folder, change) in changes {
        let pc = installed();
        change(&pc);
        assert_eq!(unchanged(&pc.home, "mcode"), None, "{why}");
        assert_eq!(unchanged(&pc.home, "grok").is_some(), only_folder, "{why}：只有一個檔的看那個檔");
    }
}

#[test]
fn _9226_重裝之後照新的算_記錄壞掉或程式不在就當沒有() {
    let pc = installed();
    put(&pc.inside.join("cli.js"), "new version");
    keep(&pc.home, "mcode", &pc.exe, Some(&pc.inside)).unwrap();
    assert!(unchanged(&pc.home, "mcode").is_some());
    put(&note(&pc.home, "mcode"), "{");
    assert!(!has(&pc.home, "mcode") && unchanged(&pc.home, "mcode").is_none());
    std::fs::remove_file(&pc.exe).unwrap();
    assert!(!has(&pc.home, "grok"));
}
