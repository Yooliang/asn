//! #3201：換班記一行（本機交接那條路）原本在 `thread::scope` 裡 `join`，後台不回就等到請求自己的 20 秒逾時（實測舊寫法 20 秒就回來），
//! 所以等待的上限本來就有，這個時限不縮短它：它是防呆，萬一請求自己的逾時沒作用，換班也不會被這一行卡住。
//! 現在包在 `timeout` 裡，超過就取消、寫一行 log、換班結果不受影響；測試用縮短的時限（400 毫秒）驗它真的截斷得掉。
//! 還原驗證：`chat_note_within` 拿掉 `timeout`（直接 `self.chat_note(...)`）→ 第一支紅（要等到 20 秒的請求逾時）。
use super::*;
use std::time::{Duration, Instant};

#[test]
fn _3201_換班記一行_後台收了連線不回_最多等到時限_寫一行_log_不回東西() {
    let st = Arc::new(Mutex::new(Srv { hang_chat_note: true, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    let t0 = Instant::now();
    let got = r.ops.chat_note_within("P-3201", "handover_ok", Duration::from_millis(400));
    let took = t0.elapsed();
    assert_eq!(got, None, "沒寄成就是沒有編號");
    assert!(took >= Duration::from_millis(300), "有等到時限才放手：{took:?}");
    assert!(took < Duration::from_secs(10), "要在時限附近回來，不是等到請求自己的 20 秒逾時：{took:?}");
    assert!(r.log.has("chat-note handover_ok") && r.log.has("沒有結果，不等了"), "放手要寫一行原因：{:?}", r.log.recent());
    assert!(st.lock().unwrap().notes.is_empty(), "後台沒收到東西");
}

#[test]
fn _3201_換班記一行_後台正常回_照舊拿到編號_不寫放手那一行() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    let got = r.ops.chat_note_within("P-3201", "handover_ok", Duration::from_secs(25));
    assert_eq!(got.as_deref(), Some("00000000-0000-0000-0000-000000003163"));
    assert_eq!(st.lock().unwrap().notes.len(), 1);
    assert!(!r.log.has("沒有結果，不等了"), "{:?}", r.log.recent());
}

#[test]
fn _3201_換班記一行_舊後台不認得_照舊記原因_回不出編號() {
    let st = Arc::new(Mutex::new(Srv { no_chat_note: true, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st);
    assert_eq!(r.ops.chat_note_within("P-3201", "handover_ok", Duration::from_secs(25)), None);
    assert!(r.log.has("chat-note handover_ok") && !r.log.has("沒有結果，不等了"), "{:?}", r.log.recent());
}
