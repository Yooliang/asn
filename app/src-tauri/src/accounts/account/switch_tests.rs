use super::*;
use serde_json::json;
use std::fs;

fn refused(code: &str) -> Result<Value, CallErr> {
    Err(CallErr { code: code.into(), text: super::super::error_text(code) })
}
fn offline() -> Result<Value, CallErr> {
    Err(CallErr { code: String::new(), text: "連不上後台，請檢查網路".into() })
}
fn put(dir: &Path, file: &str) {
    let f = dir.join(file);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, "x").unwrap();
}
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = entries(dir).into_iter().map(|(n, _)| n).collect();
    v.sort();
    v
}

#[test]
fn 別人的帳號登入_擋住_重開還是擋住_換回本人才放行() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert_eq!(after_claim(d, "甲", Ok(json!({"ok": true}))).unwrap().state, "bound");
    assert!(!blocked(d));
    assert_eq!(after_claim(d, "乙", refused("already_claimed")).unwrap().state, "other_account");
    assert!(blocked(d), "關掉再開，記號還在");
    assert_eq!(after_claim(d, "乙", offline()).unwrap_err(), "連不上後台，請檢查網路", "擋住時斷線也不能進去");
    assert!(blocked(d));
    assert_eq!(after_claim(d, "甲", Ok(json!({"already": true}))).unwrap().state, "bound");
    assert!(!blocked(d));
}

#[test]
fn 登入的不是上次那位_還沒對過就先留在登入畫面() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert!(!last_is_other(d, "乙"), "沒有紀錄的舊安裝照舊");
    after_claim(d, "甲", Ok(json!({}))).unwrap();
    assert!(!last_is_other(d, "甲"));
    assert!(last_is_other(d, "乙"));
    after_claim(d, "乙", Ok(json!({}))).unwrap();
    assert!(!last_is_other(d, "乙"));
}

#[test]
fn 登出不忘記上次是誰() {
    let src = include_str!("../account.rs");
    let body = &src[src.find("pub async fn auth_logout").unwrap()..];
    let body = &body[..body.find("\n}").unwrap()];
    assert!(!body.contains("switch::"), "登出後別的帳號登入時，連不上後台也要認得出不是同一位");
}

#[test]
fn 連不上後台_本人照常進去_不是上次那位就不放行() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert_eq!(after_claim(d, "甲", offline()).unwrap().state, "pending", "沒有紀錄的舊安裝照舊");
    after_claim(d, "甲", Ok(json!({}))).unwrap();
    assert_eq!(after_claim(d, "甲", offline()).unwrap().state, "pending");
    assert!(after_claim(d, "乙", offline()).is_err());
    assert_eq!(after_claim(d, "甲", refused("tenant_not_yours")).unwrap().state, "pending");
}

#[test]
fn 改成自己的_重開時才清_只清這台存的訊息設定和舊金鑰_夥伴資料夾不動() {
    let (d, h) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (d, h) = (d.path(), h.path());
    for f in ["asn-chats.json", "asn-me.json", "asn-me.json.bad-1", "asn-onboard.json", "settings.json", "acct-taken.json", "device_key.bin", "device_known.json", "consent/a", "received/照片.jpg", "login.bin", "device_id", "voice.json", "stt/model.bin"] {
        put(d, f);
    }
    for f in ["old1.key", "new1.key", "other.key", "agents.json", "inbox/inbox.jsonl", "machine-old1/pending.json", "machine-old1/attachments/a.pdf", "machine-old1/workers/小傑/報告.md", "machine-new1/bridge.log"] {
        put(h, f);
    }
    after_claim(d, "乙", refused("already_claimed")).unwrap();
    begin(d, "old1", "new1", || Ok(())).unwrap();
    assert!(!blocked(d) && d.join("asn-chats.json").exists(), "還沒重開，先不刪");
    finish_at_startup(d, h, "new1");
    assert_eq!(names(d), ["device_id", "login.bin", "stt", "voice.json"]);
    assert_eq!(names(h), ["agents.json", "machine-new1", "machine-old1", "new1.key", "other.key"]);
    assert_eq!(names(&h.join("machine-old1")), ["workers"]);
    assert!(h.join("machine-old1/workers/小傑/報告.md").exists());
}

#[test]
fn 沒換成就什麼都不刪() {
    let (d, h) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (d, h) = (d.path(), h.path());
    put(d, "asn-chats.json");
    put(h, "machine-old1/pending.json");
    after_claim(d, "乙", refused("already_claimed")).unwrap();
    assert_eq!(begin(d, "old1", "new1", || Err("寫不進去".into())).unwrap_err(), "寫不進去");
    assert!(blocked(d), "金鑰沒寫好，照舊擋住");
    finish_at_startup(d, h, "new1");
    for (from, to, node) in [("old1", "new1", "old1"), ("old1", "new1", "other"), ("../x", "new1", "new1"), ("new1", "new1", "new1")] {
        save(&d.join(SWITCH_FILE), &Switch { from: from.into(), to: to.into() }).unwrap();
        finish_at_startup(d, h, node);
        assert!(!d.join(SWITCH_FILE).exists(), "{from}");
    }
    assert!(d.join("asn-chats.json").exists() && h.join("machine-old1/pending.json").exists());
}

#[test]
fn 沒有夥伴資料夾時_舊資料夾整個拿掉() {
    let (d, h) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put(h.path(), "machine-old1/pending.json");
    begin(d.path(), "old1", "new1", || Ok(())).unwrap();
    finish_at_startup(d.path(), h.path(), "new1");
    assert_eq!((names(h.path()).len(), names(d.path()).len()), (0, 0));
}

#[cfg(unix)]
#[test]
fn 有東西刪不掉_記號留著下次開啟再刪_連結只拿掉連結本身() {
    let (d, h) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (d, h) = (d.path(), h.path());
    put(h, "not-a-dir");
    put(h, "別處/照片.jpg");
    std::os::unix::fs::symlink(h.join("別處"), d.join("received")).unwrap();
    begin(d, "old1", "new1", || Ok(())).unwrap();
    finish_at_startup(d, &h.join("not-a-dir"), "new1");
    assert!(d.join(SWITCH_FILE).exists());
    finish_at_startup(d, h, "new1");
    assert_eq!(names(d).len(), 0);
    assert!(h.join("別處/照片.jpg").exists());
}
