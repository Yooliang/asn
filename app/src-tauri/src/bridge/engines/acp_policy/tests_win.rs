use super::*;
use serde_json::json;

fn s(p: &Path) -> String {
    format!("{}", p.display())
}

fn dirs_of(d: &str) -> Vec<PathBuf> {
    vec![PathBuf::from(d)]
}

#[test]
fn 視窗路徑_兩側用同一份整理() {
    let u = Path::new("C:\\Users\\u");
    let w = Path::new("C:\\w");
    for spelled in ["\\\\localhost\\C$\\Users\\u\\.ssh\\id", "\\\\localhost\\c$\\Users\\u\\.ssh.\\id"] {
        assert!(sensitive_write_as(&[spelled.to_string()], u, w, None, true), "{spelled}");
    }
    let unix_home = Path::new("/Users/u");
    let unix_work = Path::new("/w");
    for spelled in ["/Users/u/.ssh:x/id", "/Users/u/.ssh::$INDEX_ALLOCATION/id", "/Users/u/.ssh./id"] {
        assert!(sensitive_write_as(&[spelled.to_string()], unix_home, unix_work, None, true), "{spelled}");
    }
    assert!(!sensitive_write_as(&["/Users/u/notes:x/id".to_string()], unix_home, unix_work, None, true));
    assert!(!sensitive_write_as(&["\\\\localhost\\C$\\Users\\u\\notes\\id".to_string()], u, w, None, true));
}

#[test]
fn 視窗路徑_白名單用同一份整理() {
    let same = |a: &str, b: &str| norm_as(Path::new(a), true, true) == norm_as(Path::new(b), true, true);
    assert!(same("\\\\localhost\\C$\\w\\f.txt", "C:\\w\\f.txt"));
    assert!(same("C:\\w\\f.txt:stream", "c:\\W\\f.txt"));
    assert!(same("\\\\?\\C:\\w\\f.txt", "C:\\w\\f.txt"));
    assert!(same("C:\\w\\sub.\\f.txt", "C:\\w\\sub\\f.txt"));
    assert!(same("\\\\?\\UNC\\srv\\share\\x", "\\\\srv\\share\\x"));
    assert!(same("\\\\?\\unc\\SRV\\Share\\x", "\\\\srv\\share\\x"));
    assert!(!same("\\\\localhost\\C$\\other\\f.txt", "C:\\w\\f.txt"));
    assert!(!same("\\\\?\\UNC\\srv\\share2\\x", "\\\\srv\\share\\x"));
}

#[cfg(unix)]
#[test]
fn 路徑比對_不分大小寫只用在字面那一層() {
    let d = tempfile::tempdir().unwrap();
    let allowed = d.path().join("allowed");
    let other = d.path().join("ALLOWED");
    std::fs::create_dir_all(&allowed).unwrap();
    std::fs::create_dir_all(&other).unwrap();
    let dirs = vec![allowed.clone()];
    let ok = s(&allowed.join("f.txt"));
    let different = s(&other.join("f.txt"));
    assert!(inside_dirs_with(&ok, &dirs, d.path(), None, false, true));
    assert!(!inside_dirs_with(&different, &dirs, d.path(), None, false, true), "實際位置是另一個資料夾");
    assert!(!inside_dirs_with(&different, &dirs, d.path(), None, false, false));
}

#[cfg(windows)]
#[test]
fn 視窗路徑_真的磁碟上的各種寫法() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().join("home");
    let work = home.join("work");
    std::fs::create_dir_all(work.as_path()).unwrap();
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    let plain = s(&home.join(".ssh").join("id"));
    let drive = plain.get(..1).unwrap().to_string();
    let rest = plain.get(3..).unwrap().to_string();
    let admin = format!("\\\\localhost\\{drive}$\\{rest}");
    let stream = format!("{}:x", s(&home.join(".ssh")));
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&work)]})), &work);
    for spelled in [plain.clone(), admin, format!("{stream}\\id"), format!("\\\\?\\{plain}")] {
        assert!(sensitive_write(&[spelled.clone()], &home, &work, None), "{spelled}");
        let req = Req { category: "write".into(), paths: vec![spelled.clone()], ..Default::default() };
        assert_eq!(decide(&p, &req, &work).0, Verdict::Deny, "{spelled}");
    }
}

#[test]
fn 路徑比對_敏感位置在不分大小寫的系統上兩種大小寫都算() {
    let h = Path::new("/Users/u");
    let w = Path::new("/w");
    let upper = ["/Users/u/.SSH/id".to_string()];
    assert!(sensitive_write_with(&upper, h, w, None, false, true));
    assert!(!sensitive_write_with(&upper, h, w, None, false, false));
    assert!(sensitive_write_with(&["/Users/u/.ssh/id".to_string()], h, w, None, false, false));
}

#[test]
fn 路徑比對_環境變數指定的位置在不分大小寫的系統上兩種大小寫都算() {
    let h = Path::new("/Users/u");
    let w = Path::new("/w");
    let roots = SensitiveRoots::build(&[h.to_path_buf()], &[("CODEX_HOME".to_string(), "/data/codex-home".to_string())]);
    let lower = ["/data/codex-home/auth.json".to_string()];
    let mixed = ["/data/Codex-Home/auth.json".to_string()];
    for (win, mac, want) in [(false, false, cfg!(windows)), (false, true, true), (true, false, true)] {
        assert_eq!(sensitive_write_with(&mixed, h, w, Some(&roots), win, mac), want, "win={win} mac={mac}");
        assert!(sensitive_write_with(&lower, h, w, Some(&roots), win, mac), "原本的寫法每個系統都要擋：win={win} mac={mac}");
    }
    assert!(!sensitive_write_with(&["/data/other/x".to_string()], h, w, Some(&roots), false, true));
}
