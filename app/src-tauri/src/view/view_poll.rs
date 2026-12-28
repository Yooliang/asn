//! 被看的那台（T）輪詢觀看請求的共用主體（#2862 PR-A）。
//!
//! 從桌面版 `lib/view_poller.rs` 的 `start_view_poller` 搬出來：等門鈴、查後台待處理的要求、重放檢查、驗章與 TOFU、回覆接受、起 `view_stream::run_t` 的執行緒，
//! 都在這裡；**不掛 gui**（`--no-default-features` 也編進去），之後無視窗橋共用同一份。
//! Tauri 專屬的東西（`AppHandle`、「正在被看」紅條、`ui.log` 的路徑、即時頻道網址、`LiveTPort`）留在桌面端，經 [`ViewPollHost`] 傳進來。
//! 「這台能不能被看」由呼叫端傳判斷（桌面是 `device_id::can_be_viewed_here`），這裡不自己決定。
use crate::bell;
use crate::relay::Relay;
use crate::{auth, bridge, device_id, partner, quota_core, view_handshake, view_input, view_log, view_seen, view_stream, view_wake};
use serde_json::Value;
use std::sync::Arc;

/// 起一次觀看的 port 要的東西（桌面端拿去組 `LiveTPort`）
pub struct PortArgs {
    pub id: String,
    /// 紅條上的「誰」（由 [`ViewPollHost::who_label`] 算好）
    pub who: String,
    pub window: String,
    /// 被看的夥伴代號（後台那一筆記的；舊列沒有就是 None）
    pub partner_id: Option<partner::id::PartnerId>,
    pub stop: Arc<std::sync::atomic::AtomicBool>,
    /// 送畫面的頻道；沒有即時頻道時是 None
    pub out: Option<tokio::sync::mpsc::Sender<bell::Outbound>>,
    /// 打字的工作階段才有；看畫面是 None
    pub input: Option<Arc<std::sync::Mutex<view_input::TInput>>>,
    pub mobile: bool,
}

/// 輪詢主體跟外界的接口。桌面端用 Tauri 的狀態實作；測試用假的
pub trait ViewPollHost: Send + Sync + 'static {
    type Port: view_stream::TPort + Send + 'static;
    /// 寫一行進機器資料夾的 ui.log（整行已含時間與前綴）
    fn log_line(&self, line: &str);
    /// 看畫面用的即時頻道網址；沒有就是 None
    fn view_net_url(&self) -> Option<String>;
    /// 框與紅條上的「誰」
    fn who_label(&self, known: &device_id::KnownPeers, d_node: &str, dev_label: &str, from_pub: &str, tofu: device_id::Tofu) -> String;
    /// 這個視窗這台給不給看。給 false 的請求在接受之前就拒絕（無視窗版：不是 ASN 內建終端裡的夥伴）。電腦版照舊接受、由 port 自己判斷
    fn can_show(&self, _title: &str) -> bool {
        true
    }
    /// 對方金鑰變了、已拒絕。電腦版的設定頁會標「已擋下」；沒有畫面的版本在這裡寫紀錄
    fn key_changed(&self, _node: &str, _sign_pub: &str) {}
    fn gate_result(&self, _dir: &std::path::Path, _verdict: &Result<(), String>) {}
    /// 組這次觀看的 port
    fn make_port(&self, args: PortArgs) -> Self::Port;
    /// 取這台的設備金鑰（可能要問系統金鑰庫，所以由輪詢丟到另一條執行緒呼叫）。預設就是正式的取法，測試才換掉
    fn load_key(&self, dir: &std::path::Path) -> Result<device_id::DeviceKey, String> {
        device_id::live::key(dir)
    }
    /// 讀本機記住的設備。預設就是正式的讀法
    fn load_known(&self, dir: &std::path::Path) -> Result<device_id::KnownPeers, String> {
        device_id::live::known(dir)
    }
}

pub fn from_bool(can: fn(&std::path::Path) -> bool) -> impl Fn(&std::path::Path) -> Result<(), String> {
    move |dir| if can(dir) { Ok(()) } else { Err(device_id::NOT_VIEWABLE_HERE.to_string()) }
}

