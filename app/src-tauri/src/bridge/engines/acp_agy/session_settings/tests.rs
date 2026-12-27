use super::*;
use crate::bridge::engines::acp_sensitive::roots_for_worker;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

struct Rig {
    d: tempfile::TempDir,
    home: PathBuf,
    work: PathBuf,
    perms: Permissions,
    env: Vec<(String, String)>,
}

fn touch(p: PathBuf) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, "x").unwrap();
}

fn rig() -> Rig {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap().join("Home");
    let asn = home.join(crate::home::NEW_NAME);
    let machine = asn.join("machine-1");
    let work = machine.join("workers").join("Gemini");
    for p in [asn.join("login.bin"), asn.join("claude-accounts/a/x"), machine.join("node.key"), machine.join("workers/別人/notes.md"), machine.join("attachments/a.txt"), work.join("a.txt"), home.join(".gemini/oauth_creds.json"), home.join(".gemini/antigravity-cli/brain/c1/plan.md"), home.join(".gemini/antigravity-cli/builtin/skills/a.md"), home.join(".cargo/credentials.old"), home.join(".cargo/config.toml")] {
        touch(p);
    }
    let env = vec![("USERPROFILE".to_string(), home.display().to_string())];
    let roots = roots_for_worker(&env, home.clone(), "Gemini", &[&work], &machine);
    let (mut perms, _) = crate::bridge::engines::acp_policy::normalize_permissions(None, &work);
    perms.sensitive = Some(Arc::new(roots));
    Rig { d, home, work, perms, env }
}

fn made(r: &Rig, ask_first: bool) -> (Value, Vec<String>) {
    let logs = Mutex::new(vec![]);
    let s = session_settings(&r.perms, &r.env, ask_first, &|m| logs.lock().unwrap().push(m));
    (serde_json::from_str(&s).unwrap(), logs.into_inner().unwrap())
}

fn shut(v: &Value, p: &std::path::Path) -> bool {
    let p = p.to_string_lossy().replace('\\', "/");
    let p = p.strip_prefix("//?/").unwrap_or(&p);
    v["permissions"]["deny"].as_array().unwrap().iter().filter_map(|r| r.as_str()?.strip_prefix("read_file(")?.strip_suffix(')')).any(|d| p == d || p.starts_with(&format!("{d}/")))
}

#[test]
fn _1917_禁讀清單_密碼位置都在裡面_自己的資料夾和附件沒被關在外面() {
    let r = rig();
    let (v, logs) = made(&r, false);
    let asn = r.home.join(crate::home::NEW_NAME);
    for p in [".ssh/id_rsa", ".aws/credentials", ".claude/x", ".netrc", ".cargo/credentials.old", ".cargo/credentials.toml", ".gemini/oauth_creds.json", "AppData/Local/Google/Chrome/User Data/Login"] {
        assert!(shut(&v, &r.home.join(p)), "{p} 要讀不到");
    }
    for p in ["login.bin", "claude-accounts/a/x", "machine-1/node.key", "machine-1/workers/別人/notes.md"] {
        assert!(shut(&v, &asn.join(p)), "{p} 要讀不到");
    }
    for p in [r.work.join("a.txt"), asn.join("machine-1/attachments/a.txt"), r.home.join(".gemini/antigravity-cli/brain/c1/plan.md"), r.home.join(".gemini/antigravity-cli/builtin/skills/a.md"), r.home.join(".cargo/config.toml"), r.home.join("Desktop/a.txt")] {
        assert!(!shut(&v, &p), "{} 要讀得到", p.display());
    }
    assert!(logs.is_empty(), "{logs:?}");
    assert!(v.get("toolPermission").is_none() && made(&r, true).0["toolPermission"] == "request-review");
}

#[test]
fn _1917_本人在_agy_設的允許和禁止清單照樣帶上_其他設定不帶_看不懂就記一行() {
    let r = rig();
    let file = r.home.join(".gemini/antigravity-cli/settings.json");
    std::fs::write(&file, r#"{"apiKey":"SECRET","permissions":{"allow":["command(git)"],"deny":["read_file(/mine)"]}}"#).unwrap();
    let (v, _) = made(&r, false);
    assert_eq!((&v["permissions"]["allow"], &v["permissions"]["deny"][0]), (&json!(["command(git)"]), &json!("read_file(/mine)")));
    assert!(!v.to_string().contains("SECRET") && shut(&v, &r.home.join(".ssh/id_rsa")));
    std::fs::write(&file, "{ SECRET").unwrap();
    let (v, logs) = made(&r, false);
    assert!(shut(&v, &r.home.join(".ssh/id_rsa")));
    assert!(logs.len() == 1 && logs[0].contains("看不懂") && !logs[0].contains("SECRET"), "{logs:?}");
}

#[test]
fn _1917_清單太長就先放固定的位置_放不下的記一行() {
    let r = rig();
    for i in 0..600 {
        touch(r.home.join(crate::home::NEW_NAME).join(format!("很長的名字-{i:0>60}")));
    }
    let (v, logs) = made(&r, false);
    assert!(v.to_string().len() <= MAX_LEN + 100, "{}", v.to_string().len());
    assert!(shut(&v, &r.home.join(".ssh/id_rsa")) && shut(&v, &r.home.join(".netrc")));
    assert!(logs.len() == 1 && logs[0].contains("放不下"), "{logs:?}");
    drop(r.d);
}
