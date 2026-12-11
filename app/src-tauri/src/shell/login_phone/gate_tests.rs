use super::agent::{CAP_VERSION, GATE_OFF_LINE, GATE_ON_LINE};
use super::rig::*;
use crate::bridge;
use std::time::Duration;

fn set_managed(rig: &Rig, on: bool) {
    bridge::update_settings(&rig.work, |s| s.allow_remote_launch = on).unwrap();
}

async fn report(rig: &Rig) {
    assert!(rig.relay.report_presence("9999.0.0", Duration::from_secs(5)).await);
}

async fn until_results(rig: &Rig, n: usize) {
    for _ in 0..400 {
        if rig.results().len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("等不到回報結果");
}

fn last_presence_body(rig: &Rig) -> serde_json::Value {
    rig.relay_srv.bodies("asn_presence").pop().unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn 遠端管理開著_在線回報帶能力_版本整數() {
    let rig = Rig::new();
    report(&rig).await;
    assert_eq!(last_presence_body(&rig)["caps"], serde_json::json!({ "login_phone": CAP_VERSION }));
}

#[tokio::test(flavor = "multi_thread")]
async fn 遠端管理關著_不帶能力_開回來又帶() {
    let rig = Rig::new();
    set_managed(&rig, false);
    report(&rig).await;
    assert!(last_presence_body(&rig).get("caps").is_none());
    set_managed(&rig, true);
    report(&rig).await;
    assert!(last_presence_body(&rig).get("caps").is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn 代理沒起來_沒有能力欄() {
    let srv = super::fake_relay::start();
    let relay = std::sync::Arc::new(crate::relay::Relay::new(srv.url.clone(), "k".into(), "N".into(), "w".into()));
    assert!(relay.report_presence("9999.0.0", Duration::from_secs(5)).await);
    assert!(srv.bodies("asn_presence")[0].get("caps").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn 遠端管理關著_每一輪都不碰網路_請求原封不動留在原處() {
    let rig = Rig::new();
    rig.pair_phone();
    set_managed(&rig, false);
    let (b, _) = rig.request(None);
    rig.set_presence(presence_fields(&b, &rig.phone_pub()));
    report(&rig).await;
    let before = rig.relay_srv.total();
    for _ in 0..3 {
        rig.agent.clone().on_report().await;
    }
    assert_eq!(rig.relay_srv.total(), before, "關著時代理不打任何一通");
    assert_eq!(rig.fake.spawns(), 0);
    assert!(rig.relay.take_setup_request_for_mode("relogin_phone").is_some(), "請求沒有被代理取走");
}

#[tokio::test(flavor = "multi_thread")]
async fn 開關狀態改變時才記一行() {
    let rig = Rig::new();
    for _ in 0..3 {
        rig.agent.clone().on_report().await;
    }
    set_managed(&rig, false);
    for _ in 0..3 {
        rig.agent.clone().on_report().await;
    }
    let log = rig.log();
    assert_eq!(log.matches(GATE_ON_LINE).count(), 0, "還沒有在線回報成功，代理不查");
    report(&rig).await;
    set_managed(&rig, true);
    rig.agent.clone().on_report().await;
    set_managed(&rig, false);
    rig.agent.clone().on_report().await;
    rig.agent.clone().on_report().await;
    let log = rig.log();
    assert_eq!(log.matches(GATE_ON_LINE).count(), 1, "{log}");
    assert!(log.matches(GATE_OFF_LINE).count() >= 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn 在線回報帶來請求_代理取走並完成() {
    let rig = Rig::new();
    rig.pair_phone();
    let (b, _) = rig.request(None);
    rig.set_presence(presence_fields(&b, &rig.phone_pub()));
    report(&rig).await;
    rig.agent.clone().on_report().await;
    until_results(&rig, 1).await;
    assert!(rig.last_result().0);
    assert!(rig.relay.take_setup_request_for_mode("relogin_phone").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn 只取自己的模式_別的請求留給原來的處理() {
    let rig = Rig::new();
    let (b, _) = rig.request(None);
    let mut fields = presence_fields(&b, &rig.phone_pub());
    fields["setup_mode"] = serde_json::json!("install");
    rig.set_presence(fields);
    report(&rig).await;
    rig.agent.clone().on_report().await;
    assert!(rig.relay.take_setup_request_for_mode("install").is_some());
    assert_eq!(rig.relay_srv.count("asn_setup_result"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn 同一時間只做一個_第二個請求不另開程序() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.relay_srv.script.hold_secret.store(true, std::sync::atomic::Ordering::SeqCst);
    let (b1, _) = rig.request(None);
    rig.set_presence(presence_fields(&b1, &rig.phone_pub()));
    report(&rig).await;
    rig.agent.clone().on_report().await;
    for _ in 0..400 {
        if rig.relay_srv.count("secret_request") == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(rig.relay_srv.count("secret_request"), 1);
    let (b2, _) = rig.request(None);
    rig.set_presence(presence_fields(&b2, &rig.phone_pub()));
    report(&rig).await;
    rig.agent.clone().on_report().await;
    assert_eq!(rig.fake.spawns(), 1, "第二個沒有另開授權程序");
    assert_eq!(rig.results().len(), 0, "第二個也沒有搶先回報");
    rig.relay_srv.script.hold_secret.store(false, std::sync::atomic::Ordering::SeqCst);
    until_results(&rig, 1).await;
    assert!(rig.last_result().0);
    assert!(rig.log().contains("another authorization is running"));
}
