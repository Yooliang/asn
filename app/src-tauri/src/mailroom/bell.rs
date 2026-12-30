use futures_util::{FutureExt, SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

#[derive(Debug, Clone, PartialEq)]
pub enum Ring {
    Joined,
    Bell(BellKind),
    Down,
}

/// 門鈴的種類：由 broadcast payload 的 kind 判斷。看不懂的一律當 Legacy（照舊叫醒全部，保守）
#[derive(Debug, Clone, PartialEq)]
pub enum BellKind {
    /// 寄信、看畫面要求等舊門鈴（payload 是 {} 或沒有 kind）
    Legacy,
    /// 回報匯流排更新了（只告知哪台哪種，不帶內容）；kind、node 都要有且格式合格
    Report { kind: String, node: String },
    /// 只指名種類、不帶 node 的門鈴（後台對「擁有該請求的那台」敲，例如 perm_req／term_req）；kind 格式要合格
    Scoped(String),
}

/// 門鈴響了要做的事（純資料，方便測；實際動作在 lib.rs）
#[derive(Debug, Clone, PartialEq)]
pub enum BellAction {
    /// emit 'relay-bell'（前端收信、重拉名單等），payload {kind}；沒帶種類的舊門鈴與入群成功＝None
    EmitBell(Option<String>),
    WakeSecret,
    /// 叫醒手機決定權限框的領取（perm_req_take）
    WakePerm,
    WakeTerm,
    WakeView,
    WakeFpShow,
    WakeScreenRead,
    WakeAcctSwitch,
    WakeAcctReport,
}

pub(crate) fn valid_kind(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=32).contains(&b.len()) && b[0].is_ascii_lowercase() && b[1..].iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_')
}

/// 依 broadcast 的 payload 判斷門鈴種類。payload 不是物件、kind 不是字串、格式不合都當 Legacy
pub fn bell_kind(payload: &Value) -> BellKind {
    let Some(kind) = payload.get("kind").and_then(Value::as_str) else { return BellKind::Legacy };
    if !valid_kind(kind) {
        return BellKind::Legacy; // 保守：看不懂就照舊叫醒全部
    }
    match payload.get("node") {
        None => BellKind::Scoped(kind.to_string()),
        Some(n) => match n.as_str() {
            Some(node) if crate::identity::valid_id(node) => BellKind::Report { kind: kind.to_string(), node: node.to_string() },
            _ => BellKind::Legacy, // node 有給但不合格：保守
        },
    }
}

fn command_action(kind: &str) -> Option<BellAction> {
    Some(match kind {
        "perm_req" => BellAction::WakePerm,
        "term_req" => BellAction::WakeTerm,
        "fp_show" => BellAction::WakeFpShow,
        "screen_read" => BellAction::WakeScreenRead,
        "secret_req" => BellAction::WakeSecret,
        "acct_switch" => BellAction::WakeAcctSwitch,
        "acct_ask" => BellAction::WakeAcctReport,
        "view_req" => BellAction::WakeView,
        _ => return None,
    })
}

pub fn ring_actions(ring: &Ring) -> Vec<BellAction> {
    let all = |kind: Option<&str>| vec![BellAction::EmitBell(kind.map(str::to_string)), BellAction::WakeSecret, BellAction::WakePerm, BellAction::WakeTerm, BellAction::WakeView, BellAction::WakeAcctSwitch];
    match ring {
        Ring::Joined | Ring::Bell(BellKind::Legacy) => all(None),
        Ring::Bell(BellKind::Scoped(k)) => match (command_action(k), k.as_str()) {
            (Some(wake), _) => vec![wake],
            (None, kind) if kind == "mail" || screen_only(kind) => vec![BellAction::EmitBell(Some(k.clone()))],
            (None, "partner_op" | "launch") => vec![],
            (None, other) => all(Some(other)),
        },
        Ring::Bell(BellKind::Report { .. }) => vec![],
        Ring::Down => vec![],
    }
}

fn screen_only(kind: &str) -> bool { matches!(kind, "roster" | "room" | "launchers" | "device_prefs" | "chat_pins" | "room_seen" | "remote_update") }