pub async fn run_view_poller<H: ViewPollHost>(host: Arc<H>, relay: Arc<Relay>, data_dir: std::path::PathBuf, me_node: String, wake: Arc<tokio::sync::Notify>, can_view: impl Fn(&std::path::Path) -> Result<(), String>) {
    let rt = tokio::runtime::Handle::current();
    let mut polls = relay.link.polls.watch();
    loop {
        let _ = view_wake::wait_next(std::time::Duration::from_secs(view_wake::POLL_INTERVAL_SECS), &wake, &mut polls).await;
        let verdict = can_view(&data_dir);
        host.gate_result(&data_dir, &verdict);
        if verdict.is_err() {
            continue;
        }
        let settings = bridge::read_settings(&data_dir);
        if !settings.allow_remote_launch {
            continue;
        }
        // 移動設備另外看「允許移動設備查看終端」（每一輪都重讀，不用快取）
        let allow_mobile = !settings.mobile_view_off;
        let Ok(known) = host.load_known(&data_dir) else { continue };
        let Ok(v) = relay.api("term_view_pending", Some(serde_json::json!({}))).await else { continue };
        let Ok(key) = ({
            let (h, d) = (host.clone(), data_dir.clone());
            tokio::task::spawn_blocking(move || h.load_key(&d)).await.map_err(|e| e.to_string()).and_then(|r| r)
        }) else { continue };
        for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
            let Some(id) = row.get("id").and_then(Value::as_str).map(str::to_string) else { continue };
            let verdict = can_view(&data_dir);
            host.gate_result(&data_dir, &verdict);
            if verdict.is_err() {
                break;
            }
            let now_s = (auth::now_ms() / 1000) as i64;
            // 握手紀錄（#1700）：被看的一端每筆請求記一行結果（誰、TOFU、範圍、接受或拒絕與原因代號；只有雜湊前 6 碼，不記公鑰與內容）
            let peer_pub = row.get("from_pub").and_then(Value::as_str).unwrap_or("").to_string();
            let row_scope = row.get("scope").and_then(Value::as_str).and_then(view_handshake::Scope::parse).unwrap_or(view_handshake::Scope::View);
            let row_tofu = row.get("from_node").and_then(Value::as_str).filter(|_| !peer_pub.is_empty()).map(|n| known.check(n, &peer_pub));
            let own_pub = key.public_b64();
            let web = row.get("from_platform").and_then(Value::as_str) == Some("web");
            let hs = |tofu: Option<device_id::Tofu>, result: &str, reason: &str| {
                let line = view_log::line(view_log::Side::Target, &id, row_scope, &own_pub, &peer_pub, tofu, result, reason);
                host.log_line(&format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), if web { view_log::web_line(line) } else { line }));
            };
            let mut rej: &str = "rejected_other";
            let from_node = row.get("from_node").and_then(Value::as_str).unwrap_or("");
            let trial = if row.get("from_signed").and_then(Value::as_bool) == Some(true) { known.with_signed(from_node, &peer_pub, auth::now_ms()) } else { None };
            if web && trial.is_none() {
                let signed = row.get("from_signed").and_then(Value::as_bool) == Some(true);
                let (code, reason) = if !allow_mobile { ("mobile_off", view_stream::MOBILE_OFF) } else if signed { ("web_declined", "rejected") } else { ("web_unsigned", "rejected") };
                hs(row_tofu, "rejected", code);
                if let Err(e) = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))).await {
                    elog!("[ASN] 網頁來的看畫面請求拒絕了，但回報後台失敗：{e}");
                }
                continue;
            }
            let trusted = trial.as_ref().unwrap_or(&known);
            let verified = match view_seen::check_unseen(&data_dir, &id, now_s) {
                Err(e) => {
                    rej = "replay_or_seen";
                    Err(e)
                }
                Ok(()) => match view_stream::accept_request(&row, &me_node, trusted, &key, now_s, allow_mobile) {
                    Err(view_stream::Refused::KeyChanged { node, sign_pub }) => {
                        rej = "key_changed";
                        if let Err(e) = device_id::live::mark_blocked(&data_dir, &node, &sign_pub) {
                            elog!("[ASN] 記不下被擋下的設備：{e}");
                        }
                        host.key_changed(&node, &sign_pub);
                        device_id::live::alert(&relay, &node, "changed", &sign_pub).await;
                        Err(device_id::KEY_CHANGED.to_string())
                    }
                    Err(view_stream::Refused::Bad(e)) => {
                        rej = match e.as_str() {
                            "後台回的資料不對" => "bad_row",
                            view_handshake::OUT_OF_TIME => "clock_off",
                            _ => "verify_failed",
                        };
                        Err(e)
                    }
                    Err(view_stream::Refused::MobileOff) => {
                        rej = "mobile_off";
                        Err(view_stream::MOBILE_OFF.to_string())
                    }
                    Ok(a) => match view_seen::record(&data_dir, &id, a.session.expires_s, now_s) {
                        Ok(()) => Ok(a),
                        Err(e) => {
                            rej = "record_failed";
                            Err(e)
                        }
                    },
                },
            };
            match verified {
                Err(e) => {
                    hs(row_tofu, "rejected", rej);
                    let reason = match e.as_str() {
                        view_stream::MOBILE_OFF => view_stream::MOBILE_OFF,
                        view_handshake::OUT_OF_TIME => "clock_off",
                        _ => "rejected",
                    };
                    let r = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))).await;
                    if reason == "clock_off" && view_stream::stop_refused(&r) {
                        let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                    }
                }
                Ok(a) => {
                    let tofu_a = row_tofu.unwrap_or(a.tofu);
                    let kept = if web {
                        true
                    } else if trial.is_some() {
                        match device_id::live::trust_signed(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms()) {
                            Ok(out) => {
                                if out == device_id::Accept::Added {
                                    device_id::live::alert(&relay, &a.session.d_node, "first", &a.from_pub).await;
                                }
                                true
                            }
                            Err(e) => {
                                elog!("[ASN] 記不下帶本人證明的設備：{e}");
                                false
                            }
                        }
                    } else if a.tofu == device_id::Tofu::New {
                        let seen = device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms()).is_ok();
                        if seen {
                            device_id::live::alert(&relay, &a.session.d_node, "first", &a.from_pub).await;
                        }
                        seen
                    } else {
                        if a.tofu == device_id::Tofu::Same && !a.from_name.trim().is_empty() {
                            let _ = device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms());
                        }
                        true
                    };
                    if !kept {
                        hs(Some(tofu_a), "rejected", "see_failed");
                        let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                        continue;
                    }
                    let who = if web { crate::input_consent::web_bar_label(&a.from_name) } else { host.who_label(trusted, &a.session.d_node, &a.from_name, &a.from_pub, tofu_a) };
                    let mobile = a.mobile;
                    let view_stream::Accepted { session, t_eph, t_sig, key: session_key, .. } = a;
                    let (h, w) = (host.clone(), session.window.clone());
                    if !tokio::task::spawn_blocking(move || h.can_show(&w)).await.unwrap_or(false) {
                        hs(Some(tofu_a), "rejected", "no_window");
                        let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                        continue;
                    }
                    let input = match session.scope {
                        view_handshake::Scope::View => None,
                        view_handshake::Scope::Input => match view_input::input_key(&session_key) {
                            Ok(k) => Some(Arc::new(std::sync::Mutex::new(view_input::TInput::new(k, &id, auth::now_ms())))),
                            Err(_) => {
                                hs(Some(tofu_a), "rejected", "input_key_failed");
                                let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))).await;
                                continue;
                            }
                        },
                    };
                    if relay.api("term_view_accept", Some(serde_json::json!({ "id": id, "t_eph_pub": t_eph, "t_sig": t_sig }))).await.is_err() {
                        hs(Some(tofu_a), "rejected", "accept_api_failed");
                        continue;
                    }
                    hs(Some(tofu_a), "accepted", "-");
                    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
                    // 送畫面的頻道，每幅等伺服器回條；這次觀看結束、port 丟掉時一起收掉。
                    // 看畫面：只送不收（收到的一律丟掉）。打字：另外只收 event=input 的字，排進 TInput（解密、排序、上限都在那裡）
                    let out = match (host.view_net_url(), row.get("topic").and_then(Value::as_str)) {
                        (Some(url), Some(topic)) => {
                            let (tx, rx) = tokio::sync::mpsc::channel(4);
                            let inbox = input.clone();
                            tokio::spawn(bell::run_channel(url, topic.to_string(), true, Some(rx), std::future::pending::<()>(), move |e| {
                                let (Some(inbox), bell::Event::Broadcast { event, payload }) = (&inbox, e) else { return };
                                if let Some(w) = view_input::wire_of(event, payload) {
                                    inbox.lock().unwrap_or_else(|e| e.into_inner()).push(&w, auth::now_ms());
                                }
                            }));
                            Some(tx)
                        }
                        _ => None,
                    };
                    let partner_id = row.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<partner::id::PartnerId>().ok());
                    let mut port = host.make_port(PortArgs { id: id.clone(), who, window: session.window.clone(), partner_id, stop, out, input, mobile });
                    let relay2 = relay.clone();
                    let rt2 = rt.clone();
                    std::thread::spawn(move || {
                        let end = view_stream::run_t(&session, session_key, &mut port);
                        if let Some(reason) = end.reason() {
                            let r = rt2.block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))));
                            // 舊後台不認得 held_prompt：改用 failed 結束，不能讓這次觀看掛著
                            if reason == view_stream::HELD_PROMPT && view_stream::stop_refused(&r) {
                                let _ = rt2.block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))));
                            }
                        }
                    });
                }
            }
        }
    }
}

