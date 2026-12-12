use super::fake_claude::{GOOD_CODE, URL};
use super::rig::*;
use super::test_world::*;
use super::{record, run, verify};
use crate::device_id;

async fn open_sealed(rig: &Rig, b: Built, put: &serde_json::Value) -> crate::device_relay::Code {
    b.pending
        .open(&rig.node_pub(), put["t_eph_pub"].as_str().unwrap(), put["cipher"].as_str().unwrap(), put["t_sig"].as_str().unwrap(), now_s() + 1)
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn 已配對的手機_整段成功_網址加密送回_授權碼只進標準輸入() {
    let rig = Rig::new();
    rig.pair_phone();
    let (b, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (true, run::DONE_TEXT.to_string()));
    assert_eq!(rig.fake.read("got_code"), GOOD_CODE);
    let puts = rig.sealed_puts();
    assert_eq!(puts.len(), 1);
    assert_eq!(puts[0]["rid"], b.rid());
    let code = open_sealed(&rig, b, &puts[0]).await;
    assert_eq!(code.url.as_str(), URL);
    assert_eq!(code.code.len(), 12);
    assert!(code.code.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    let asks = rig.relay_srv.bodies("secret_request");
    assert_eq!(asks.len(), 1);
    assert_eq!(asks[0]["program"], run::PROGRAM);
    assert!(asks[0]["purpose"].as_str().unwrap().contains(code.code.as_str()), "用途要帶這次的短編號");
    assert_eq!(rig.relay_srv.count("device_key_publish"), 0, "授權代理不上傳公鑰");
}

#[tokio::test(flavor = "multi_thread")]
async fn 兩次授權_短編號不同_各自用途帶自己的編號() {
    let rig = Rig::new();
    rig.pair_phone();
    let mut ids = vec![];
    for _ in 0..2 {
        let (b, ask) = rig.request(None);
        rig.agent.handle(ask).await;
        let put = rig.sealed_puts().pop().unwrap();
        let id = open_sealed(&rig, b, &put).await.code.to_string();
        let purpose = rig.relay_srv.bodies("secret_request").pop().unwrap()["purpose"].as_str().unwrap().to_string();
        assert!(purpose.contains(&id));
        ids.push(id);
    }
    assert_ne!(ids[0], ids[1]);
    assert_eq!(rig.fake.spawns(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn 第一次接觸_帶對的證明_記住手機_碼用掉_通知本人_記錄不含碼() {
    let rig = Rig::new();
    let code = rig.issue_code();
    let (b, ask) = rig.request(Some(&code));
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (true, run::DONE_TEXT.to_string()));
    let known = device_id::live::known(&rig.work).unwrap();
    assert!(known.paired(P_NODE));
    let peer = known.peer(P_NODE).unwrap();
    assert!(!peer.login_ok && peer.confirmed_at.is_none(), "配對只授權授權，不開看畫面與打字");
    assert!(matches!(record::peek(&rig.work, crate::heartbeat::now_ms()).unwrap(), record::Peek::None), "碼單次使用");
    let alerts = rig.relay_srv.bodies("device_key_alert");
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0]["kind"], "first");
    let log = rig.log();
    assert!(log.contains("phone paired fp=") && !log.contains(&code) && !log.contains(&b.payload), "{log}");
    let second = rig.request(None);
    rig.agent.handle(second.1).await;
    assert!(rig.last_result().0, "配對過之後不用再帶碼");
}

#[tokio::test(flavor = "multi_thread")]
async fn 沒見過的手機沒帶證明_拒絕_不開授權程序() {
    let rig = Rig::new();
    rig.issue_code();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, verify::NEED_PAIR.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
    assert_eq!(rig.relay_srv.count("asn_setup_code_put") + rig.relay_srv.count("secret_request"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn 五次失敗作廢_log寫一行不含碼_之後正確的碼也不收() {
    let rig = Rig::new();
    let code = rig.issue_code();
    let wrong = if code.starts_with('0') { "1111111111111111" } else { "0000000000000000" };
    for _ in 0..4 {
        let (_, ask) = rig.request(Some(wrong));
        rig.agent.handle(ask).await;
    }
    assert!(rig.work.join(record::FILE).exists());
    let (_, ask) = rig.request(Some(wrong));
    rig.agent.handle(ask).await;
    assert!(!rig.work.join(record::FILE).exists(), "第五次作廢");
    let log = rig.log();
    assert!(log.contains("pairing code voided") && !log.contains(&code) && !log.contains(wrong), "{log}");
    let (_, ask) = rig.request(Some(&code));
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, verify::NEED_PAIR.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn 簽章壞也算一次失敗() {
    let rig = Rig::new();
    let code = rig.issue_code();
    for _ in 0..5 {
        let (mut b, _) = rig.request(Some(&code));
        b.sig = rig.phone_key.sign_b64(b"other");
        let ask = ask_of(&b, &rig.phone_pub());
        rig.agent.handle(ask).await;
    }
    assert!(!rig.work.join(record::FILE).exists(), "五次簽章壞同樣作廢");
}

#[tokio::test(flavor = "multi_thread")]
async fn 同一個要求編號第二次_拒絕() {
    let rig = Rig::new();
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask.clone()).await;
    rig.agent.handle(ask).await;
    assert_eq!(rig.results().last().unwrap(), &(false, super::agent::REPLAYED_TEXT.to_string()));
    assert_eq!(rig.fake.spawns(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn 設備金鑰還不存在_請先配對() {
    let rig = Rig::new();
    std::fs::remove_file(rig.work.join("device_key.bin")).unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, super::agent::NO_KEY_TEXT.to_string()));
    assert!(!rig.work.join("device_key.bin").exists(), "代理不建金鑰");
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權頁一直沒出現_六十秒語意_專屬文字_不送任何東西_子程序收乾淨() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("mode", "nourl");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::URL_TIMEOUT_TEXT.to_string()));
    assert!(!run::URL_TIMEOUT_TEXT.contains("這台電腦"), "不是桌面版那句");
    assert_eq!(rig.relay_srv.count("asn_setup_code_put") + rig.relay_srv.count("secret_request"), 0);
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(!std::fs::read_dir("/proc").unwrap().flatten().any(|e| std::fs::read(e.path().join("cmdline")).map(|c| String::from_utf8_lossy(&c).contains("31340.5")).unwrap_or(false)));
    assert!(!rig.work.join(super::agent::PID_FILE).exists());
}

#[test]
fn 等網址的上限是六十秒() {
    let cfg = super::agent::Config::live();
    assert_eq!(cfg.url_polls as u128 * cfg.url_every.as_millis(), 60_000);
}

#[tokio::test(flavor = "multi_thread")]
async fn 網址太長_固定白話失敗_不送任何東西() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("mode", "longurl");
    rig.fake.set("long_url", &format!("{URL}&pad={}", "a".repeat(1100)));
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::TOO_LONG_TEXT.to_string()));
    assert_eq!(rig.relay_srv.count("asn_setup_code_put") + rig.relay_srv.count("secret_request"), 0);
    assert!(rig.log().contains("over limit"));
    assert!(!rig.log().contains("pad="), "記錄只寫長度，不寫網址");
}

#[test]
fn 明文長度正好一千零二十四通過_多一個位元組失敗() {
    let w = world();
    let b = build(&w, now_s(), None);
    let req = b.pending.req.clone();
    let code = "abcdef012345";
    let exp = now_s() + 600;
    let base = "https://claude.com/cai/oauth/authorize?code=true&client_id=C&redirect_uri=R&state=S&code_challenge=H&pad=";
    let room = crate::device_relay::MAX_PLAIN - crate::device_relay::plain_len(base, code, exp);
    let exact = format!("{base}{}", "a".repeat(room));
    assert_eq!(crate::device_relay::plain_len(&exact, code, exp), crate::device_relay::MAX_PLAIN);
    assert!(crate::device_relay::seal(&req, &exact, code, exp, &w.node_key).is_ok());
    let over = format!("{exact}a");
    assert!(crate::device_relay::seal(&req, &over, code, exp, &w.node_key).is_err());
}
