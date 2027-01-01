//! 回信寄不出去不能默默丟掉（#1135 A、B1）：引擎視窗的一對一回信被後台明確拒絕、群組回信貼不進去。假後端、假 worker。
//! 引擎視窗用 pi 視窗（只是登記檔，完全不啟動 pi），原信與群組訊息都由橋收進它的收件匣。
use super::rooms_launch::{rmsg, room};
use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, EngineSet, PidBook};

const SECRET: &str = "好的，已處理-機密內文";

fn now() -> u64 {
    crate::heartbeat::now_ms()
}

struct PR {
    core: Core,
    fr: FakeRelay,
    set: Arc<EngineSet>,
    rx: tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    _work: tempfile::TempDir,
    _home: tempfile::TempDir,
    _sessions: tempfile::TempDir,
}

impl Drop for PR {
    fn drop(&mut self) {
        self.set.stop();
    }
}

async fn rig() -> PR {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
        work_dir: work.path().to_path_buf(),
        home: home.path().to_path_buf(),
        agents_file: work.path().join("agents.json"),
        env: Arc::new(vec![]),
        events: tx,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work.path()),
        data_dir: None,
        handoff_dir: None,
    };
    let set = engines::build(&ctx, Some("pi")).expect("有載入 pi 引擎");
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), now());
    core.set_engines(set.clone());
    let wd = home.path().join(".asn").join("pi-windows");
    std::fs::create_dir_all(&wd).unwrap();
    let rec = json!({ "v": 1, "engine": "pi", "sessionId": "019aaaaa-bbbb", "name": "pi-demo", "pid": std::process::id(), "cwd": "D:/g/demo", "state": "idle", "at": now() });
    std::fs::write(wd.join("019aaaaa-bbbb.json"), rec.to_string()).unwrap();
    set.refresh_all().await;
    core.refresh_roster(now()).await;
    PR { core, fr, set, rx, _work: work, _home: home, _sessions: sessions }
}

impl PR {
    async fn drain(&mut self) {
        while let Ok(ev) = self.rx.try_recv() {
            self.core.on_engine_event(ev, now()).await;
        }
    }
    fn notices(&self) -> Vec<Value> {
        self.fr.st.lock().unwrap().bridge_notices.clone()
    }
    /// 後台對寄信一律回 409 not_receivable、通知收得下
    fn reject_sends(&self) {
        let mut s = self.fr.st.lock().unwrap();
        s.bridge_notice_on = true;
        s.send_fail_n = 50;
        s.send_fail_code = 409;
        s.send_fail_err = "not_receivable".into();
    }
    /// 一封要回信的信寄給 pi-demo，橋收進收件匣並 ack
    async fn mail_in(&mut self) {
        self.fr.put(mail(1, json!({"to_agent": "pi-demo"})));
        self.core.pull("test", now()).await;
        self.drain().await;
        assert_eq!(self.fr.acked(), vec![uid(1)], "寫進收件匣（已轉交）就 ack");
    }
}

#[tokio::test]
async fn 引擎視窗的回信被後台拒絕_通知原寄件人一次_不含回信內文_原信照樣_ack() {
    let mut r = rig().await;
    r.reject_sends();
    r.mail_in().await;
    r.core.on_reply("pi-demo", SECRET, Some(uid(1))).await;
    let n = r.notices();
    assert_eq!(n.len(), 1, "原寄件人收到一則通知：{n:?}");
    assert_eq!(n[0]["reply_to"], uid(1), "掛在原信底下，收件人由後台從原信推出");
    let body = n[0]["body"].as_str().unwrap();
    assert!(body.contains("pi-demo") && body.contains("沒能送出") && body.contains("收件人現在不能收信") && body.contains(&uid(1)), "{body}");
    assert!(!body.contains("機密內文"), "不含回信內文：{body}");
    assert!(r.fr.sent().is_empty(), "回信沒有寄出去");
    assert!(r.core.outbox_ids().is_empty(), "通知送達就從寄件匣移除");
    // 同一封原信再被拒一次：不再通知
    r.core.on_reply("pi-demo", SECRET, Some(uid(1))).await;
    assert_eq!(r.notices().len(), 1, "同一封原信只通知一次");
    assert_eq!(r.fr.acked(), vec![uid(1)], "原信照舊確認收下，沒有重送");
}

