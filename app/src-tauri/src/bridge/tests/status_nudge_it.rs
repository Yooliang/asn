use super::*;
const LINE: &str = "你的近期狀態超過一小時沒更新了";

async fn rig(state: &str, settings: super::super::BridgeSettings) -> (H, tempfile::TempDir) {
    let mut h = harness(&[("T-乙", state)]).await;
    let data = tempfile::tempdir().unwrap();
    super::super::write_settings(data.path(), settings).unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    h.fr.st.lock().unwrap().status_nudge = true;
    (h, data)
}

fn asks(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().status_asks.clone()
}

fn nudged(h: &H) -> Vec<bool> {
    h.said().iter().map(|t| t.contains(LINE)).collect()
}

#[tokio::test]
async fn 剛收過信的夥伴_下一封信附上更新狀態那一句_只帶代號() {
    let (mut h, _d) = rig("idle", Default::default()).await;
    h.forward(mail(1, json!({})), T0).await;
    assert!(asks(&h).is_empty(), "一小時內沒動靜就不問後台");
    h.forward(mail(2, json!({})), T0 + 60_000).await;
    assert_eq!(nudged(&h), [false, true]);
    let asked = asks(&h);
    assert_eq!(asked.len(), 1);
    assert!(asked[0]["partner_id"].as_str().is_some_and(|p| p.starts_with("p_")), "{asked:?}");
}

#[tokio::test]
async fn 忙碌中的夥伴不用先收過信() {
    let (mut h, _d) = rig("busy", Default::default()).await;
    h.forward(mail(1, json!({})), T0).await;
    assert_eq!(nudged(&h), [true]);
}

#[tokio::test]
async fn 後台說不用提醒_或本人的信_就不附() {
    let (mut h, _d) = rig("busy", Default::default()).await;
    h.fr.st.lock().unwrap().status_nudge = false;
    h.forward(mail(1, json!({})), T0).await;
    h.fr.st.lock().unwrap().status_nudge = true;
    h.forward(mail(2, json!({"trust": "owner"})), T0 + 1000).await;
    assert_eq!(nudged(&h), [false, false]);
    assert_eq!(asks(&h).len(), 1, "本人的信不問，也不佔掉這一小時的名額");
}

#[tokio::test]
async fn 開關關掉就不問也不附() {
    let (mut h, _d) = rig("busy", super::super::BridgeSettings { status_nudge_off: true, ..Default::default() }).await;
    h.forward(mail(1, json!({})), T0).await;
    assert_eq!(nudged(&h), [false]);
    assert!(asks(&h).is_empty());
}