pub fn wakes_mail(ring: &Ring) -> bool {
    match ring {
        Ring::Bell(BellKind::Report { .. }) => false,
        Ring::Bell(BellKind::Scoped(k)) => command_action(k).is_none() && !screen_only(k),
        _ => true,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BridgePull {
    None,
    MailOnly,
    RoomOnly,
    Full,
}

pub fn bridge_pull(ring: &Ring) -> BridgePull {
    match ring {
        Ring::Bell(BellKind::Scoped(k)) if k == "mail" => BridgePull::MailOnly,
        Ring::Bell(BellKind::Scoped(k)) if k == "room" => BridgePull::RoomOnly,
        _ if wakes_mail(ring) => BridgePull::Full,
        _ => BridgePull::None,
    }
}

#[derive(Debug, PartialEq)]
pub enum Event<'a> {
    Joined,
    Down,
    Broadcast { event: &'a str, payload: &'a Value },
}

/// 一則要送出的 broadcast。done 回報結果：要回條時等伺服器回覆，不要回條時寫進連線就算成功
pub struct Outbound {
    pub event: String,
    pub payload: Value,
    pub done: oneshot::Sender<Result<(), String>>,
}

pub const NOT_CONNECTED: &str = "還沒連上";
pub const ACK_WAIT: Duration = Duration::from_secs(10);
pub const BEAT_EVERY: Duration = Duration::from_secs(25);
const JOIN_REF: &str = "1";

pub fn ws_origin(base: &str) -> Option<String> {
    let u = base.trim_end_matches('/');
    let (scheme, rest) = if let Some(r) = u.strip_prefix("https://") { ("wss", r) } else if let Some(r) = u.strip_prefix("http://") { ("ws", r) } else { return None };
    Some(format!("{scheme}://{}", rest.split('/').next()?))
}

pub fn ws_url(base: &str, anon: &str) -> Option<String> {
    ws_origin(base).map(|origin| format!("{origin}/realtime/v1/websocket?apikey={}&vsn=1.0.0", crate::relay::encode_component(anon)))
}

pub fn join_msg(topic: &str, r: u64) -> String {
    join_msg_with(topic, r, false)
}

pub fn join_msg_with(topic: &str, r: u64, ack: bool) -> String {
    join_frame(topic, r, json!({"broadcast": {"self": false, "ack": ack}, "presence": {"key": ""}, "postgres_changes": [], "private": false}), None)
}

pub(crate) fn join_frame(topic: &str, r: u64, config: Value, access_token: Option<&str>) -> String {
    let mut payload = json!({"config": config});
    if let Some(t) = access_token {
        payload["access_token"] = json!(t);
    }
    json!({"topic": format!("realtime:{topic}"), "event": "phx_join", "payload": payload, "ref": r.to_string(), "join_ref": JOIN_REF}).to_string()
}
pub fn heartbeat_msg(r: u64) -> String {
    json!({"topic": "phoenix", "event": "heartbeat", "payload": {}, "ref": r.to_string(), "join_ref": JOIN_REF}).to_string()
}
pub fn broadcast_msg(topic: &str, event: &str, payload: &Value, r: u64) -> String {
    json!({"topic": format!("realtime:{topic}"), "event": "broadcast",
        "payload": {"type": "broadcast", "event": event, "payload": payload},
        "ref": r.to_string(), "join_ref": JOIN_REF})
    .to_string()
}

/// 解析一則伺服器訊息：入群成功／門鈴響／該重連；其他略過
pub fn classify(text: &str, topic: &str) -> Option<Ring> {
    let m: Value = serde_json::from_str(text).ok()?;
    let ev = m.get("event")?.as_str()?;
    let full = format!("realtime:{topic}");
    match ev {
        "phx_reply" if m["topic"] == full.as_str() && m["payload"]["status"] == "ok" => Some(Ring::Joined),
        "broadcast" if m["payload"]["event"] == "bell" => Some(Ring::Bell(bell_kind(&m["payload"]["payload"]))),
        "phx_error" | "phx_close" => Some(Ring::Down),
        _ => None,
    }
}

/// 伺服器訊息分成：這個 topic 的回覆（ref, 成功與否）、broadcast、該重連、其他
#[derive(Debug, PartialEq)]
pub enum Incoming {
    Reply(u64, bool),
    Broadcast(String, Value),
    Down,
    Other,
}

pub fn parse_incoming(text: &str, topic: &str) -> Incoming {
    let Ok(m) = serde_json::from_str::<Value>(text) else { return Incoming::Other };
    let full = format!("realtime:{topic}");
    match m.get("event").and_then(Value::as_str) {
        Some("phx_reply") if m["topic"] == full.as_str() => match m["ref"].as_str().and_then(|r| r.parse().ok()) {
            Some(r) => Incoming::Reply(r, m["payload"]["status"] == "ok"),
            None => Incoming::Other,
        },
        Some("broadcast") if m["topic"].is_null() || m["topic"] == full.as_str() => match m["payload"]["event"].as_str() {
            Some(ev) => Incoming::Broadcast(ev.to_string(), m["payload"]["payload"].clone()),
            None => Incoming::Other,
        },
        Some("phx_error" | "phx_close") => Incoming::Down,
        _ => Incoming::Other,
    }
}

pub fn wake_view(ring: &Ring, wake: &tokio::sync::Notify) {
    wake_on(ring, wake, |a| matches!(a, BellAction::WakeView));
}

pub fn wake_perm(ring: &Ring, wake: &tokio::sync::Notify) {
    wake_on(ring, wake, |a| matches!(a, BellAction::WakePerm));
}

#[cfg(desktop)]
pub fn wake_screen_read(ring: &Ring) {
    if ring_actions(ring).contains(&BellAction::WakeScreenRead) {
        crate::launch::screen_reading::others::rang();
    }
}

pub fn wake_acct(ring: &Ring, wake: &tokio::sync::Notify) {
    wake_on(ring, wake, |a| matches!(a, BellAction::WakeAcctSwitch));
}

pub fn wake_acct_report(ring: &Ring, wake: &tokio::sync::Notify) {
    wake_only(ring, wake, BellAction::WakeAcctReport);
}

fn wake_only(ring: &Ring, wake: &tokio::sync::Notify, only: BellAction) {
    if ring_actions(ring) == [only] {
        wake.notify_one();
    }
}

fn wake_on(ring: &Ring, wake: &tokio::sync::Notify, want: fn(&BellAction) -> bool) {
    #[cfg(desktop)]
    if ring_actions(ring).iter().any(want) {
        wake.notify_one();
    }
    #[cfg(not(desktop))]
    let _ = (ring, wake, want);
}

pub async fn run(url: String, topic: String, on_ring: impl Fn(&Ring) + Send + 'static) {
    run_with_down(url, topic, move |ring| if *ring != Ring::Down { on_ring(ring) }).await
}

pub(crate) async fn run_with_down(url: String, topic: String, on_ring: impl Fn(&Ring) + Send + 'static) {
    run_channel(url, topic, false, None, std::future::pending(), move |e| match e {
        Event::Joined => on_ring(&Ring::Joined),
        Event::Down => on_ring(&Ring::Down),
        Event::Broadcast { event: "bell", payload } => on_ring(&Ring::Bell(bell_kind(payload))),
        Event::Broadcast { .. } => {}
    })
    .await
}

/// 送一則 broadcast，等結果（要回條的頻道等伺服器回覆）。頻道已經收掉或等太久都算失敗
pub async fn send_via(tx: &mpsc::Sender<Outbound>, event: &str, payload: Value) -> Result<(), String> {
    let (done, res) = oneshot::channel();
    tx.send(Outbound { event: event.to_string(), payload, done }).await.map_err(|_| NOT_CONNECTED.to_string())?;
    match tokio::time::timeout(ACK_WAIT, res).await {
        Ok(Ok(r)) => r,
        _ => Err(NOT_CONNECTED.to_string()),
    }
}

/// 等下一則要送的；沒有送出端（門鈴）就永遠等
async fn next_outbound(out: &mut Option<mpsc::Receiver<Outbound>>) -> Option<Outbound> {
    match out {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

fn fail_all(pending: &mut HashMap<u64, (Instant, oneshot::Sender<Result<(), String>>)>, why: &str) {
    for (_, (_, done)) in pending.drain() {
        let _ = done.send(Err(why.to_string()));
    }
}

pub async fn run_channel(url: String, topic: String, ack: bool, out: Option<mpsc::Receiver<Outbound>>, stop: impl Future<Output = ()>, on_event: impl FnMut(Event)) {
    run_channel_via(crate::relay::entry_global(), BEAT_EVERY, url, topic, ack, out, stop, on_event).await
}

pub async fn run_channel_via(entry: &'static crate::relay::Entry, beat: Duration, url: String, topic: String, ack: bool, mut out: Option<mpsc::Receiver<Outbound>>, stop: impl Future<Output = ()>, mut on_event: impl FnMut(Event)) {
    tokio::pin!(stop);
    let mut backoff = 1000u64;
    loop {
        let target = entry.swap_host(&url);
        let connect = tokio::select! {
            c = tokio_tungstenite::connect_async(target.as_str()) => c,
            _ = &mut stop => return,
        };
        if let Ok((mut ws, _)) = connect {
            let mut r = 1u64;
            let join_ref = r;
            let mut joined = false;
            let mut pending: HashMap<u64, (Instant, oneshot::Sender<Result<(), String>>)> = HashMap::new();
            let _ = ws.send(Message::text(join_msg_with(&topic, r, ack))).await;
            let mut hb = tokio::time::interval(beat);
            hb.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            hb.tick().await;
            let mut heard = false;
            loop {
                tokio::select! {
                    _ = &mut stop => { fail_all(&mut pending, NOT_CONNECTED); let _ = ws.close(None).await; return }
                    due = hb.tick() => {
                        if !std::mem::replace(&mut heard, false) && due.elapsed() < beat / 2 { break }
                        pending.retain(|_, (at, _)| at.elapsed() < ACK_WAIT);
                        r += 1;
                        if ws.send(Message::text(heartbeat_msg(r))).await.is_err() { break }
                    }
                    o = next_outbound(&mut out) => {
                        let Some(o) = o else { fail_all(&mut pending, NOT_CONNECTED); let _ = ws.close(None).await; return };
                        if !joined {
                            let _ = o.done.send(Err(NOT_CONNECTED.to_string()));
                            continue;
                        }
                        r += 1;
                        if ws.send(Message::text(broadcast_msg(&topic, &o.event, &o.payload, r))).await.is_err() {
                            let _ = o.done.send(Err(NOT_CONNECTED.to_string()));
                            break;
                        }
                        if ack { pending.insert(r, (Instant::now(), o.done)); } else { let _ = o.done.send(Ok(())); }
                    }
                    msg = ws.next().inspect(|_| heard = true) => match msg {
                        Some(Ok(Message::Text(t))) => match parse_incoming(t.as_str(), &topic) {
                            Incoming::Down => break,
                            Incoming::Reply(rr, ok) if rr == join_ref => {
                                if ok { joined = true; backoff = 1000; on_event(Event::Joined) }
                            }
                            Incoming::Reply(rr, ok) => {
                                if let Some((_, done)) = pending.remove(&rr) {
                                    let _ = done.send(if ok { Ok(()) } else { Err("伺服器沒有收下".to_string()) });
                                }
                            }
                            Incoming::Broadcast(ev, payload) => on_event(Event::Broadcast { event: &ev, payload: &payload }),
                            Incoming::Other => {}
                        },
                        Some(Ok(_)) => {}
                        _ => break,
                    }
                }
            }
            fail_all(&mut pending, NOT_CONNECTED);
            if joined {
                on_event(Event::Down);
            }
        } else {
            entry.ws_failed(&url);
        }
        let sleep = tokio::time::sleep(Duration::from_millis(backoff));
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => break,
                _ = &mut stop => return,
                o = next_outbound(&mut out) => match o {
                    Some(o) => { let _ = o.done.send(Err(NOT_CONNECTED.to_string())); }
                    None => return,
                },
            }
        }
        backoff = (backoff * 2).min(30_000);
    }
}

pub const TOPIC_RETRY_BASE_MS: u64 = 5_000;
pub const TOPIC_RETRY_MAX_MS: u64 = 60_000;

pub fn bell_retry_delay(failures: u32) -> Duration {
    let ms = TOPIC_RETRY_BASE_MS.saturating_mul(1u64 << failures.saturating_sub(1).min(20));
    Duration::from_millis(ms.min(TOPIC_RETRY_MAX_MS))
}

#[derive(Default)]
pub struct BellRetry {
    failures: u32,
}

impl BellRetry {
    pub fn fail(&mut self) -> Duration {
        self.failures = self.failures.saturating_add(1);
        bell_retry_delay(self.failures)
    }
}

pub async fn await_topic<F, Fut>(whoami: F, on_error: impl FnMut(&str)) -> String
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    await_topic_with(whoami, on_error, tokio::time::sleep).await
}

