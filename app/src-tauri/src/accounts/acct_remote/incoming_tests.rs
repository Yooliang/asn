//! 背景取切換指令（asn#2723）。待辦表是全域的：會呼叫 inbox() 的測試用 SERIAL 排隊，指令編號各自不同。
use super::tests::{creds, fake_server, switch_to_home, two_accounts};
use super::*;

static SERIAL: Mutex<()> = Mutex::new(());

fn switch_in(home: &Path) -> impl Fn(&str) -> Switch {
    let home = home.to_path_buf();
    move |_: &str| -> Switch { Box::new(switch_to_home(&home)) }
}

fn relay_of(rows: Vec<Value>) -> (Relay, std::sync::Arc<Mutex<Vec<String>>>) {
    let (url, seen) = fake_server(rows);
    (Relay::new(url, "k".into(), "W".into(), "W-ASN".into()), seen)
}

fn row(id: &str, signed: bool) -> Value {
    json!({ "id": id, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": signed })
}

fn asked(id: &str) -> Option<Pending> {
    inbox().ask.into_iter().find(|p| p.id == id)
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 沒有畫面也照樣切_免確認的當場切好_畫面之後讀到一次() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230001-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, true)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.len(), took.switched), (0, 1));
    assert!(creds(home.path()).contains("FAKE-B"), "沒有任何畫面讀過就已經切好");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"ok""#)));
    let done: Vec<Switched> = inbox().done.into_iter().filter(|d| d.id == ID).collect();
    assert_eq!(done, vec![Switched { id: ID.into(), email: "b@x.test".into(), requested_by: "P".into(), vendor: "claude".into(), error: String::new() }]);
    assert!(inbox().done.iter().all(|d| d.id != ID), "只給一次");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 要確認的掛著不切_畫面讀過就不放棄_按同意才切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230002-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, _seen) = relay_of(vec![row(ID, false)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.as_slice(), took.switched), ([ID.to_string()].as_slice(), 0));
    assert!(creds(home.path()).contains("FAKE-A"));
    assert_eq!(asked(ID), Some(Pending { id: ID.into(), email: "b@x.test".into(), requested_by: "P".into(), needs_confirm: true, vendor: "claude".into() }));
    assert!(!give_up_unread(&relay, data.path(), ID).await, "畫面讀過了");
    assert!(asked(ID).is_some(), "還沒處理就一直讀得到（畫面重載之後也跳得出來）");
    apply_with(&relay, data.path(), ID.into(), true, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"));
    assert!(asked(ID).is_none());
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 沒有畫面來讀_放棄並回報原因_之後按同意也不切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230003-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, false)]);
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert!(give_up_unread(&relay, data.path(), ID).await);
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"failed""#) && r.contains(NO_WINDOW)));
    assert!(!give_up_unread(&relay, data.path(), ID).await, "只放棄一次");
    assert!(asked(ID).is_none(), "放棄的不再跳框");
    assert!(apply_with(&relay, data.path(), ID.into(), true, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"));
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 設定暫時讀不到_簽章的也要在這台確認_不能直接切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let (first, second) = ("27230006-2222-3333-4444-555555555555", "27230007-2222-3333-4444-555555555555");
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    std::fs::create_dir(prefs_path(data.path())).unwrap();   // 用同名資料夾擋住讀取
    let (relay, _seen) = relay_of(vec![row(first, true), row(second, true)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.as_slice(), took.switched), ([first.to_string()].as_slice(), 0));
    assert!(apply_with(&relay, data.path(), first.into(), false, switch_to_home(home.path())).await.is_err(), "沒按確認不算數");
    assert!(creds(home.path()).contains("FAKE-A"));
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    apply_with(&relay, data.path(), second.into(), true, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"), "本人按了同意照樣切");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 設定隔離後還沒重存_別台的切換一律拒絕_在這台重新打開才恢復() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // 兩種起點：設定檔內容是壞的；只有副本、沒有設定檔
    let broken = |dir: &Path| std::fs::write(prefs_path(dir), "{壞掉").unwrap();
    let leftover = |dir: &Path| std::fs::write(dir.join("acct-prefs.json.bad-000000000000001-000000"), "{壞掉").unwrap();
    let cases: [(&dyn Fn(&Path), &str, &str); 2] = [
        (&broken, "27230004-2222-3333-4444-555555555555", "27230005-2222-3333-4444-555555555555"),
        (&leftover, "27230008-2222-3333-4444-555555555555", "27230009-2222-3333-4444-555555555555"),
    ];
    for (spoil, first, second) in cases {
        let home = two_accounts();
        let data = tempfile::tempdir().unwrap();
        spoil(data.path());
        let (relay, seen) = relay_of(vec![row(first, true), row(second, true)]);
        let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert_eq!((took.ask.len(), took.switched), (0, 0), "{first}");
        assert!(!allow_switch(data.path()), "勾框也顯示沒勾");
        assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(first) && r.contains(r#""status":"denied""#) && r.contains(NOT_ALLOWED)));
        assert!(creds(home.path()).contains("FAKE-A"), "{first}");
        set_allow_switch(data.path(), true).unwrap();
        assert!(allow_switch(data.path()), "在這台重新打開就恢復");
        let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert_eq!(took.switched, 1, "{second}");
        assert!(creds(home.path()).contains("FAKE-B"));
    }
}
