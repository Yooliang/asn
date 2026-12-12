use super::*;
use serde_json::json;

fn put(p: &Path) -> String {
    format!("file://{}", p.display())
}

fn write_verdict(allow: &Path, raw: &str) -> Verdict {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [format!("{}", allow.display())]})), allow);
    decide(&p, &Req { category: "write".into(), paths: vec![raw.into()], ..Default::default() }, allow).0
}

#[test]
fn 檔案網址_帶井號或問號時截斷後的那份也要過() {
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let h = d.path().join("home");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    for mark in ["#", "?"] {
        let sensitive = format!("{}{mark}x/id", put(&h.join(".ssh")));
        assert!(sensitive_write(&[sensitive.clone()], &h, &w, None), "{sensitive}");
        let outside = format!("{}{mark}/../../{}", put(&h.join("elsewhere")), w.join("a.txt").display().to_string().trim_start_matches('/'));
        assert_eq!(write_verdict(&w, &outside), Verdict::Deny, "{outside}");
        assert_eq!(write_verdict(&w, &format!("{}{mark}x", put(&w.join("a.txt")))), Verdict::Allow, "兩份都在資料夾裡照常放行");
    }
    assert!(!sensitive_write(&[put(&w.join("a.txt"))], &h, &w, None));
}

#[test]
fn 檔案網址_其他寫法的寫入判定_敏感位置與白名單都照擋() {
    use super::super::acp_sensitive::tests_url::{odd_forms, slashed};
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let h = d.path().join("home");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    let sensitive = h.join(".ssh").join("id").display().to_string();
    for (f, _) in odd_forms(&sensitive) {
        assert!(sensitive_write(&[f.clone()], &h, &w, None), "{f:?}");
        assert_eq!(write_verdict(&w, &f), Verdict::Deny, "{f:?}");
    }
    assert!(sensitive_write(&[format!("file://{}", slashed(&sensitive).replace(".ssh", ".s\tsh"))], &h, &w, None));
    let ordinary = w.join("a.txt").display().to_string();
    let plain: Vec<String> = odd_forms(&ordinary).into_iter().filter(|(_, ok)| *ok).map(|(f, _)| f).collect();
    assert!(plain.len() >= if cfg!(windows) { 4 } else { 8 });
    for f in plain {
        let (pp, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [format!("{}", w.display())]})), &w);
        let why = decide(&pp, &Req { category: "write".into(), paths: vec![f.clone()], ..Default::default() }, &w).1;
        assert_eq!(write_verdict(&w, &f), Verdict::Allow, "正常工作資料夾的檔照樣放行：{f:?} {why}");
        assert!(!sensitive_write(&[f.clone()], &h, &w, None), "{f:?}");
    }
    assert_eq!(write_verdict(&w, &format!("file://127.0.0.1{ordinary}")), Verdict::Deny, "別的主機名當網路路徑，不在工作資料夾內");
    let escape = format!("file://W\\dir/..\\..{}", sensitive.replace('/', "\\"));
    assert_eq!(write_verdict(&w, &escape), Verdict::Deny);
}

#[cfg(unix)]
#[test]
fn 檔案網址_捷徑指到敏感位置的也擋_網址有井號或問號時講明怎麼改() {
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let h = d.path().join("home");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh"), w.join("link")).unwrap();
    assert!(sensitive_write(&[format!("file://{}/link/id", w.display())], &h, &w, None));
    assert!(sensitive_write(&[format!("file:{}/link/id", w.display().to_string().trim_start_matches('/'))], &h, &w, None));
    let odd = d.path().join("w#1");
    std::fs::create_dir_all(&odd).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [format!("{}", odd.display())]})), &odd);
    let req = Req { category: "write".into(), paths: vec![format!("file://{}/a.txt", odd.display())], ..Default::default() };
    let (v, why) = decide(&p, &req, &odd);
    assert_eq!(v, Verdict::Deny);
    assert!(why.contains("%23") && why.contains("%3F"), "{why}");
    let encoded = Req { category: "write".into(), paths: vec![format!("file://{}/a.txt", odd.display().to_string().replace('#', "%23"))], ..Default::default() };
    assert_eq!(decide(&p, &encoded, &odd).0, Verdict::Allow);
    let plain = Req { category: "write".into(), paths: vec![format!("{}/a.txt", odd.display())], ..Default::default() };
    assert_eq!(decide(&p, &plain, &odd).0, Verdict::Allow);
}

#[cfg(unix)]
#[test]
fn 硬連結_寫入也擋_清單裡不存在的檔與一般檔照樣放行() {
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let h = d.path().join("home");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    let secret = h.join(".ssh").join("id");
    std::fs::write(&secret, "k").unwrap();
    std::fs::hard_link(&secret, w.join("copy")).unwrap();
    let roots = std::sync::Arc::new(crate::bridge::engines::acp_sensitive::SensitiveRoots::build(&[h.clone()], &[]));
    let verdict = |file: &str| if sensitive_write(&[w.join(file).display().to_string()], &h, &w, Some(&roots)) { Verdict::Deny } else { Verdict::Allow };
    assert_eq!(verdict("copy"), Verdict::Deny);
    std::fs::write(w.join("a.txt"), "x").unwrap();
    std::fs::hard_link(w.join("a.txt"), w.join("b.txt")).unwrap();
    assert_eq!(verdict("a.txt"), Verdict::Allow);
    assert_eq!(verdict("new.txt"), Verdict::Allow);
    std::fs::write(w.join("swap"), "x").unwrap();
    assert_eq!(verdict("swap"), Verdict::Allow);
    std::fs::remove_file(w.join("swap")).unwrap();
    std::fs::hard_link(&secret, w.join("swap")).unwrap();
    assert_eq!(verdict("swap"), Verdict::Deny, "每次請求重比，不留舊結果");
}