#[tokio::test]
async fn 引擎視窗回信被拒_通知寄不出去_留著待通知項_下一輪送達才移除() {
    let mut r = rig().await;
    r.reject_sends();
    r.fr.st.lock().unwrap().notice_fail_n = 1;
    r.mail_in().await;
    let t = now();
    r.core.on_reply("pi-demo", SECRET, Some(uid(1))).await;
    assert!(r.notices().is_empty());
    assert_eq!(r.core.outbox_pending_notices(), 1, "通知沒送達：留在寄件匣（存檔，重開也在）");
    r.core.tick(t + 3_600_000).await;
    assert_eq!(r.notices().len(), 1);
    assert!(r.core.outbox_ids().is_empty());
}

/// 一般視窗在群組回信，後台回 status：回傳橋對那個視窗說的話
async fn room_reply_said(status: u16) -> Vec<String> {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.st.lock().unwrap().room_post_status = status;
    h.fr.st.lock().unwrap().rooms = vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))];
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-視窗甲", SECRET)), T0 + 2).await;
    assert_eq!(h.fr.st.lock().unwrap().room_posts.len(), 1, "只貼一次，不自動重貼");
    h.said()[before..].to_vec()
}

#[tokio::test]
async fn 群組回信貼不進去_後台_500_告訴那個視窗_不自動重貼() {
    let said = room_reply_said(500).await;
    let t: Vec<&String> = said.iter().filter(|s| s.contains("你在群組「專案群」的回信沒有送出去")).collect();
    assert_eq!(t.len(), 1, "{said:?}");
    assert!(t[0].contains("連線或後台暫時有問題") && t[0].contains("要重寄請再傳一次") && !t[0].contains("機密內文"), "{}", t[0]);
}

#[tokio::test]
async fn 群組通知裡的群組名稱走共用的名稱清理() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.st.lock().unwrap().room_post_status = 500;
    let mut r = room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]));
    r["name"] = json!("一\n二]三");
    h.fr.st.lock().unwrap().rooms = vec![r];
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-視窗甲", SECRET)), T0 + 2).await;
    let said = h.said()[before..].to_vec();
    assert!(said.iter().any(|s| s.contains("你在群組「一 二三」的回信沒有送出去")), "{said:?}");
}

#[tokio::test]
async fn 群組摘要裡的群組名稱走共用的名稱清理() {
    const AT: u64 = T0 + 216 * 86_400_000;
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.on_worker_line(super::quota_it::quota_line(AT / 1000 + 3 * 3600), AT).await;
    let mut r = room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]));
    r["name"] = json!("一\n二]三");
    h.fr.st.lock().unwrap().rooms = vec![r];
    h.core.pull_rooms(AT + 1000).await;
    let late = AT + 25 * 3_600_000;
    h.core.tick(late).await;
    h.core.tick(late + 1000).await;
    let said = h.said();
    assert!(said.iter().any(|s| s.contains("期間群組 一 二三 有 1 則沒有轉交")), "{said:?}");
}

#[tokio::test]
async fn 群組回信貼不進去_429_也算失敗_告訴那個視窗() {
    let said = room_reply_said(429).await;
    let t: Vec<&String> = said.iter().filter(|s| s.contains("你在群組「專案群」的回信沒有送出去")).collect();
    assert_eq!(t.len(), 1, "{said:?}");
    assert!(t[0].contains("發言太頻繁"), "{}", t[0]);
}

