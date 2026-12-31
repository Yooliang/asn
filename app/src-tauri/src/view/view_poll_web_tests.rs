use super::*;

fn web_row(d: &device_id::DeviceKey, signed: bool) -> Value {
    let mut row = request(d, Scope::Input);
    row["scope"] = json!("input");
    row["from_platform"] = json!("web");
    row["from_name"] = json!("Chrome");
    if signed {
        row["from_signed"] = json!(true);
    }
    row
}

#[tokio::test]
async fn _4402_網頁來的請求沒有後台擔保_一律拒絕_不起看畫面() {
    let (_dd, d) = d_key();
    let rig = start(vec![vec![web_row(&d, false)]], |_| true);
    rig.wake.notify_one();
    until("回報拒絕", || rig.backend.count("term_view_stop") == 1).await;
    assert_eq!(rig.backend.bodies("term_view_stop")[0], json!({ "id": ID, "reason": "rejected" }));
    assert_eq!(rig.backend.count("term_view_accept") + rig.backend.count("device_key_alert"), 0);
    assert!(rig.host.ports.lock().unwrap().is_empty());
    assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_none());
    assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=rejected") && l.contains("reason=web_unsigned") && l.ends_with("src=web")), "{:?}", rig.host.logs.lock().unwrap());
    rig.task.abort();
}

#[tokio::test]
async fn _4402_網頁來的請求有後台擔保_接受_不記進認得的設備_不發通知_紅條寫網頁() {
    let (_dd, d) = d_key();
    let rig = start(vec![vec![web_row(&d, true)]], |_| true);
    rig.wake.notify_one();
    until("接受", || rig.backend.count("term_view_accept") == 1).await;
    until("組了 port", || rig.host.ports.lock().unwrap().len() == 1).await;
    assert_eq!(rig.host.ports.lock().unwrap()[0], (ID.to_string(), "網頁（Chrome）".to_string()));
    assert_eq!(*rig.host.port_mobile.lock().unwrap(), vec![true], "網頁算移動設備");
    assert_eq!(rig.backend.count("device_key_alert"), 0, "網頁不跳新設備通知");
    assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_none(), "網頁不記進認得的設備");
    assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=accepted") && l.ends_with("src=web")), "{:?}", rig.host.logs.lock().unwrap());
    rig.task.abort();
}

#[test]
fn _4402_網頁的紅條寫網頁加瀏覽器名稱_空白或怪字元只寫網頁() {
    assert_eq!(crate::input_consent::web_bar_label("Chrome"), "網頁（Chrome）");
    assert_eq!(crate::input_consent::web_bar_label("  "), "網頁");
    assert_eq!(crate::input_consent::web_bar_label("\u{202e}Edge\u{0007}"), "網頁（Edge）");
    assert_eq!(crate::input_consent::web_bar_label("Chrome（指紋 1234abcd）"), "網頁");
}

#[tokio::test]
async fn _4402_網頁有後台擔保但本人在這台移除過它_拒絕_紀錄寫本人不給() {
    let (_dd, d) = d_key();
    let rig = start(vec![vec![web_row(&d, true)]], |_| true);
    device_id::live::trust_signed(rig.dir.path(), "d", "工作機", &d.public_b64(), auth::now_ms()).unwrap();
    assert!(device_id::live::forget(rig.dir.path(), "d").unwrap());
    rig.wake.notify_one();
    until("回報拒絕", || rig.backend.count("term_view_stop") == 1).await;
    assert_eq!(rig.backend.bodies("term_view_stop")[0], json!({ "id": ID, "reason": "rejected" }));
    assert_eq!(rig.backend.count("term_view_accept") + rig.backend.count("device_key_alert"), 0);
    assert!(rig.host.ports.lock().unwrap().is_empty());
    assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_none());
    assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=rejected") && l.contains("reason=web_declined") && l.ends_with("src=web")), "{:?}", rig.host.logs.lock().unwrap());
    rig.task.abort();
}

#[tokio::test]
async fn _4402_關了移動設備查看_網頁來的也拒絕() {
    for signed in [true, false] {
        let (_dd, d) = d_key();
        let rig = start(vec![vec![web_row(&d, signed)]], |_| true);
        crate::settings::account_security::put(rig.dir.path(), "mobile_view", false).unwrap();
        rig.wake.notify_one();
        until("回報拒絕", || rig.backend.count("term_view_stop") == 1).await;
        assert_eq!(rig.backend.bodies("term_view_stop")[0], json!({ "id": ID, "reason": view_stream::MOBILE_OFF }), "{signed}");
        assert_eq!(rig.backend.count("term_view_accept"), 0);
        assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_none());
        rig.task.abort();
    }
}
