use super::*;
use crate::bridge::engines::acp_admin::AcpAdmin;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::engines::acp_worker::handoff::NoHandoff;
use crate::bridge::engines::acp_worker::test_hooks::{fail_spawn_in, net_wait_for};

async fn blocking<T: Send + 'static>(admin: &ByShown, who: &str, f: impl FnOnce(&dyn AcpAdmin, WorkerKey) -> T + Send + 'static) -> T {
    let (a, key) = (admin.0.clone(), admin.0.key_of(who).unwrap());
    tokio::task::spawn_blocking(move || f(&*a, key)).await.unwrap()
}

async fn write(admin: &ByShown, who: &str, ask: &str) -> Result<String, NoHandoff> {
    let ask = ask.to_string();
    blocking(admin, who, move |a, k| a.write_handoff(&k, &ask)).await
}

fn answer(h: &EH, n: u32) -> Option<String> {
    h.fr.sent().iter().find(|s| s["reply_to"] == uid(n).as_str()).map(|s| s["body"].as_str().unwrap().to_string())
}

async fn mail(h: &mut EH, n: u32, who: &str, body: &str) -> String {
    h.put_pull(to_agent(n, who, body)).await;
    h.wait("回覆", |h| answer(h, n).is_some()).await;
    answer(h, n).unwrap()
}

async fn until_busy(admin: &ByShown, who: &str) {
    for _ in 0..200 {
        if admin.info(who).unwrap()["status"] == "busy" {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("沒有開始寫交接");
}

async fn acp_rig(who: &str, state: &tempfile::TempDir) -> (EH, ByShown) {
    let h = eh(Some(json!([worker(who, "acp", json!({}))])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, who, |p| p > 0).await;
    (h, admin)
}

#[tokio::test]
async fn _1917_acp_寫交接用原本那段對話_等的時候進來的信交給新對話_第一句帶交接() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    assert_eq!(blocking(&admin, "Gemini", |a, k| a.ready_to_hand_over(&k)).await.unwrap_err(), "它還沒有聊過，沒有東西可以交接");
    mail(&mut h, 1, "Gemini", "先聊一句").await;
    wait_not_busy(&admin, "Gemini").await;
    let old = session_of(&h, "wid-Gemini");
    assert_eq!(blocking(&admin, "Gemini", |a, k| a.ready_to_hand_over(&k)).await, Ok(()));
    let gate = state.path().join("放行");
    blocking(&admin, "Gemini", |a, k| a.hold_mail(&k, true)).await;
    let (a2, ask) = (admin.clone(), format!("@@GATE {}", gate.display()));
    let writing = tokio::spawn(async move { write(&a2, "Gemini", &ask).await });
    until_busy(&admin, "Gemini").await;
    h.put_pull(to_agent(2, "Gemini", "等的時候來的")).await;
    assert_eq!(admin.stop("Gemini").unwrap_err(), "它正在寫交接，寫完會自己換班；不想等就先按「停下這一輪」");
    std::fs::write(&gate, "").unwrap();
    let text = writing.await.unwrap().unwrap();
    assert!(text.contains("第2輪"), "在原本那段對話裡寫：{text}");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(answer(&h, 2).is_none(), "還沒換好，信先留著");
    assert_eq!(h.bodies().len(), 1, "交接不寄給任何人：{:?}", h.bodies());
    blocking(&admin, "Gemini", |a, k| a.take_over(&k, "你是下一任，交接：做到第三步")).await.unwrap();
    blocking(&admin, "Gemini", |a, k| a.hold_mail(&k, false)).await;
    h.wait("留著的信", |h| answer(h, 2).is_some()).await;
    assert!(answer(&h, 2).unwrap().contains("第1輪 含說明 接班"), "{:?}", h.bodies());
    assert_ne!(session_of(&h, "wid-Gemini"), old);
    assert!(mail(&mut h, 3, "Gemini", "再一封").await.contains("第2輪]"), "接班的話只說一次");
}

#[tokio::test]
async fn _1917_acp_寫交接時按停下_不換班_原本的對話接著用() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    mail(&mut h, 1, "Gemini", "先聊一句").await;
    wait_not_busy(&admin, "Gemini").await;
    let a2 = admin.clone();
    let writing = tokio::spawn(async move { write(&a2, "Gemini", "@@HOLD").await });
    until_busy(&admin, "Gemini").await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(blocking(&admin, "Gemini", |a, k| a.halt_turn(&k)).await.unwrap()["halted"], true);
    assert_eq!(writing.await.unwrap(), Err(NoHandoff { why: "寫交接的時候被停下來了".into(), try_new_chat: false }));
    assert!(mail(&mut h, 2, "Gemini", "接著做").await.contains("第2輪]"));
    assert_eq!(h.bodies().len(), 2, "沒有人收到停下的說明：{:?}", h.bodies());
}

#[tokio::test]
async fn _1917_acp_原本的對話不見了_不拿新對話的回答當交接_給開新對話的出路() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    mail(&mut h, 1, "Gemini", "先聊一句").await;
    wait_not_busy(&admin, "Gemini").await;
    std::fs::remove_file(state.path().join(format!("{}.json", session_of(&h, "wid-Gemini")))).unwrap();
    let pid = wait_pid(&admin, "Gemini", |p| p > 0).await;
    admin.restart("Gemini").unwrap();
    wait_pid(&admin, "Gemini", |p| p > 0 && p != pid).await;
    assert_eq!(write(&admin, "Gemini", "寫交接").await, Err(NoHandoff { why: "它原本的對話接不回來了，寫不出交接".into(), try_new_chat: true }));
}

