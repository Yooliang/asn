use super::super::of;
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
    let exe = dir.path().join("bin").join("mcode");
    let inside = dir_of(of("mcode").unwrap(), &exe);
    put(&exe, "run");
    put(&inside.join("cli.js"), "cli");
    put(&inside.join("node_modules").join("x").join("index.js"), "x");
    let pc = Pc { home: dir.path().join("setup"), _dir: dir, exe, inside };
    keep(&pc.home, of("mcode").unwrap(), &pc.exe).unwrap();
    pc
}

#[test]
fn _9226_asn_裝好的那一份沒被動過_才拿來登入() {
    let mcode = of("mcode").unwrap();
    let pc = installed();
    assert_eq!(unchanged(&pc.home, mcode), Some(pc.exe.clone()));
    assert!(unchanged(&pc.home, of("pi").unwrap()).is_none(), "別的程式沒有記錄");
    type Change = (&'static str, fn(&Pc));
    let changes: [Change; 5] = [
        ("程式被改", |pc| put(&pc.inside.join("cli.js"), "evil")),
        ("它用的套件被改", |pc| put(&pc.inside.join("node_modules").join("x").join("index.js"), "evil")),
        ("多一個檔", |pc| put(&pc.inside.join("new.js"), "x")),
        ("入口被換", |pc| put(&pc.exe, "evil")),
        ("移除了", |pc| std::fs::remove_file(&pc.exe).unwrap()),
    ];
    for (why, change) in changes {
        let pc = installed();
        change(&pc);
        assert_eq!(unchanged(&pc.home, mcode), None, "{why}");
    }
}

#[test]
fn _9226_重裝之後照新的算_記錄壞掉就當沒有() {
    let mcode = of("mcode").unwrap();
    let pc = installed();
    put(&pc.inside.join("cli.js"), "new version");
    keep(&pc.home, mcode, &pc.exe).unwrap();
    assert!(unchanged(&pc.home, mcode).is_some());
    put(&note(&pc.home, "mcode"), "{");
    assert!(noted(&pc.home, "mcode").is_none() && unchanged(&pc.home, mcode).is_none());
}
