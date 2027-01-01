use super::bind_cmd::*;
use crate::headless_remote::{self, RemoteCmd};
use crate::key_bind::tests::{lines, plain_loader, relay_of, FakeApi};
use crate::key_bind::{self, KeyState};
use std::path::Path;
use std::time::Duration;

const BIND_OK: &str = r#"{"user_code":"ABCD-2345","expires_in":600,"verify_url":"https://asnmessenger.web.app/link/"}"#;

fn a(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

async fn run(api: &FakeApi, dir: &Path, partner: bool, owner: Option<u32>) -> (Result<(), String>, Vec<String>) {
    let relay = relay_of(api);
    let owner_of = move |_: &Path| owner;
    let (said, say) = lines();
    let setup = Setup { dir, partner_window: partner, service_uid: 1000, owner_of: &owner_of, relay: &relay, load: plain_loader(), poll: Duration::from_millis(20) };
    let r = execute(&setup, &say).await;
    let out = said.lock().unwrap().clone();
    (r, out)
}

#[test]
fn 命令列_bind_認得_打錯回錯_說明有寫() {
    assert_eq!(headless_remote::parse(&a(&["bind"])).unwrap(), RemoteCmd::Bind);
    assert!(headless_remote::parse(&a(&["bind", "now"])).is_err());
    let usage = crate::headless::usage();
    for k in ["remote bind", "8 碼短碼", "夥伴視窗", "不用再核對指紋"] {
        assert!(usage.contains(k), "{k}");
    }
    let d = tempfile::tempdir().unwrap();
    assert_eq!(headless_remote::execute(d.path(), RemoteCmd::Bind).unwrap_err(), headless_remote::BIND_NEEDS_BACKEND);
}

#[test]
fn status_多一行設備金鑰_讀得到橋記下的狀態() {
    let d = tempfile::tempdir().unwrap();
    let t = headless_remote::execute(d.path(), RemoteCmd::Status).unwrap();
    assert!(t.contains("設備金鑰：還不知道"), "{t}");
    key_bind::write_state(d.path(), KeyState::NeedsBind).unwrap();
    let t = headless_remote::execute(d.path(), RemoteCmd::Status).unwrap();
    assert!(t.contains("這台的設備金鑰還沒被你的帳號核准，請在這台執行 asn-bridge remote bind"), "{t}");
    key_bind::write_state(d.path(), KeyState::Signed).unwrap();
    assert!(headless_remote::execute(d.path(), RemoteCmd::Status).unwrap().contains("設備金鑰：已登記為你本人的設備"));
}

#[tokio::test]
async fn 夥伴視窗裡執行_拒絕並講白話原因_不連後台() {
    let api = FakeApi::start();
    let d = tempfile::tempdir().unwrap();
    let (r, out) = run(&api, d.path(), true, None).await;
    assert_eq!(r.unwrap_err(), IN_PARTNER_WINDOW);
    assert!(IN_PARTNER_WINDOW.contains("SSH") && IN_PARTNER_WINDOW.contains("remote bind"));
    assert!(out.is_empty());
    assert_eq!(api.count("device_key_publish") + api.count("device_key_bind_start"), 0);
}

#[tokio::test]
async fn 不是服務帳號執行_拒絕() {
    let api = FakeApi::start();
    let d = tempfile::tempdir().unwrap();
    let (r, _) = run(&api, d.path(), false, Some(4242)).await;
    assert_eq!(r.unwrap_err(), WRONG_ACCOUNT);
    assert_eq!(api.count("device_key_publish"), 0);
}

#[tokio::test]
async fn 整個命令_印短碼不印網址_核准後完成_bridge_log_有紀錄但沒有短碼() {
    let api = FakeApi::start();
    api.on("device_key_publish", 409, r#"{"error":"sign_required"}"#).on("device_key_publish", 200, r#"{"ok":true,"signed":true}"#).on("device_key_bind_start", 200, BIND_OK);
    let d = tempfile::tempdir().unwrap();
    let (r, out) = run(&api, d.path(), false, Some(1000)).await;
    r.unwrap();
    let text = out.join("\n");
    assert!(text.contains("短碼：ABCD-2345") && !text.contains("://") && text.contains("已完成"), "{text}");
    let log = std::fs::read_to_string(d.path().join("bridge.log")).unwrap();
    let body = log_body(&log);
    assert!(log.contains("bind: ") && !body.contains("ABCD") && !body.contains("2345"), "{log}");
    assert_eq!(key_bind::read_state(d.path()), Some(KeyState::Signed));
}

fn log_body(log: &str) -> String {
    log.lines().map(|l| match l.split_once(' ') { Some((ms, rest)) if ms.len() >= 10 && ms.bytes().all(|b| b.is_ascii_digit()) => rest, _ => l }).collect::<Vec<_>>().join("\n")
}

#[test]
fn bridge_log_找短碼前先去掉每行開頭的時間戳_時間戳含短碼數字不算_內文寫了照樣抓到() {
    let stamped = "1797559523459 bind: 這台的設備金鑰已登記為你本人的設備\n1797559523460 bind: 完成";
    assert!(stamped.contains("2345"));
    assert!(!log_body(stamped).contains("2345"));
    assert!(log_body("1797559523459 bind: 短碼 ABCD-2345").contains("ABCD-2345"));
    assert!(log_body("1797559523459 bind: 完成\n1797559523460 2345").contains("2345"));
    assert!(log_body("1797559523459 bind: 完成\n2345 沒有時間戳的續行").contains("2345"));
}


#[tokio::test]
async fn _9240_雲端代理綁定時金鑰不被接受_叫他用雲端那種登入() {
    for (cloud, want) in [(false, key_bind::REVOKED_TEXT.to_string()), (true, key_bind::REVOKED_TEXT.replace("login", "login --cloud"))] {
        let api = FakeApi::start();
        api.on("device_key_publish", 401, r#"{"error":"unauthorized"}"#);
        let d = tempfile::tempdir().unwrap();
        if cloud {
            crate::cloud_node::joined(d.path(), "t1-cloud", None);
        }
        assert_eq!(run(&api, d.path(), false, Some(1000)).await.0.unwrap_err(), want);
    }
}
