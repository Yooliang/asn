use super::*;

const HOUR: u64 = 3_600_000;

fn own(n: u32, to: &str, sent: u64) -> Value {
    mail(n, json!({"trust": "owner", "from_node": "P", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "to_agent": to, "created_at": crate::quota_core::iso_secs(sent as i64)}))
}

fn notices(h: &H) -> Vec<String> {
    h.fr.sent().iter().filter_map(|m| m["body"].as_str().map(String::from)).collect()
}

async fn closed() -> H {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    h
}

async fn wake(h: &mut H, now: u64) {
    put_session(h.sessions.path(), 5009, "T-丙", "idle", 50);
    h.core.refresh_roster(now).await;
}

#[tokio::test]
async fn _7919_本人打給關著的夥伴_留著不退回不標已讀_醒來照順序送_註明原本時間() {
    let mut h = closed().await;
    for n in [1, 2] {
        h.fr.put(own(n, "T-丙", T0 + 2_000));
    }
    h.core.pull("test", T0 + 3_000).await;
    h.core.refresh_roster(T0 + HOUR).await;
    h.core.pull("test", T0 + HOUR).await;
    assert!(h.said().is_empty() && h.fr.acked().is_empty(), "它關著：不送也不標已讀 {:?}", h.fr.acked());
    assert!(notices(&h).is_empty(), "畫面上已經寫了會先留著，不另外通知：{:?}", notices(&h));
    assert!(!h.core.retry_due(T0 + 2 * HOUR), "還關著就不急著再收一次");
    wake(&mut h, T0 + 2 * HOUR).await;
    assert!(!h.core.retry_due(T0 + 2 * HOUR + 1_000), "剛開的那一下外掛和名字還沒好，先等一下");
    assert!(h.core.retry_due(T0 + 2 * HOUR + 3_000), "醒來幾秒內就再收一次信，不等兩分鐘一次的定時");
    h.core.pull("test", T0 + 2 * HOUR).await;
    let said = h.said();
    let first: Vec<usize> = [1, 2].iter().map(|n| said.iter().position(|t| t.contains(&format!("id={}", uid(*n)))).unwrap_or(usize::MAX)).collect();
    assert!(first[0] < first[1], "照寄出的順序：{said:?}");
    assert!(said[0].contains(&format!("id={}", uid(1))) && said[0].contains(&crate::bridge::mail::await_late_line(T0 / 1000 * 1000 + 2_000)), "{said:?}");
}

#[tokio::test]
async fn _7919_重開_asn_之後_還沒過期的照樣留著() {
    let mut h = closed().await;
    h.fr.put(own(1, "T-丙", T0 + 2_000));
    h.core.pull("test", T0 + 3_000).await;
    h.core.refresh_roster(T0 + 700_000).await;
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + HOUR);
    h.core.refresh_roster(T0 + HOUR).await;
    h.core.pull("test", T0 + HOUR).await;
    assert!(h.fr.acked().is_empty() && notices(&h).is_empty(), "{:?}", notices(&h));
}

#[tokio::test]
async fn _7919_留滿或等太久才退回_講清楚是哪一位_為什麼() {
    let mut h = closed().await;
    for n in 1..=21 {
        h.fr.put(own(n, "T-丙", T0 + 2_000));
    }
    h.core.pull("test", T0 + 3_000).await;
    assert_eq!(h.fr.acked(), vec![uid(21)], "前 20 則留著");
    assert_eq!(notices(&h), ["「T-丙」沒有開著，先留著的訊息已經滿了（20 則），這一則沒有送到。叫醒它之後請再傳一次。"]);
    h.core.refresh_roster(T0 + 13 * HOUR).await;
    h.core.pull("test", T0 + 13 * HOUR).await;
    assert_eq!(h.fr.acked().len(), 21);
    assert!(notices(&h)[1..].iter().all(|b| b == "「T-丙」12 小時都沒有開，先留著的這一則沒有送到。叫醒它之後請再傳一次。"), "{:?}", notices(&h));
}

#[tokio::test]
async fn _7919_別的_ai_寄的_沒聽過的名字_封存的夥伴_照舊當場退回() {
    let mut h = closed().await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.fr.put(own(2, "T-沒這位", T0 + 2_000));
    h.core.pull("test", T0 + 3_000).await;
    assert_eq!(h.fr.acked().len(), 2);
    let sealed = h.core.test_member("T-丙").id;
    h.core.cfg.archive_sync = true;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [sealed.to_string()]}]}));
    h.core.archive_tick(T0 + 4_000).await;
    h.fr.put(own(3, "T-丙", T0 + 4_000));
    h.core.pull("test", T0 + 5_000).await;
    assert_eq!(h.fr.acked().len(), 3);
    assert!(notices(&h).iter().all(|b| b.starts_with("找不到名叫")), "{:?}", notices(&h));
}

#[tokio::test]
async fn _7919_視窗開著卡在第一次確認_照舊直接說明不留() {
    use crate::launch::awaiting::Awaiting;
    let mut h = closed().await;
    let partner = crate::launch::stuck_resume::PartnerRef { id: "7".into(), name: "T-丙".into(), session_id: String::new(), mux: true, gui_pid: 500, started_ms: Some(1_000), cwd: "G:/w".into() };
    let list = vec![Awaiting { partner, pids: vec![7001], root_pid: 7001, started_ms: 1 }];
    h.core.set_awaiting_source(Arc::new(move |_| list.clone()));
    h.fr.put(own(1, "T-丙", T0 + 2_000));
    h.core.pull("test", T0 + 3_000).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(notices(&h)[0].contains("還沒進到對話"), "{:?}", notices(&h));
}