async fn room_reply_failed_told_once(old_backend: bool) {
    let mut r = rig().await;
    r.core.relay = Arc::new(Relay::new(r.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()).with_connect_retry(&[1, 1, 1]));
    {
        let mut s = r.fr.st.lock().unwrap();
        s.room_post_status = 500;
        s.bridge_notice_on = !old_backend;
        s.notice_fail_n = if old_backend { 0 } else { 2 };
        s.rooms = vec![room(vec![rmsg(2, json!({"forMe": {"pi-demo": true}}))], json!([{"member": "T~pi-demo", "read_seq": 1}]))];
    }
    r.core.pull("test", now()).await;
    r.drain().await;
    assert_eq!(r.core.pending.len(), 1, "群組訊息已交給 pi-demo");
    r.core.on_reply("pi-demo", SECRET, None).await;
    let told = |r: &PR| {
        let st = r.fr.st.lock().unwrap();
        if old_backend { assert!(st.bridge_notices.is_empty()); st.sent.clone() } else { assert!(st.sent.is_empty(), "不用舊的寄法：{:?}", st.sent); st.bridge_notices.clone() }
    };
    let s = told(&r);
    assert_eq!(s.len(), 1, "觸發的人收到一則通知：{s:?}");
    assert_eq!((s[0]["to_node"].as_str(), s[0]["to_agent"].as_str()), (Some("W"), Some("W-政策")));
    let body = s[0]["body"].as_str().unwrap();
    assert!(body.contains("pi-demo") && body.contains("群組「專案群」") && body.contains("沒能貼進去"), "{body}");
    assert!(!body.contains("機密內文"), "不含回信內文：{body}");
    assert!(body.contains("這封不用回覆"), "{body}");
    assert!(s[0]["reply_to"].as_str().unwrap_or_default().is_empty(), "群組訊息不是信，沒有原信編號");
    assert_eq!(s[0]["expects_reply"].as_bool(), old_backend.then_some(false), "標成不用回信（同 --no-reply），收到的 AI 視窗不會再回一輪");
    r.core.on_reply("pi-demo", SECRET, None).await;
    assert_eq!(told(&r).len(), 1, "每則群組訊息只通知一次");
}

#[tokio::test]
async fn 引擎視窗的群組回信貼不進去_通知觸發的人一次_不含回信內文() {
    room_reply_failed_told_once(false).await;
    room_reply_failed_told_once(true).await;
}

#[tokio::test]
async fn 引擎視窗答了不要回覆的信_不寄給還在等回覆的別人() {
    let mut r = rig().await;
    r.mail_in().await;
    r.fr.put(mail(5, json!({"to_agent": "pi-demo", "expects_reply": false})));
    r.core.pull("test", now()).await;
    r.drain().await;
    r.core.on_reply("pi-demo", "收到", Some(uid(5))).await;
    assert!(r.fr.sent().is_empty());
    r.core.on_reply("pi-demo", "答案", Some(uid(1))).await;
    assert_eq!(r.fr.sent().len(), 1);
}

fn long() -> String {
    (0..4000).map(|i| format!("第 {i} 行的內容\n")).collect()
}

fn told<'a>(said: &'a [String], what: &str) -> &'a str {
    let t: Vec<&String> = said.iter().filter(|s| s.contains(what)).collect();
    assert_eq!(t.len(), 1, "{said:?}");
    t[0]
}

fn only_the_rest(t: &str) {
    assert!(t.contains("前 1 則已經寄到，不要重傳") && !t.contains("要重寄請再傳一次"), "{t}");
    let from = t.split("開頭：第 ").nth(1).and_then(|s| s.split(' ').next()).and_then(|n| n.parse::<u32>().ok()).unwrap();
    assert!((500..3000).contains(&from), "寫沒寄到那一則的開頭，不是整封的開頭：{t}");
}

#[tokio::test]
async fn 長回信寄到一半被拒_只說沒寄到的那段_不叫人整封重傳() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec!["第 2500 行".into()];
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-乙", &long())), T0 + 3_000).await;
    assert_eq!(h.fr.sent().len(), 1, "第二則被拒就停，不寄第三則");
    only_the_rest(told(&h.said()[before..], "你剛才的回信沒有寄出去"));
}

#[tokio::test]
async fn 群組長回信貼到一半被拒_只說沒送出去的那段() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec!["第 2500 行".into()];
    h.fr.st.lock().unwrap().rooms = vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))];
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-視窗甲", &long())), T0 + 2).await;
    assert_eq!(h.fr.st.lock().unwrap().room_posts.len(), 1, "第二則被拒就停，不貼第三則");
    only_the_rest(told(&h.said()[before..], "你在群組「專案群」的回信沒有送出去"));
}