#[tokio::test]
async fn _1917_acp_新的對話開不起來_換回原本那一段() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("換不成", &state).await;
    mail(&mut h, 1, "換不成", "先聊一句").await;
    wait_not_busy(&admin, "換不成").await;
    let old = session_of(&h, "wid-換不成");
    fail_spawn_in("換不成", 1);
    let r = blocking(&admin, "換不成", |a, k| a.take_over(&k, "你是下一任")).await;
    assert!(r.unwrap_err().contains("暫時開不起新驅動"));
    assert_eq!(session_of(&h, "wid-換不成"), old);
    let next = mail(&mut h, 2, "換不成", "接著做").await;
    assert!(next.contains("第2輪") && !next.contains("接班"), "{next}");
}

#[tokio::test]
async fn _1917_acp_換班後還沒收過信就重開_asn_交接還在() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    mail(&mut h, 1, "Gemini", "先聊一句").await;
    wait_not_busy(&admin, "Gemini").await;
    blocking(&admin, "Gemini", |a, k| a.take_over(&k, "你是下一任，交接：做到第三步")).await.unwrap();
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |p| p > 0).await;
    assert!(mail(&mut h, 2, "Gemini", "一").await.contains("第1輪 含說明 接班"), "{:?}", h.bodies());
    wait_not_busy(&admin, "Gemini").await;
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |p| p > 0).await;
    assert!(mail(&mut h, 3, "Gemini", "二").await.contains("第2輪]"), "說過就不再說：{:?}", h.bodies());
}

#[tokio::test]
async fn _1917_agy_寫交接再換班_新對話從第一輪開始() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &state.path().display().to_string())], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    mail(&mut h, 1, "Gemini", "一").await;
    wait_not_busy(&admin, "Gemini").await;
    let text = write(&admin, "Gemini", "寫交接").await.unwrap();
    assert!(text.contains("寫交接") && text.contains("第2輪"), "{text}");
    blocking(&admin, "Gemini", |a, k| a.take_over(&k, "你是下一任")).await.unwrap();
    assert!(mail(&mut h, 2, "Gemini", "二").await.contains("第1輪 full 含說明"), "{:?}", h.bodies());
}

#[tokio::test]
async fn _1917_寫交接時斷線_說服務連不上_不叫人開新對話_原本的對話留著() {
    let offline = Err(NoHandoff { why: "它那邊的服務暫時連不上".into(), try_new_chat: false });
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("斷線甲", &state).await;
    mail(&mut h, 1, "斷線甲", "先聊一句").await;
    wait_not_busy(&admin, "斷線甲").await;
    assert_eq!(write(&admin, "斷線甲", "@@NET").await, offline);
    assert!(mail(&mut h, 2, "斷線甲", "接著做").await.contains("第2輪"), "{:?}", h.bodies());

    let state = tempfile::tempdir().unwrap();
    net_wait_for("斷線乙", 50);
    let mut h = eh(Some(json!([worker("斷線乙", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &state.path().display().to_string())], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    mail(&mut h, 1, "斷線乙", "一").await;
    wait_not_busy(&admin, "斷線乙").await;
    assert_eq!(write(&admin, "斷線乙", "@@NET").await, offline);
}

#[tokio::test]
async fn _5162_走帳本_寫交接時扣住的信還沒做完_這時重開_信再來一次() {
    const SEAT: &str = "n:T/Gemini";
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    {
        let mut s = h.fr.st.lock().unwrap();
        s.dm = super::super::ledger_it::DmFake::switched_on();
        s.dm.rooms.insert("dm-00000000000000000001".into(), Default::default());
        let room = s.dm.rooms.get_mut("dm-00000000000000000001").unwrap();
        room.seats.insert(SEAT.into(), Default::default());
        room.seats.get_mut(SEAT).unwrap().label = "Gemini".into();
        room.last = 1;
        let mut one = super::super::mail(2, json!({ "to_agent": "Gemini", "body": "等的時候來的", "created_at": "2023-11-14T22:00:02.000000+00:00", "voice": false }));
        (one["seq"], one["seat"]) = (json!(1), json!(SEAT));
        room.letters.push(one);
    }
    let done = |h: &EH| h.fr.st.lock().unwrap().dm.rooms["dm-00000000000000000001"].seats[SEAT].done.clone();
    blocking(&admin, "Gemini", |a, k| a.hold_mail(&k, true)).await;
    h.core.pull("test", now()).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(h.fr.st.lock().unwrap().dm.rooms["dm-00000000000000000001"].seats[SEAT].delivered, 1, "已經交到橋手上");
    h.core.pull("poll", now()).await;
    assert!(done(&h).is_empty() && answer(&h, 2).is_none(), "還扣著，不能說做完：{:?}", done(&h));
    h.restart().await;
    h.core.pull("startup", now()).await;
    h.wait("扣住的那封又交了一次", |h| answer(h, 2).is_some()).await;
    h.core.pull("poll", now()).await;
    assert_eq!(done(&h), vec![1]);
    assert_eq!(h.fr.sent().iter().filter(|s| s["reply_to"] == uid(2).as_str()).count(), 1, "只回一次");
}

#[tokio::test]
async fn _1917_acp_交出來是空的_不換班_原本的對話留著() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin) = acp_rig("Gemini", &state).await;
    mail(&mut h, 1, "Gemini", "先聊一句").await;
    wait_not_busy(&admin, "Gemini").await;
    let r = write(&admin, "Gemini", "@@MUTE").await.unwrap_err();
    assert_eq!(r, NoHandoff { why: crate::i18n::text("zh-Hant", "handoff.wrote_nothing", &[]), try_new_chat: true });
    assert!(mail(&mut h, 2, "Gemini", "接著做").await.contains("第2輪]"));
}