#[tokio::test]
async fn _7919_剛醒的視窗還掛著臨時名字_照後台記的夥伴代號送進去_不退回() {
    const SID: &str = "aaaaaaaa-1111-4222-8333-444444447919";
    let mut h = harness(&[("T-乙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5100, "T-丁", SID);
    h.core.refresh_roster(T0).await;
    let of = |h: &H, pid: u32| h.core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.clone()).unwrap().to_string();
    let id = of(&h, 5100);
    std::fs::remove_file(h.sessions.path().join("5100.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    let mut to_d = own(1, "T-丁", T0 + 2_000);
    to_d["to_partner_id"] = json!(id);
    h.fr.put(to_d);
    h.core.pull("test", T0 + 3_000).await;
    assert!(h.fr.acked().is_empty(), "關著先留著");
    put_session_with_id(h.sessions.path(), 5101, "w-f9", SID);
    h.core.refresh_roster(T0 + 60_000).await;
    assert_eq!(of(&h, 5101), id, "接回同一段對話就是同一位");
    h.core.pull("test", T0 + 60_000).await;
    assert!(notices(&h).is_empty(), "不說找不到：{:?}", notices(&h));
    assert!(h.said().iter().any(|t| t.contains(&format!("id={}", uid(1)))), "{:?}", h.said());
}

#[tokio::test]
async fn _7919_名字已經換別人接上_照名字送_不看舊代號() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    let other = h.core.roster.iter().find(|w| w.pid == 5000).and_then(|w| w.partner_id.clone()).unwrap().to_string();
    let mut m = own(1, "T-丙", T0 + 2_000);
    m["to_partner_id"] = json!(other);
    h.fr.put(m);
    h.core.pull("test", T0 + 3_000).await;
    assert!(h.said().iter().any(|t| t.contains("T-丙")), "{:?}", h.said());
}

#[tokio::test]
async fn _7919_電腦記的還是臨時名字_照代號留著_醒來送進去() {
    const SID: &str = "aaaaaaaa-1111-4222-8333-444444447920";
    let mut h = harness(&[("T-乙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5100, "w-f9", SID);
    h.core.refresh_roster(T0).await;
    let id = h.core.roster.iter().find(|w| w.pid == 5100).and_then(|w| w.partner_id.clone()).unwrap().to_string();
    std::fs::remove_file(h.sessions.path().join("5100.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    let mut m = own(1, "T-丁", T0 + 2_000);
    m["to_partner_id"] = json!(id);
    h.fr.put(m);
    h.core.pull("test", T0 + 3_000).await;
    assert!(h.fr.acked().is_empty() && notices(&h).is_empty(), "{:?}", notices(&h));
    put_session_with_id(h.sessions.path(), 5101, "T-丁", SID);
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.pull("test", T0 + 60_000).await;
    assert!(h.said().iter().any(|t| t.contains(&format!("id={}", uid(1)))), "{:?}", h.said());
}

#[tokio::test]
async fn _7919_改了名字_馬上寫進存檔_重開_asn_還認得新名字() {
    const SID: &str = "aaaaaaaa-1111-4222-8333-444444447921";
    let mut h = harness(&[("T-乙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5100, "w-f9", SID);
    h.core.refresh_roster(T0).await;
    put_session_with_id(h.sessions.path(), 5100, "T-丁", SID);
    h.core.refresh_roster(T0 + 2_000).await;
    std::fs::remove_file(h.sessions.path().join("5100.json")).unwrap();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 60_000);
    h.core.refresh_roster(T0 + 60_000).await;
    h.fr.put(own(1, "T-丁", T0 + 61_000));
    h.core.pull("test", T0 + 62_000).await;
    assert!(h.fr.acked().is_empty() && notices(&h).is_empty(), "{:?}", notices(&h));
}

#[tokio::test]
async fn _7919_夥伴一回來就再收一次_群組替它留著的也不用等() {
    for (back, pid, what) in [(T0 + 20_000, 5001, "關一下、同一位回來"), (T0 + 20_000, 5009, "關一下、換一位接上"), (T0 + 2 * HOUR, 5009, "關很久才回來")] {
        let mut h = closed().await;
        h.core.pull("test", T0 + 2_000).await;
        h.core.refresh_roster(back - 10_000).await;
        assert!(!h.core.retry_due(back), "{what}：沒有人回來就照原本的節奏");
        put_session(h.sessions.path(), pid, "T-丙", "idle", 50);
        h.core.refresh_roster(back).await;
        assert!(h.core.retry_due(back + 3_000), "{what}");
        h.core.pull("retry", back + 3_000).await;
        h.core.refresh_roster(back + 60_000).await;
        assert!(!h.core.retry_due(back + HOUR), "{what}：同一位一直開著不會一直重收");
    }
}

#[tokio::test]
async fn _7919_等太久退回之後_位子讓出來_後面再打的照樣留著() {
    let mut h = closed().await;
    for n in 1..=20 {
        h.fr.put(own(n, "T-丙", T0 + 2_000));
    }
    h.core.refresh_roster(T0 + 600_000).await;
    h.core.pull("test", T0 + 600_000).await;
    assert!(h.fr.acked().is_empty(), "20 則都留著");
    h.core.refresh_roster(T0 + 13 * HOUR).await;
    h.core.pull("test", T0 + 13 * HOUR).await;
    assert_eq!((h.fr.acked().len(), notices(&h).len()), (20, 20));
    h.fr.put(own(21, "T-丙", T0 + 13 * HOUR));
    h.core.pull("test", T0 + 13 * HOUR + 1_000).await;
    assert_eq!((h.fr.acked().len(), notices(&h).len()), (20, 20), "{:?}", notices(&h));
}