#[tokio::test]
async fn 主動寄的長信_分幾則寄_只有最後一則等回覆() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_worker_line(res(&reply_block("T-乙", &format!("[RELAY 寄信] to=W reply=yes\n{}", long()))), T0).await;
    let s = h.fr.sent();
    assert_eq!(s.iter().map(|m| m["expects_reply"].as_bool().unwrap()).collect::<Vec<_>>(), [false, false, true]);
    assert!(s.iter().all(|m| m["body"].as_str().unwrap().encode_utf16().count() < 20_000));
    assert!(s[2]["body"].as_str().unwrap().contains("第 3999 行"));
}

#[tokio::test]
async fn 主動寄的信寄不出去_告訴那個視窗_不默默丟掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec!["順便通知你".into()];
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-乙", "[RELAY 寄信] to=W/W-政策 reply=no\n順便通知你")), T0).await;
    assert!(h.fr.sent().is_empty());
    let said = h.said()[before..].to_vec();
    let t = told(&said, "你寄給 W/W-政策 的信沒有寄出去（後台拒絕）");
    assert!(t.contains("要重寄請再傳一次") && t.contains("內文開頭：順便通知你"), "{t}");
    h.fr.st.lock().unwrap().send_fail_reply_to = vec!["第 2500 行".into()];
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-乙", &format!("[RELAY 寄信] to=W reply=yes\n{}", long()))), T0 + 1).await;
    assert_eq!(h.fr.sent().len(), 1);
    only_the_rest(told(&h.said()[before..], "你寄給 W 的信沒有寄出去"));
}

#[tokio::test]
async fn 只有抬頭沒有內文_不寄也不把抬頭寄出去_告訴那個視窗() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let id = mail(1, json!({}))["id"].as_str().unwrap().to_string();
    h.forward(mail(1, json!({})), T0).await;
    for (n, head) in ["to=W/W-政策 reply=no".to_string(), format!("to=W/W-政策 re={id} reply=no")].iter().enumerate() {
        let before = h.said().len();
        h.core.on_worker_line(res(&reply_block("T-乙", &format!("[RELAY 寄信] {head}\n"))), T0 + 3_000 + n as u64).await;
        assert!(h.fr.sent().is_empty(), "{head}");
        assert!(told(&h.said()[before..], "你寄給 W/W-政策 的信沒有寄出去").contains("沒有內文"), "{head}");
    }
    h.core.on_worker_line(res(&reply_block("T-乙", &format!("[RELAY 寄信] to=W/W-政策 re={id} reply=no\n好"))), T0 + 3_009).await;
    assert_eq!(h.fr.sent().len(), 1, "補上內文就照常寄");
}

#[tokio::test]
async fn 收發室的_claude_起不來時_pi_夥伴的信送不進去_不怪那台的_claude() {
    let mut r = rig().await;
    for i in 0..3 {
        r.core.on_worker_line(WorkerLine::CannotStart(crate::bridge::worker::CannotStart::Missing), now() + i).await;
    }
    std::fs::write(r._home.path().join(".asn").join("pi-inbox"), "").unwrap();
    r.fr.put(mail(1, json!({"to_agent": "pi-demo"})));
    use super::rooms_launch::{rmsg, room};
    r.fr.st.lock().unwrap().rooms = vec![room(vec![rmsg(2, json!({"forMe": {"pi-demo": true}}))], json!([{"member": "T~pi-demo", "read_seq": 1}]))];
    r.core.pull("test", now()).await;
    r.drain().await;
    assert!(r.core.log.has("cannot hand id="), "這封要真的送不進去");
    assert!(r.core.log.has("cannot hand room="), "群組那則也要真的送不進去");
    assert!(r.fr.sent().is_empty(), "{:?}", r.fr.sent());
    assert!(r.fr.st.lock().unwrap().room_posts.is_empty());
}