/// 這些測試不掛 gui：`cargo test --no-default-features` 也會編進去、跑起來（輪詢主體以前在 gui 後面，無視窗橋用不到）
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::view_handshake::{Scope, Session};
    use serde_json::json;
    use std::collections::VecDeque;
    use std::io::{Read, Write};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    const ID: &str = "11111111-2222-3333-4444-555555555555";

    /// 假後台（只連 127.0.0.1）：term_view_pending 依序回準備好的那幾批請求，記下每個動作與內容；其他動作一律回 ok
    pub(crate) struct FakeBackend {
        pub(crate) url: String,
        seen: Arc<Mutex<Vec<(String, String)>>>,
    }
    impl FakeBackend {
        pub(crate) fn start(batches: Vec<Vec<Value>>) -> FakeBackend {
            Self::start_refusing(batches, None)
        }
        fn start_refusing(batches: Vec<Vec<Value>>, refuse: Option<&'static str>) -> FakeBackend {
            Self::reply_with("term_view_pending", batches, refuse)
        }
        pub(crate) fn answering(answered: &'static str, batches: Vec<Vec<Value>>) -> FakeBackend {
            Self::reply_with(answered, batches, None)
        }
        fn reply_with(answered: &'static str, batches: Vec<Vec<Value>>, refuse: Option<&'static str>) -> FakeBackend {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
            let seen: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
            let (s2, q) = (seen.clone(), Arc::new(Mutex::new(VecDeque::from(batches))));
            std::thread::spawn(move || {
                for c in l.incoming() {
                    let Ok(mut c) = c else { break };
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 8192];
                    loop {
                        let n = c.read(&mut chunk).unwrap_or(0);
                        buf.extend_from_slice(&chunk[..n]);
                        let text = String::from_utf8_lossy(&buf).to_string();
                        let Some(h) = text.find("\r\n\r\n") else {
                            if n == 0 {
                                break;
                            }
                            continue;
                        };
                        let want = text[..h].to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.split_whitespace().next().and_then(|x| x.parse::<usize>().ok())).unwrap_or(0);
                        if buf.len() >= h + 4 + want || n == 0 {
                            break;
                        }
                    }
                    let text = String::from_utf8_lossy(&buf).to_string();
                    let action = text.split("action=").nth(1).and_then(|r| r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next()).unwrap_or("").to_string();
                    let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                    let reply = if action == answered {
                        json!({ "requests": q.lock().unwrap().pop_front().unwrap_or_default(), "active": [] }).to_string()
                    } else {
                        r#"{"ok":true}"#.to_string()
                    };
                    let (code, reply) = if refuse.is_some_and(|r| body.contains(r)) { ("400 Bad Request", r#"{"error":"bad_request"}"#.to_string()) } else { ("200 OK", reply) };
                    s2.lock().unwrap().push((action, body));
                    let _ = write!(c, "HTTP/1.1 {code}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}", reply.len());
                }
            });
            FakeBackend { url, seen }
        }
        pub(crate) fn count(&self, action: &str) -> usize {
            self.seen.lock().unwrap().iter().filter(|(a, _)| a == action).count()
        }
        pub(crate) fn bodies(&self, action: &str) -> Vec<Value> {
            self.seen.lock().unwrap().iter().filter(|(a, _)| a == action).map(|(_, b)| serde_json::from_str(b).unwrap_or(Value::Null)).collect()
        }
    }

    /// 假的 port：認不得視窗，`run_t` 一開頭就結束並記一行（證明 run_t 真的被起了），沒有 Tauri
    struct FakePort(Arc<Mutex<Vec<String>>>);
    impl view_stream::TPort for FakePort {
        fn window_ok(&mut self) -> bool {
            false
        }
        fn window_gone(&mut self) -> bool {
            false
        }
        fn notify(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn set_watching(&mut self, _on: bool) {}
        fn frame(&mut self) -> Result<view_stream::Frame, String> {
            Err("test".into())
        }
        fn ctl(&mut self) -> Result<view_stream::Ctl, String> {
            Ok(view_stream::Ctl::Gone)
        }
        fn send(&mut self, _wire: &str) -> Result<(), String> {
            Ok(())
        }
        fn stop_requested(&mut self) -> bool {
            false
        }
        fn allowed(&mut self) -> bool {
            true
        }
        fn now_ms(&mut self) -> u64 {
            auth::now_ms()
        }
        fn sleep_ms(&mut self, _ms: u64) {}
        fn log(&mut self, line: &str) {
            self.0.lock().unwrap().push(line.to_string());
        }
    }

    #[derive(Default)]
    struct FakeHost {
        /// 輪詢寫進 ui.log 的行
        logs: Mutex<Vec<String>>,
        /// run_t 透過 port 記的行
        port_logs: Arc<Mutex<Vec<String>>>,
        ports: Mutex<Vec<(String, String)>>,
        /// 每次組 port 時收到的 `PortArgs.mobile`（#2862 補測）
        port_mobile: Mutex<Vec<bool>>,
    }
    impl ViewPollHost for FakeHost {
        type Port = FakePort;
        fn log_line(&self, line: &str) {
            self.logs.lock().unwrap().push(line.to_string());
        }
        fn view_net_url(&self) -> Option<String> {
            None
        }
        fn who_label(&self, _known: &device_id::KnownPeers, d_node: &str, _dev_label: &str, _from_pub: &str, _tofu: device_id::Tofu) -> String {
            format!("誰-{d_node}")
        }
        fn make_port(&self, a: PortArgs) -> FakePort {
            self.port_mobile.lock().unwrap().push(a.mobile);
            self.ports.lock().unwrap().push((a.id, a.who));
            FakePort(self.port_logs.clone())
        }
        // 測試不碰系統金鑰庫：金鑰檔用純檔案存在測試資料夾
        fn load_key(&self, dir: &std::path::Path) -> Result<device_id::DeviceKey, String> {
            device_id::load_or_create(dir, &auth::PlainFile)
        }
    }

    struct Rig {
        host: Arc<FakeHost>,
        backend: FakeBackend,
        wake: Arc<tokio::sync::Notify>,
        task: tokio::task::JoinHandle<()>,
        dir: tempfile::TempDir,
    }

    /// 一筆 D 簽好的請求（寫死 T 的節點代號是 "t"）
    pub(crate) fn request(d: &device_id::DeviceKey, scope: Scope) -> Value {
        request_with(d, scope, ID)
    }

    fn request_with(d: &device_id::DeviceKey, scope: Scope, id: &str) -> Value {
        request_until(d, scope, id, 300)
    }

    fn request_until(d: &device_id::DeviceKey, scope: Scope, id: &str, left_s: i64) -> Value {
        let expires_s = (auth::now_ms() / 1000) as i64 + left_s;
        let s = Session { id: id.into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope, expires_s };
        let (eph, sig) = view_handshake::d_start(d, &s, expires_s - 300).unwrap();
        json!({ "id": id, "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": expires_s, "d_eph_pub": eph.public_b64(), "d_sig": sig })
    }

    fn start(batches: Vec<Vec<Value>>, can_view: fn(&std::path::Path) -> bool) -> Rig {
        start_on(FakeBackend::start(batches), can_view)
    }

    fn start_on(backend: FakeBackend, can_view: fn(&std::path::Path) -> bool) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        crate::settings::account_security::put(dir.path(), "remote_launch", true).unwrap();
        let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
        let (host, wake) = (Arc::new(FakeHost::default()), Arc::new(tokio::sync::Notify::new()));
        let task = tokio::spawn(run_view_poller(host.clone(), relay, dir.path().to_path_buf(), "t".into(), wake.clone(), move |dir| if can_view(dir) { Ok(()) } else { Err("測試".to_string()) }));
        Rig { host, backend, wake, task, dir }
    }

    async fn until(what: &str, mut ok: impl FnMut() -> bool) {
        let t = Instant::now();
        while !ok() {
            assert!(t.elapsed() < Duration::from_secs(10), "等不到：{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn d_key() -> (tempfile::TempDir, device_id::DeviceKey) {
        let d = tempfile::tempdir().unwrap();
        let k = device_id::load_or_create(d.path(), &auth::PlainFile).unwrap();
        (d, k)
    }

    fn start_counting(batches: Vec<Vec<Value>>, passes: usize) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        crate::settings::account_security::put(dir.path(), "remote_launch", true).unwrap();
        let backend = FakeBackend::start(batches);
        let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
        let (host, wake) = (Arc::new(FakeHost::default()), Arc::new(tokio::sync::Notify::new()));
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let task = tokio::spawn(run_view_poller(host.clone(), relay, dir.path().to_path_buf(), "t".into(), wake.clone(), move |_| if calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < passes { Ok(()) } else { Err("測試".to_string()) }));
        Rig { host, backend, wake, task, dir }
    }

    #[tokio::test]
    async fn 啟動時能被看_之後每一輪都重檢_變成不能就不查後台() {
        let (_dd, d) = d_key();
        let rig = start_counting(vec![vec![], vec![request(&d, Scope::View)]], 1);
        for _ in 0..3 {
            rig.wake.notify_one();
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        assert_eq!((rig.backend.count("term_view_pending"), rig.backend.count("term_view_accept")), (1, 0));
        rig.task.abort();
    }

    #[tokio::test]
    async fn _6224_觀看請求_門鈴與連線兩條路徑_能看才秒級查_不能看或遠端管理關著整輪不查() {
        use crate::link_run_tests::cmd::{wake_by, Way};
        for way in Way::BOTH {
            for (passes, remote, asked) in [(usize::MAX, true, true), (0, true, false), (usize::MAX, false, false)] {
                let (_dd, d) = d_key();
                let rig = start_counting(vec![vec![request(&d, Scope::View)]], passes);
                crate::settings::account_security::put(rig.dir.path(), "remote_launch", remote).unwrap();
                let _line = wake_by(way, "view_req", rig.wake.clone()).await;
                if asked {
                    until("查觀看請求並接受", || rig.backend.count("term_view_accept") == 1).await;
                } else {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    assert_eq!(rig.backend.count("term_view_pending") + rig.backend.count("term_view_accept"), 0, "{way:?} can_view 次數={passes} 遠端管理={remote}");
                }
                rig.task.abort();
            }
        }
    }

    #[tokio::test]
    async fn _6208_看畫面請求_連線不健康就立刻補查一次_不等保底() {
        use crate::poll_pace::Health;
        let dir = tempfile::tempdir().unwrap();
        bridge::update_settings(dir.path(), |s| s.allow_remote_launch = true).unwrap();
        let backend = FakeBackend::start(vec![]);
        let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
        let task = tokio::spawn(run_view_poller(Arc::new(FakeHost::default()), relay.clone(), dir.path().to_path_buf(), "t".into(), Arc::new(tokio::sync::Notify::new()), |_| Ok(())));
        tokio::time::sleep(Duration::from_millis(100)).await;
        relay.link.polls.set(Health::Well, || true);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(backend.count("term_view_pending"), 0);
        relay.link.polls.set(Health::Lost, || true);
        until("立刻補查", || backend.count("term_view_pending") == 1).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(backend.count("term_view_pending"), 1, "只補一次");
        task.abort();
    }

    #[tokio::test]
    async fn 這一輪查到請求之後_接受之前再檢一次_變成不能就不接受() {
        let (_dd, d) = d_key();
        let rig = start_counting(vec![vec![request(&d, Scope::View)]], 1);
        rig.wake.notify_one();
        until("查過後台", || rig.backend.count("term_view_pending") >= 1).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(rig.backend.count("term_view_accept"), 0, "每筆請求接受之前都要重檢");
        rig.task.abort();
    }

    #[tokio::test]
    async fn 收到請求_驗章_回覆接受_起_run_t() {
        let (_dd, d) = d_key();
        let rig = start(vec![vec![request(&d, Scope::View)]], |_| true);
        rig.wake.notify_one();
        until("run_t 起來並結束", || rig.host.port_logs.lock().unwrap().iter().any(|l| l.contains("unknown window"))).await;
        let acc = rig.backend.bodies("term_view_accept");
        assert_eq!(acc.len(), 1);
        assert_eq!(acc[0]["id"], ID);
        assert!(acc[0]["t_eph_pub"].as_str().is_some_and(|s| !s.is_empty()) && acc[0]["t_sig"].as_str().is_some_and(|s| !s.is_empty()));
        // 組了一個 port：誰是交給呼叫端算的
        assert_eq!(*rig.host.ports.lock().unwrap(), vec![(ID.to_string(), "誰-d".to_string())]);
        // run_t 結束的原因回報後台；握手紀錄記了接受
        until("回報結束", || rig.backend.count("term_view_stop") == 1).await;
        assert_eq!(rig.backend.bodies("term_view_stop")[0]["reason"], "failed");
        assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=accepted") && l.contains("tofu=New")), "{:?}", rig.host.logs.lock().unwrap());
        // 第一次看到的設備：本機記住（TOFU）、通知本人
        assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_some());
        assert_eq!(rig.backend.count("device_key_alert"), 1);
        rig.task.abort();
    }

    #[tokio::test]
    async fn 同一筆重放_第二次被擋_不再接受() {
        let (_dd, d) = d_key();
        let row = request(&d, Scope::View);
        let rig = start(vec![vec![row.clone()], vec![row]], |_| true);
        rig.wake.notify_one();
        until("第一次接受", || rig.backend.count("term_view_accept") == 1 && rig.backend.count("term_view_stop") == 1).await;
        rig.wake.notify_one();
        until("第二次查完", || rig.backend.count("term_view_pending") == 2 && rig.backend.count("term_view_stop") == 2).await;
        assert_eq!(rig.backend.count("term_view_accept"), 1, "同一筆只能接受一次");
        assert_eq!(rig.backend.bodies("term_view_stop")[1]["reason"], "rejected");
        assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=rejected") && l.contains("reason=replay_or_seen")), "{:?}", rig.host.logs.lock().unwrap());
        assert_eq!(rig.host.ports.lock().unwrap().len(), 1, "被擋的不起 run_t");
        rig.task.abort();
    }

    #[tokio::test]
    async fn 這台不能被看_一次後台都不查() {
        let (_dd, d) = d_key();
        let rig = start(vec![vec![request(&d, Scope::View)]], |_| false);
        for _ in 0..3 {
            rig.wake.notify_one();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(rig.backend.seen.lock().unwrap().len(), 0, "一個請求都不該送");
        assert!(rig.host.ports.lock().unwrap().is_empty());
        rig.task.abort();
    }

    #[tokio::test]
    async fn _7725_啟動時金鑰還沒收進金鑰庫_收好之後不用重開就接受別台來看() {
        let (_dd, d) = d_key();
        let rig = start(vec![vec![request(&d, Scope::View)]], |dir| dir.join("sealed").exists());
        rig.wake.notify_one();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(rig.backend.seen.lock().unwrap().len(), 0, "還沒收好不查後台");
        std::fs::write(rig.dir.path().join("sealed"), "").unwrap();
        rig.wake.notify_one();
        until("接受別台", || rig.backend.count("term_view_accept") == 1).await;
        rig.task.abort();
    }

    #[tokio::test]
    async fn 本機不允許遠端開視窗_一次後台都不查() {
        let (_dd, d) = d_key();
        let rig = start(vec![vec![request(&d, Scope::View)]], |_| true);
        crate::settings::account_security::put(rig.dir.path(), "remote_launch", false).unwrap();
        rig.wake.notify_one();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(rig.backend.count("term_view_pending"), 0, "授權第一道：關著就連待處理都不查");
        assert!(rig.backend.seen.lock().unwrap().is_empty());
        crate::settings::account_security::put(rig.dir.path(), "remote_launch", true).unwrap();
        rig.wake.notify_one();
        until("打開後查了", || rig.backend.count("term_view_pending") == 1 && rig.backend.count("term_view_accept") == 1).await;
        rig.task.abort();
    }

    #[tokio::test]
    async fn 不允許移動設備_手機來的請求回_mobile_off() {
        let (_dd, d) = d_key();
        let mut row = request(&d, Scope::View);
        row["from_platform"] = json!("android");
        let rig = start(vec![vec![row]], |_| true);
        crate::settings::account_security::put(rig.dir.path(), "mobile_view", false).unwrap();
        rig.wake.notify_one();
        until("回報拒絕", || rig.backend.count("term_view_stop") == 1).await;
        assert_eq!(rig.backend.bodies("term_view_stop")[0], json!({ "id": ID, "reason": view_stream::MOBILE_OFF }));
        assert_eq!(rig.backend.count("term_view_accept"), 0);
        assert!(rig.host.ports.lock().unwrap().is_empty(), "拒絕的不起 run_t");
        assert_eq!(rig.backend.count("device_key_alert"), 0, "沒開始看，不寄通知");
        assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=rejected") && l.contains("reason=mobile_off")), "{:?}", rig.host.logs.lock().unwrap());
        rig.task.abort();
    }

    #[tokio::test]
    async fn 這台時間不準_7415_回報是時間_舊後台不認得就退回_rejected() {
        let (_dd, d) = d_key();
        for (off, old) in [(660, false), (-30, false), (660, true)] {
            let rig = start_on(FakeBackend::start_refusing(vec![vec![request_until(&d, Scope::View, ID, off)]], old.then_some("clock_off")), |_| true);
            rig.wake.notify_one();
            let want = if old { vec!["clock_off", "rejected"] } else { vec!["clock_off"] };
            until("回報拒絕", || rig.backend.count("term_view_stop") >= want.len()).await;
            tokio::time::sleep(Duration::from_millis(100)).await;
            let got: Vec<String> = rig.backend.bodies("term_view_stop").iter().map(|b| b["reason"].as_str().unwrap().to_string()).collect();
            assert_eq!(got, want, "{off}");
            assert_eq!(rig.backend.count("term_view_accept"), 0);
            assert_eq!(rig.backend.count("device_key_alert"), 0);
            assert!(rig.host.logs.lock().unwrap().iter().any(|l| l.contains("result=rejected") && l.contains("reason=clock_off")));
            rig.task.abort();
        }
    }

    #[tokio::test]
    async fn 換公鑰_first_changed_各發一次_相同公鑰不再發() {
        let (_d1, a) = d_key();
        let (_d2, b) = d_key();
        let ids = ["11111111-2222-3333-4444-000000000001", "11111111-2222-3333-4444-000000000002", "11111111-2222-3333-4444-000000000003"];
        let rig = start(vec![vec![request_with(&a, Scope::View, ids[0])], vec![request_with(&b, Scope::View, ids[1])], vec![request_with(&a, Scope::View, ids[2])]], |_| true);
        let kinds = |rig: &Rig| rig.backend.bodies("device_key_alert").iter().map(|b| b["kind"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
        rig.wake.notify_one();
        until("第一筆處理完", || rig.backend.count("term_view_stop") == 1).await;
        assert_eq!(kinds(&rig), vec!["first"]);
        // 同一台換了一把不同的公鑰：拒絕並通知 changed
        rig.wake.notify_one();
        until("第二筆處理完", || rig.backend.count("term_view_stop") == 2).await;
        assert_eq!(kinds(&rig), vec!["first", "changed"]);
        assert_eq!(rig.backend.bodies("term_view_stop")[1]["reason"], "rejected");
        assert_eq!(rig.backend.count("term_view_accept"), 1, "換公鑰的不接受");
        // 回到原本記住的公鑰：不再發任何通知
        rig.wake.notify_one();
        until("第三筆處理完", || rig.backend.count("term_view_stop") == 3).await;
        assert_eq!(kinds(&rig), vec!["first", "changed"], "相同公鑰不再發");
        assert_eq!(rig.backend.count("term_view_accept"), 2);
        rig.task.abort();
    }

    #[tokio::test]
    async fn 帶本人證明的請求_換公鑰照收_只有第一次見到發_first() {
        let (_d1, a) = d_key();
        let (_d2, b) = d_key();
        let signed = |k: &device_id::DeviceKey, id: &str| {
            let mut r = request_with(k, Scope::View, id);
            r["from_signed"] = json!(true);
            r
        };
        let ids = ["11111111-2222-3333-4444-000000000001", "11111111-2222-3333-4444-000000000002", "11111111-2222-3333-4444-000000000003"];
        let rig = start(vec![vec![signed(&a, ids[0])], vec![signed(&b, ids[1])], vec![request_with(&a, Scope::View, ids[2])]], |_| true);
        let kinds = |rig: &Rig| rig.backend.bodies("device_key_alert").iter().map(|b| b["kind"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
        rig.wake.notify_one();
        until("第一筆處理完", || rig.backend.count("term_view_stop") == 1).await;
        assert_eq!(kinds(&rig), vec!["first"]);
        rig.wake.notify_one();
        until("第二筆處理完", || rig.backend.count("term_view_stop") == 2).await;
        assert_eq!((rig.backend.count("term_view_accept"), kinds(&rig)), (2, vec!["first".to_string()]));
        rig.wake.notify_one();
        until("第三筆處理完", || rig.backend.count("term_view_stop") == 3).await;
        assert_eq!((rig.backend.count("term_view_accept"), kinds(&rig)), (2, vec!["first".to_string(), "changed".to_string()]));
        let known = device_id::live::known(rig.dir.path()).unwrap();
        assert!(known.peer("d").is_some_and(|p| p.signed && p.sign_pub == b.public_b64()));
        rig.task.abort();
    }

    #[tokio::test]
    async fn _4072_帶本人證明但簽章驗不過_公鑰不寫進紀錄() {
        let (_d1, a) = d_key();
        let (_d2, b) = d_key();
        let mut row = request(&a, Scope::View);
        row["from_signed"] = json!(true);
        row["from_pub"] = json!(b.public_b64());
        let rig = start(vec![vec![row]], |_| true);
        rig.wake.notify_one();
        until("回報拒絕", || rig.backend.count("term_view_stop") == 1).await;
        assert!(device_id::live::known(rig.dir.path()).unwrap().peer("d").is_none());
        assert_eq!(rig.backend.count("device_key_alert") + rig.backend.count("term_view_accept"), 0);
        rig.task.abort();
    }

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

    #[tokio::test]
    async fn 手機請求_mobile_旗標一路傳到_port() {
        let (_dd, a) = d_key();
        let mut phone = request_with(&a, Scope::View, "11111111-2222-3333-4444-000000000001");
        phone["from_platform"] = json!("android");
        let desktop = request_with(&a, Scope::View, "11111111-2222-3333-4444-000000000002");
        let rig = start(vec![vec![phone, desktop]], |_| true);
        rig.wake.notify_one();
        until("兩個 port 都組了", || rig.host.port_mobile.lock().unwrap().len() == 2).await;
        assert_eq!(*rig.host.port_mobile.lock().unwrap(), vec![true, false], "手機是 true、電腦是 false");
        rig.task.abort();
    }

    /// 接線守門（至多一支）：桌面的 start_view_poller 只剩接口，主體走 view_poll，能不能被看用 device_id::can_be_viewed_here
    #[test]
    fn 守門_桌面輪詢走共用主體_不另寫一份() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        let f = lib.split("fn start_view_poller(").nth(1).expect("有 start_view_poller").split("\n}\n").next().unwrap();
        assert!(f.contains("view_poll::run_view_poller(") && f.contains("device_id::can_be_viewed_here"), "桌面輪詢要走共用主體，並傳入能不能被看的判斷");
        assert!(!f.contains("view_wake::wait_next") && !f.contains("accept_request_with") && !f.contains("input_allowed"), "桌面端不能再自己寫一份輪詢");
    }
}
