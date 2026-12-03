//! #2479：收件人寫夥伴代號時，認出的那一位一路留到送出；同名時不會對到名單上排第一的那位。
use super::*;

/// 名單上符合條件的那一位的代號
fn id_where(h: &H, pick: impl Fn(&crate::bridge::roster::Window) -> bool) -> String {
    h.core.roster.iter().find(|w| pick(w)).and_then(|w| w.partner_id.as_ref().map(|id| id.to_string())).expect("名單上有這一位、而且有代號")
}

/// rig 的 T-乙（Claude，5000）旁邊再放一位同名的 gemini 視窗。沒有載入 gemini 引擎，交給它的信會在交付時失敗：
/// 信交給了誰，看 worker 有沒有收到、log 有沒有「沒有載入」就知道。回（Claude 的代號, gemini 的代號）
async fn mixed_rig() -> (H, String, String) {
    let mut h = rig(10_000).await;
    let mut g = h.core.roster.iter().find(|w| w.pid == 5000).cloned().expect("前提：名單上有 5000 那個 T-乙");
    g.engine = "gemini".into();
    (g.session_id, g.pid, g.worker_id) = (None, 0, Some("t-gemini".into())); // 另一位夥伴：鍵不能和抄來的那一列相同
    h.core.test_add_window(g);
    let (claude, gemini) = (id_where(&h, |w| w.pid == 5000), id_where(&h, |w| w.engine == "gemini"));
    assert_ne!(claude, gemini, "前提：同名的兩位是兩個代號");
    (h, claude, gemini)
}

/// rig 的 T-乙（5000）之外，再開一個同名的 Claude 視窗 5010（另一段對話）。回（5000 的代號, 5010 的代號）
async fn twin_rig() -> (H, String, String) {
    let mut h = rig(10_000).await;
    std::fs::write(h.sessions.path().join("5010.json"), json!({"pid": 5010, "sessionId": "sid-b2", "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 300}).to_string()).unwrap();
    h.core.refresh_roster(T0).await;
    let (a, b) = (id_where(&h, |w| w.pid == 5000), id_where(&h, |w| w.pid == 5010));
    assert_ne!(a, b, "前提：同名的兩位是兩個代號");
    (h, a, b)
}

#[tokio::test]
async fn 寄給同名的另一位引擎的代號_交給那一位_不會轉進名單排前面的_claude() {
    let (mut h, _claude, gemini) = mixed_rig().await;
    h.fr.put(mail(1, json!({"to_agent": gemini})));
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty(), "信是寄給 gemini 那一位的，不能轉進同名的 Claude 視窗：{:?}", h.said());
    assert!(h.core.log.has("沒有載入「gemini」引擎"), "要交給 gemini 那一位（這裡沒載入引擎，所以交付失敗）");
}

#[tokio::test]
async fn 寄給同名的_claude_的代號_名單上排前面的是別的引擎_也交給那位_claude() {
    let (mut h, claude, _gemini) = mixed_rig().await;
    h.core.roster.rotate_right(1); // 名單順序：gemini、T-乙（Claude）、T-丙
    assert_eq!(h.core.roster[0].engine, "gemini", "前提：同名的 gemini 排在最前面");
    h.fr.put(mail(2, json!({"to_agent": claude})));
    h.core.pull("test", T0).await;
    assert!(h.said().iter().any(|t| t.contains("內文-2")), "信要交給寫了代號的那位 Claude：{:?}", h.said());
    assert!(!h.core.log.has("沒有載入「gemini」引擎"), "不能交給名單排第一的 gemini");
}

#[tokio::test]
async fn 寄給同名那一位的代號_那一位不在名單上了_信不改送同名的另一位() {
    let (mut h, _claude, gemini) = mixed_rig().await;
    h.core.roster.retain(|w| w.engine != "gemini"); // gemini 那一位關掉了
    h.fr.put(mail(3, json!({"to_agent": gemini})));
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty(), "不能改送同名的 Claude：{:?}", h.said());
    assert!(h.fr.acked().contains(&uid(3)), "照「找不到」處理：退回並 ack");
    assert!(notice_bodies(&h).iter().any(|b| b.contains("找不到")), "{:?}", notice_bodies(&h));
}

#[tokio::test]
async fn 同名兩個_寄其中一位的代號_照樣扣住_那一位關掉後信不改送剩下的那位() {
    let (mut h, _a, b) = twin_rig().await;
    h.fr.put(mail(4, json!({"to_agent": b})));
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty(), "同名的 Claude 視窗有兩個：轉交只認視窗名，扣住不送：{:?}", h.said());
    assert!(h.core.log.has("live windows share this name"));
    assert!(h.fr.acked().is_empty(), "信留在信箱");
    // 寫了代號的那一位關掉：名單上只剩另一位，信不能改送給它
    std::fs::remove_file(h.sessions.path().join("5010.json")).unwrap();
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.pull("test", T0 + 60_000).await;
    assert!(h.said().is_empty(), "不能改送剩下的那位：{:?}", h.said());
    assert!(h.fr.acked().contains(&uid(4)), "照「找不到」處理：退回並 ack");
    assert!(!h.core.log.has("only one window now"));
}

#[tokio::test]
async fn 同名兩個_寄其中一位的代號_另一位關掉後_剩下的就是那一位_自動重送() {
    let (mut h, _a, b) = twin_rig().await;
    h.fr.put(mail(5, json!({"to_agent": b})));
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty(), "{:?}", h.said());
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.pull("test", T0 + 60_000).await;
    assert!(h.said().iter().any(|t| t.contains("內文-5")), "自動重送給剩下的那位（就是寫了代號的那位）：{:?}", h.said());
    assert!(h.core.log.has("only one window now"));
}