pub async fn await_topic_with<F, Fut, S, SFut>(mut whoami: F, mut on_error: impl FnMut(&str), mut sleep: S) -> String
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
    S: FnMut(Duration) -> SFut,
    SFut: Future<Output = ()>,
{
    let mut retry = BellRetry::default();
    loop {
        match whoami().await {
            Ok(v) => {
                if let Some(t) = v.get("bell_topic").and_then(Value::as_str) {
                    return t.to_string();
                }
            }
            Err(e) => on_error(&e),
        }
        sleep(retry.fail()).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn 門鈴主題重試間隔遞增並封頂() {
        let secs: Vec<u64> = (1..=9).map(|n| bell_retry_delay(n).as_secs()).collect();
        assert_eq!(secs, vec![5, 10, 20, 40, 60, 60, 60, 60, 60]);
        assert_eq!(bell_retry_delay(u32::MAX).as_secs(), 60);
        assert_eq!(bell_retry_delay(0).as_secs(), 5);
    }

    #[test]
    fn 門鈴主題重試逐次加倍到封頂() {
        let mut r = BellRetry::default();
        assert_eq!(r.fail().as_secs(), 5);
        assert_eq!(r.fail().as_secs(), 10);
        assert_eq!(r.fail().as_secs(), 20);
        for _ in 0..30 {
            r.fail();
        }
        assert_eq!(r.fail().as_secs(), 60);
    }

    async fn 取主題記下等待(replies: Vec<Result<Value, String>>) -> (String, Vec<u64>, u32) {
        let mut queue = replies.into_iter();
        let mut waits: Vec<u64> = Vec::new();
        let mut errs = 0u32;
        let t = await_topic_with(
            || {
                let r = queue.next().expect("回應用完了");
                async move { r }
            },
            |_| errs += 1,
            |d| {
                waits.push(d.as_secs());
                async {}
            },
        )
        .await;
        (t, waits, errs)
    }

    #[tokio::test]
    async fn 門鈴主題連續失敗後取得() {
        let (t, waits, errs) = 取主題記下等待(vec![Err("斷線".to_string()), Ok(json!({"bell_topic": "bell-x"}))]).await;
        assert_eq!(t, "bell-x");
        assert_eq!(waits, vec![5]);
        assert_eq!(errs, 1);
    }

    #[tokio::test]
    async fn 門鈴主題先回沒有主題再回有也走同一個退避() {
        let (t, waits, errs) = 取主題記下等待(vec![
            Ok(json!({})),
            Err("斷線".to_string()),
            Ok(json!({"bell_topic": null})),
            Ok(json!({"bell_topic": "bell-y"})),
        ])
        .await;
        assert_eq!(t, "bell-y");
        assert_eq!(waits, vec![5, 10, 20]);
        assert_eq!(errs, 1);
    }

    #[tokio::test]
    async fn 門鈴主題每次呼叫重新計間隔() {
        let (_, first, _) = 取主題記下等待(vec![Err("a".to_string()), Err("b".to_string()), Ok(json!({"bell_topic": "x"}))]).await;
        let (_, second, _) = 取主題記下等待(vec![Err("c".to_string()), Ok(json!({"bell_topic": "y"}))]).await;
        assert_eq!(first, vec![5, 10]);
        assert_eq!(second, vec![5]);
    }

    #[test]
    fn 網址_https_換_wss_並帶編碼後的_anon() {
        assert_eq!(ws_url("https://x.supabase.co/functions/v1/relay", "a b").unwrap(), "wss://x.supabase.co/realtime/v1/websocket?apikey=a%20b&vsn=1.0.0");
        assert!(ws_url("http://127.0.0.1:9/relay", "k").unwrap().starts_with("ws://127.0.0.1:9/"));
        assert!(ws_url("ftp://x", "k").is_none());
    }

    #[test]
    fn 入群與心跳訊息格式() {
        let j: Value = serde_json::from_str(&join_msg("relay-bell-abc", 1)).unwrap();
        assert_eq!(j["topic"], "realtime:relay-bell-abc");
        assert_eq!(j["event"], "phx_join");
        assert_eq!(j["payload"]["config"]["broadcast"]["self"], false);
        assert_eq!(j["join_ref"], "1");
        let h: Value = serde_json::from_str(&heartbeat_msg(7)).unwrap();
        assert_eq!((h["topic"].as_str(), h["event"].as_str(), h["ref"].as_str()), (Some("phoenix"), Some("heartbeat"), Some("7")));
    }

    #[test]
    fn 門鈴的入群訊息和抽出來之前一字不差() {
        let before = r#"{"topic":"realtime:relay-bell-abc","event":"phx_join","payload":{"config":{"broadcast":{"self":false,"ack":false},"presence":{"key":""},"postgres_changes":[],"private":false}},"ref":"1","join_ref":"1"}"#;
        assert_eq!(join_msg("relay-bell-abc", 1), before);
        let a: Value = serde_json::from_str(&join_msg_with("t", 1, true)).unwrap();
        assert_eq!(a["payload"]["config"]["broadcast"]["ack"], true);
    }

    #[test]
    fn 訊息分類() {
        let t = "relay-bell-abc";
        assert_eq!(classify(r#"{"event":"phx_reply","topic":"realtime:relay-bell-abc","payload":{"status":"ok"}}"#, t), Some(Ring::Joined));
        assert_eq!(classify(r#"{"event":"phx_reply","topic":"realtime:other","payload":{"status":"ok"}}"#, t), None);
        assert_eq!(classify(r#"{"event":"phx_reply","topic":"realtime:relay-bell-abc","payload":{"status":"error"}}"#, t), None);
        assert_eq!(classify(r#"{"event":"broadcast","payload":{"event":"bell"}}"#, t), Some(Ring::Bell(BellKind::Legacy)));
        assert_eq!(classify(r#"{"event":"broadcast","payload":{"event":"other"}}"#, t), None);
        assert_eq!(classify(r#"{"event":"phx_error"}"#, t), Some(Ring::Down));
        assert_eq!(classify("not json", t), None);
    }

    #[test]
    fn 門鈴種類_看不懂的一律當舊門鈴() {
        let rep = |k: &str, n: &str| BellKind::Report { kind: k.into(), node: n.into() };
        assert_eq!(bell_kind(&json!({})), BellKind::Legacy);
        assert_eq!(bell_kind(&Value::Null), BellKind::Legacy, "沒有 payload");
        assert_eq!(bell_kind(&json!("echo")), BellKind::Legacy, "payload 不是物件");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": "n1"})), rep("echo", "n1"));
        assert_eq!(bell_kind(&json!({"kind": "echo"})), BellKind::Scoped("echo".into()), "node 缺＝只指名種類");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": null})), BellKind::Legacy, "node 是 null");
        assert_eq!(bell_kind(&json!({"node": "n1"})), BellKind::Legacy, "kind 缺");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": "a".repeat(33)})), BellKind::Legacy, "node 太長");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": ""})), BellKind::Legacy, "node 空");
        assert_eq!(bell_kind(&json!({"kind": "Echo!"})), BellKind::Legacy, "kind 格式錯");
        assert_eq!(bell_kind(&json!({"kind": "1echo"})), BellKind::Legacy);
        assert_eq!(bell_kind(&json!({"kind": "a".repeat(33)})), BellKind::Legacy, "kind 太長");
        assert_eq!(bell_kind(&json!({"kind": 5})), BellKind::Legacy, "kind 不是字串");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": "bad node!"})), BellKind::Legacy, "node 格式錯");
        assert_eq!(bell_kind(&json!({"kind": "echo", "node": 7})), BellKind::Legacy, "node 不是字串");
        assert_eq!(bell_kind(&json!({"kind": "view_req"})), BellKind::Scoped("view_req".into()), "沒有 node＝Scoped，未知的 Scoped 在 ring_actions 當舊門鈴");
    }

    #[test]
    fn 門鈴分流_回報不叫醒收信_舊門鈴叫醒全部() {
        use BellAction::*;
        assert_eq!(ring_actions(&Ring::Bell(BellKind::Legacy)), vec![EmitBell(None), WakeSecret, WakePerm, WakeTerm, WakeView, WakeAcctSwitch]);
        assert_eq!(ring_actions(&Ring::Joined), vec![EmitBell(None), WakeSecret, WakePerm, WakeTerm, WakeView, WakeAcctSwitch], "入群成功照舊（再加權限框領取）");
        let r = ring_actions(&Ring::Bell(BellKind::Report { kind: "echo".into(), node: "n1".into() }));
        assert!(r.is_empty(), "回報門鈴沒有人接，不叫醒任何東西、也不 emit 事件");
        assert!(ring_actions(&Ring::Down).is_empty());
    }

    #[test]
    fn 門鈴種類_只有_kind_是_scoped_有_node_是_report() {
        assert_eq!(bell_kind(&json!({"kind": "perm_req"})), BellKind::Scoped("perm_req".into()));
        assert_eq!(bell_kind(&json!({"kind": "perm_req", "node": "x"})), BellKind::Report { kind: "perm_req".into(), node: "x".into() });
        assert_eq!(bell_kind(&json!({"kind": "???"})), BellKind::Legacy);
        assert_eq!(bell_kind(&json!({})), BellKind::Legacy);
        assert_eq!(bell_kind(&json!([1, 2])), BellKind::Legacy, "非物件");
        assert_eq!(bell_kind(&json!(7)), BellKind::Legacy, "非物件");
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn _2863_權限框門鈴只叫醒權限框輪詢_不叫醒看畫面輪詢() {
        async fn woke(n: &tokio::sync::Notify) -> bool {
            tokio::time::timeout(std::time::Duration::from_millis(30), n.notified()).await.is_ok()
        }
        let perm_ring = Ring::Bell(BellKind::Scoped("perm_req".into()));
        let (p, v) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
        wake_perm(&perm_ring, &p);
        wake_view(&perm_ring, &v);
        assert!(woke(&p).await, "perm_req 叫醒權限框輪詢");
        assert!(!woke(&v).await, "perm_req 不叫醒看畫面輪詢");
        let term_ring = Ring::Bell(BellKind::Scoped("term_req".into()));
        let (p, v) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
        wake_perm(&term_ring, &p);
        wake_view(&term_ring, &v);
        assert!(!woke(&p).await, "term_req 不叫醒權限框輪詢");
        assert!(!woke(&v).await, "term_req 也不叫醒看畫面輪詢");
        let legacy = Ring::Bell(BellKind::Legacy);
        let (p, v) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
        wake_perm(&legacy, &p);
        wake_view(&legacy, &v);
        assert!(woke(&p).await && woke(&v).await, "舊門鈴兩個都叫醒");
    }

    #[test]
    fn 門鈴分流_scoped_只叫醒對應的領取_未知的當舊門鈴() {
        use BellAction::*;
        let sc = |k: &str| Ring::Bell(BellKind::Scoped(k.into()));
        assert_eq!(ring_actions(&sc("perm_req")), vec![WakePerm]);
        assert_eq!(ring_actions(&sc("term_req")), vec![WakeTerm]);
        assert_eq!(ring_actions(&sc("screen_read")), vec![WakeScreenRead]);
        assert_eq!(ring_actions(&sc("fp_show")), vec![WakeFpShow], "手機要核對指紋：只叫醒指紋視窗的領取（#1863）");
        assert!(!ring_actions(&Ring::Bell(BellKind::Legacy)).contains(&WakeFpShow), "舊門鈴（每封信）不多打 fp_show_take");
        assert_eq!(bell_kind(&json!({"kind": "fp_show"})), BellKind::Scoped("fp_show".into()), "後台的門鈴只帶 kind");
        assert_eq!(ring_actions(&sc("something_new")), vec![EmitBell(Some("something_new".into())), WakeSecret, WakePerm, WakeTerm, WakeView, WakeAcctSwitch], "未知的 Scoped 全叫醒，不漏");
        for k in ["mail", "roster", "room", "launchers", "device_prefs", "chat_pins", "room_seen", "remote_update"] {
            let ring = Ring::Bell(bell_kind(&json!({ "kind": k })));
            assert_eq!(ring_actions(&ring), vec![EmitBell(Some(k.into()))], "{k} 只通知畫面，不叫醒其他領取（#4927、#8823）");
        }
        assert!(wakes_mail(&sc("mail")), "mail 要叫醒收信");
        for k in ["roster", "launchers", "device_prefs", "chat_pins", "room_seen", "remote_update"] { assert!(!wakes_mail(&sc(k)), "{k} 不是信，不叫醒收信（#4927、#8823）") }
        assert_eq!(bridge_pull(&sc("mail")), BridgePull::MailOnly);
        assert_eq!(bridge_pull(&sc("room")), BridgePull::RoomOnly, "群組發言只拉群組，不連帶收信與待辦（#4927）");
        assert!(!wakes_mail(&sc("room")), "群組發言不是信，不叫醒收信（#4927）");
        assert_eq!(bridge_pull(&sc("roster")), BridgePull::None);
        assert_eq!(bridge_pull(&Ring::Bell(BellKind::Legacy)), BridgePull::Full);
        assert_eq!(bridge_pull(&Ring::Joined), BridgePull::Full);
        assert_eq!(bridge_pull(&sc("something_new")), BridgePull::Full, "未知的 Scoped 保守全拉");
        assert_eq!(bridge_pull(&sc("perm_req")), BridgePull::None);
        assert_eq!(ring_actions(&Ring::Bell(bell_kind(&json!({}))))[0], EmitBell(None), "沒帶種類＝前端照舊全抓");
        assert!(ring_actions(&Ring::Bell(BellKind::Report { kind: "perm_req".into(), node: "x".into() })).is_empty(), "有 node 的仍是回報，沒人接");
        assert!(ring_actions(&Ring::Down).is_empty());
    }

    #[test]
    fn 守門_主程式的門鈴回呼走分流_不能退回一響就全叫醒() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        let cb = lib.split("link_run::hear_with_bell(rings, url, topic, move |up| r.link.polls.bell(up), move |ring| {").nth(1).expect("有門鈴回呼").split(".await;").next().unwrap();
        assert!(cb.contains("bell::ring_actions(ring)"), "回呼要依門鈴種類分流");
        assert!(!cb.contains("relay-report-bell"), "回報門鈴沒有前端接，不再 emit 事件（#2161 第 12 項）");
        assert!(cb.contains("BellAction::WakePerm =>") && cb.contains("perm_wake_bell"), "權限框領取要被門鈴叫醒");
        assert!(cb.contains("BellAction::WakeFpShow =>") && cb.contains("fp_wake_bell"), "指紋 QR Code 視窗的領取要被門鈴叫醒（#1863）");
        assert!(cb.contains("BellAction::EmitBell(kind) =>"), "舊門鈴的 relay-bell 只在 EmitBell 裡 emit");
        assert!(cb.contains(r#"emit("relay-bell", serde_json::json!({ "kind": kind }))"#), "relay-bell 要帶種類給前端");
        assert_eq!(cb.matches("emit(\"relay-bell\"").count(), 1, "relay-bell 不能在回呼裡無條件 emit");
    }

    #[test]
    fn 收信聽眾_回報門鈴不叫醒_其他照舊叫醒() {
        assert!(!wakes_mail(&Ring::Bell(BellKind::Report { kind: "echo".into(), node: "n1".into() })), "回報門鈴不是信，不叫醒收信");
        assert!(!wakes_mail(&Ring::Bell(BellKind::Scoped("perm_req".into()))), "權限框決定不是信");
        assert!(!wakes_mail(&Ring::Bell(BellKind::Scoped("term_req".into()))), "終端確認不是信");
        assert!(!wakes_mail(&Ring::Bell(BellKind::Scoped("fp_show".into()))), "手機要核對指紋不是信");
        assert!(wakes_mail(&Ring::Bell(BellKind::Scoped("something_new".into()))), "未知的 Scoped 保守叫醒");
        assert!(!wakes_mail(&Ring::Bell(BellKind::Scoped("roster".into()))), "名單變動不是信（#4927）");
        assert!(wakes_mail(&Ring::Bell(BellKind::Legacy)), "舊門鈴照舊叫醒");
        assert!(wakes_mail(&Ring::Joined), "連上（含重連）照舊叫醒，補收斷線期間的信");
        assert!(wakes_mail(&Ring::Down), "與改版前 move |_| 相同");
    }

    #[test]
    fn 守門_每個門鈴聽眾都走分流_沒有無條件叫醒的() {
        let src = |s: &str| s.replace("\r\n", "\n");
        let files = [
            ("bridge/mod.rs", src(crate::settings::src_scan::module_source("bridge/mod.rs"))),
            ("cli/recv.rs", src(include_str!("../cli/recv.rs"))),
            ("inbox_mode.rs", src(include_str!("../inbox_mode.rs"))),
        ];
        for (name, text) in &files {
            let calls: Vec<&str> = text.split("url, topic, ").skip(1).filter(|c| c.lines().next().is_some_and(|l| l.contains("move |ring| "))).collect();
            assert!(!calls.is_empty(), "{name} 應該有門鈴聽眾（掃不到代表路徑或寫法變了）");
            for c in calls {
                let head = c.split(".await").next().unwrap();
                assert!(head.contains("wakes_mail(ring)") || head.contains("bridge_pull(ring)"), "{name} 的門鈴回呼要先問分流，不能無條件叫醒：{head}");
            }
        }
        let lib = src(crate::settings::src_scan::module_source("lib.rs"));
        assert_eq!(lib.lines().filter(|l| l.contains("url, topic, ") && l.contains("move |ring| ")).count(), 1, "lib.rs 只有主程式一個門鈴聽眾（多了要登記並走分流）");
    }

    #[test]
    fn 守門_沒有前端接的回報事件與指令不再存在() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        for gone in ["relay-report-bell", "settings_cmds::report_send", "settings_cmds::report_get", "fn report_send", "fn report_get"] {
            assert!(!lib.contains(gone), "{gone} 已在 #2161 第 12 項刪掉，不要加回來");
        }
    }

    #[test]
    fn 實際收到的廣播_有_kind_分成回報_沒有的是舊門鈴() {
        let t = "relay-bell-abc";
        assert_eq!(classify(r#"{"event":"broadcast","payload":{"event":"bell","payload":{"kind":"echo","node":"n1"}}}"#, t), Some(Ring::Bell(BellKind::Report { kind: "echo".into(), node: "n1".into() })));
        assert_eq!(classify(r#"{"event":"broadcast","payload":{"event":"bell","payload":{}}}"#, t), Some(Ring::Bell(BellKind::Legacy)));
    }

    #[test]
    fn 頻道訊息分類_回覆帶_ref_broadcast_只收這個_topic() {
        let t = "tv_x";
        assert_eq!(parse_incoming(r#"{"event":"phx_reply","topic":"realtime:tv_x","ref":"3","payload":{"status":"ok"}}"#, t), Incoming::Reply(3, true));
        assert_eq!(parse_incoming(r#"{"event":"phx_reply","topic":"realtime:tv_x","ref":"4","payload":{"status":"error"}}"#, t), Incoming::Reply(4, false));
        assert_eq!(parse_incoming(r#"{"event":"phx_reply","topic":"phoenix","ref":"5","payload":{"status":"ok"}}"#, t), Incoming::Other, "心跳的回覆");
        assert_eq!(parse_incoming(r#"{"event":"broadcast","topic":"realtime:tv_x","payload":{"event":"frame","payload":{"w":"abc"}}}"#, t), Incoming::Broadcast("frame".into(), json!({"w":"abc"})));
        assert_eq!(parse_incoming(r#"{"event":"broadcast","topic":"realtime:別的","payload":{"event":"frame","payload":{}}}"#, t), Incoming::Other);
        assert_eq!(parse_incoming(r#"{"event":"phx_close"}"#, t), Incoming::Down);
        let b: Value = serde_json::from_str(&broadcast_msg(t, "frame", &json!({"w":"x"}), 9)).unwrap();
        assert_eq!((b["topic"].as_str(), b["event"].as_str(), b["payload"]["event"].as_str(), b["ref"].as_str()), (Some("realtime:tv_x"), Some("broadcast"), Some("frame"), Some("9")));
        assert_eq!(b["payload"]["payload"]["w"], "x");
    }

    pub(crate) async fn fake_server(reply: impl Fn(&Value) -> Vec<String> + Send + Sync + 'static) -> (String, mpsc::UnboundedReceiver<Value>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::unbounded_channel();
        let reply = std::sync::Arc::new(reply);
        tokio::spawn(async move {
            while let Ok((sock, _)) = listener.accept().await {
                let (tx, reply) = (tx.clone(), reply.clone());
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(sock).await else { return };
                    while let Some(Ok(Message::Text(t))) = ws.next().await {
                        let v: Value = serde_json::from_str(t.as_str()).unwrap();
                        let _ = tx.send(v.clone());
                        for out in reply(&v) {
                            if out == "CLOSE" {
                                let _ = ws.close(None).await;
                                return;
                            }
                            let _ = ws.send(Message::text(out)).await;
                        }
                    }
                });
            }
        });
        (url, rx)
    }

    async fn next(rx: &mut mpsc::UnboundedReceiver<String>) -> String {
        tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要收到").unwrap()
    }

    pub(crate) fn ok_reply(v: &Value) -> String {
        json!({"event": "phx_reply", "topic": v["topic"], "ref": v["ref"], "payload": {"status": "ok", "response": {}}}).to_string()
    }

    #[tokio::test]
    async fn 門鈴_加入_響鈴_斷線後重連再加入_行為和以前一樣() {
        let (url, mut seen) = fake_server(|v| match v["event"].as_str() {
            Some("phx_join") => vec![ok_reply(v), json!({"event": "broadcast", "topic": v["topic"], "payload": {"event": "bell"}}).to_string(), "CLOSE".into()],
            _ => vec![],
        })
        .await;
        let (tx, mut rings) = mpsc::unbounded_channel();
        let task = tokio::spawn(run(url, "relay-bell-abc".into(), move |r| {
            let _ = tx.send(format!("{r:?}"));
        }));
        assert_eq!(next(&mut rings).await, "Joined");
        let first = seen.recv().await.unwrap();
        assert_eq!(first, serde_json::from_str::<Value>(&join_msg("relay-bell-abc", 1)).unwrap(), "門鈴的入群訊息不變");
        assert_eq!(next(&mut rings).await, "Bell(Legacy)");
        // 伺服器關掉 → 1 秒後重連、再加入
        assert_eq!(next(&mut rings).await, "Joined");
        assert_eq!(seen.recv().await.unwrap()["event"], "phx_join");
        task.abort();
    }

    #[tokio::test]
    async fn 送出_要回條時等伺服器回覆_沒回或還沒加入都算失敗() {
        let (url, _seen) = fake_server(|v| match (v["event"].as_str(), v["payload"]["payload"]["n"].as_i64()) {
            (Some("phx_join"), _) => vec![ok_reply(v)],
            (Some("broadcast"), Some(1)) => vec![ok_reply(v)],
            _ => vec![], // 第 2 則不回
        })
        .await;
        let (tx, rx) = mpsc::channel(8);
        let (joined_tx, mut joined) = mpsc::unbounded_channel();
        let task = tokio::spawn(run_channel(url, "tv_x".into(), true, Some(rx), std::future::pending(), move |e| {
            if e == Event::Joined {
                let _ = joined_tx.send(());
            }
        }));
        let send = |n: i64| {
            let tx = tx.clone();
            async move {
                let (done, res) = oneshot::channel();
                tx.send(Outbound { event: "frame".into(), payload: json!({ "n": n }), done }).await.unwrap();
                tokio::time::timeout(ACK_WAIT + Duration::from_secs(30), res).await.unwrap().unwrap()
            }
        };
        tokio::time::timeout(Duration::from_secs(5), joined.recv()).await.unwrap();
        assert_eq!(send(1).await, Ok(()));
        // 第 2 則伺服器不回：丟掉送出端，頻道結束，等待回條中的這則回失敗（不會永遠卡著）
        let (done, res) = oneshot::channel();
        tx.send(Outbound { event: "frame".into(), payload: json!({ "n": 2 }), done }).await.unwrap();
        drop(tx);
        assert_eq!(tokio::time::timeout(Duration::from_secs(5), res).await.unwrap().unwrap(), Err(NOT_CONNECTED.to_string()));
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn 連不上時送的馬上回失敗_stop_就結束() {
        let (tx, rx) = mpsc::channel(8);
        let (stop_tx, stop_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(run_channel("ws://127.0.0.1:9/".into(), "tv_x".into(), true, Some(rx), async move { let _ = stop_rx.await; }, |_| {}));
        let (done, res) = oneshot::channel();
        tx.send(Outbound { event: "frame".into(), payload: json!({}), done }).await.unwrap();
        assert_eq!(tokio::time::timeout(Duration::from_secs(5), res).await.unwrap().unwrap(), Err(NOT_CONNECTED.to_string()));
        let _ = stop_tx.send(());
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
    }
}
