//! 看別台電腦的畫面，看的那台（D）的共用核心：電腦版與手機版的 tauri 命令都呼叫這裡。
//!
//! - [`begin`]：用設備金鑰簽、向後台發起、比對那台的設備公鑰（TOFU，換了就不開始並通知本人）。電腦版與手機版共用。
//! - [`start_view`]：手機用的入口。看畫面或打字（#1378）；要打字，那台的指紋要先在手機上確認過，那台也照電腦的規則問那邊的人。
//! - [`spawn_view`]：手機的收幀迴圈（電腦版另有自己的迴圈）。每 15 秒回報、不簽章。看畫面只收不送；
//!   打字的工作階段在對方接受、驗過簽章之後才登記送出端（`view_d_input`），送字與補送都在那裡，這個檔不送。
//! - 後端（權杖、設備金鑰、後台、認得的電腦）與畫面（送畫面、送結束）都用 trait 注入，所以單元測試不用網路也不用視窗。
//! - 紀錄只有長度和次數，沒有畫面內容。
use crate::device_id::{DeviceKey, KnownPeers, Tofu};
use crate::view_frame::Frame;
use crate::view_handshake::{self, Eph, Scope, Session};
use crate::view_log;
use crate::view_d_input::RemoteInputs;
use crate::view_remote::{self, RemoteViews, Want};
use serde_json::{json, Value};
use std::future::Future;
use std::sync::Arc;

/// 手機要在那台電腦打字，要先確認過它的指紋。寫清楚去哪裡確認：手機「設定」分頁的「設備」，該台電腦的「詳情」（0.2.18 設備頁整併後的位置，node 測試鎖住）
pub const INPUT_NEEDS_CONFIRM: &str = "先在「設定 → 設備」打開這台電腦的「詳情」，確認它的指紋，才能在它的終端打字";
/// 回報連續失敗超過這麼久就放棄（和電腦版 view_stream 同值，測試鎖住）
pub const LOST_AFTER_MS: u64 = 90_000;
/// 畫面事件名（電腦版與手機版相同，前端 remoteViewApi.listen 聽這兩個）
pub const FRAME_EVENT: &str = "term-view-remote-frame";
pub const END_EVENT: &str = "term-view-remote-end";

pub trait ViewBackend: Send + Sync + 'static {
    fn token(&self) -> impl Future<Output = Result<String, String>> + Send;
    fn key(&self) -> impl Future<Output = Result<DeviceKey, String>> + Send;
    fn api(&self, action: &str, body: Value, token: &str) -> impl Future<Output = Result<Value, String>> + Send;
    fn known(&self) -> Result<KnownPeers, String>;
    fn see(&self, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<Tofu, String>;
    fn trust_signed(&self, node: &str, label: &str, sign_pub: &str);
    fn alert(&self, peer: &str, kind: &str, sign_pub: &str) -> impl Future<Output = ()> + Send;
    fn block(&self, _node: &str, _sign_pub: &str) {}
    fn log(&self, _line: String) {}
}

/// 畫面那邊：收到的畫面與結束交給誰
pub trait ViewSink: Send + Sync + 'static {
    fn emit(&self, event: &'static str, payload: Value);
    fn log(&self, line: String);
}

/// 要看的那台：節點、名字、設備公鑰，和本機記住的比過的結果
#[derive(Debug, Clone)]
pub struct Target {
    pub node: String,
    pub name: String,
    pub sign_pub: String,
    /// 這台自己的設備公鑰雜湊前 6 碼（握手紀錄用，#1700；不是公鑰本身）
    pub own: String,
    pub tofu: Tofu,
    /// 本人在手機上確認過這把公鑰的指紋（只有記住的同一把才算；第一次看到的一律是 false）
    pub confirmed: bool,
}

/// 發起成功後的資料
pub struct Begun {
    pub id: String,
    pub session: Session,
    pub eph: Eph,
    pub topic: String,
    pub target: Target,
}

pub(crate) use crate::auth_notice::iso_secs;

/// 前端傳來的機器名：去掉控制字元、最多 64 字
pub fn clean_machine(machine: Option<String>) -> String {
    machine.unwrap_or_default().chars().filter(|c| !c.is_control()).take(64).collect()
}

/// 看畫面或打字。沒帶是看畫面；其他字一律不收
pub fn parse_scope(raw: Option<&str>) -> Result<Scope, String> {
    match raw {
        None => Ok(Scope::View),
        Some(x) => Scope::parse(x).ok_or_else(|| "不認得的範圍".to_string()),
    }
}

async fn report_ended<B: ViewBackend>(b: &B, id: &str, token: &str) {
    let _ = b.api("term_view_report", json!({ "id": id, "state": "ended" }), token).await;
}

/// 發起一次觀看。失敗時不留下登記的觀看；回（觀看編號、握手資料、頻道名、那台的資料）
#[allow(clippy::too_many_arguments)]
pub async fn begin<B: ViewBackend>(b: &B, views: &RemoteViews, inputs: &RemoteInputs, me_node: &str, to_node: String, partner: String, machine: String, scope: Scope, now_ms: u64) -> Result<Begun, String> {
    begin_on(b, views, inputs, me_node, to_node, partner, machine, scope, now_ms, false).await
}

/// 電腦版與手機版共用的發起；phone 為 true 時，金鑰變了給手機用的說法（帶新指紋），要打字還得先確認過指紋。
/// 打字在登記觀看的同時占一個打字的位子（[`RemoteInputs::reserve`]，滿了就不發起）；之後任何一步失敗都放掉觀看與位子
#[allow(clippy::too_many_arguments)]
async fn begin_on<B: ViewBackend>(b: &B, views: &RemoteViews, inputs: &RemoteInputs, me_node: &str, to_node: String, partner: String, machine: String, scope: Scope, now_ms: u64, phone: bool) -> Result<Begun, String> {
    // 手機要打字：那台的指紋還沒在手機上確認過就先擋，連後台都不打（那台不會收到請求）；拿到那台的公鑰後下面再比一次
    if phone && scope == Scope::Input && !crate::device_id::phone_input_allowed(b.known()?.peer(&to_node)) {
        return Err(INPUT_NEEDS_CONFIRM.into());
    }
    let token = b.token().await?;
    let key = b.key().await?;
    let id = view_remote::new_session_id()?;
    let now_s = (now_ms / 1000) as i64;
    let s = view_remote::session(&id, me_node, &to_node, &partner, scope, now_s);
    views.add(&id)?;
    // 失敗時放掉這次登記的觀看與打字的位子
    let release = || {
        views.remove(&id);
        inputs.remove(&id);
    };
    if scope == Scope::Input {
        if let Err(e) = inputs.reserve(&id) {
            views.remove(&id);
            return Err(e);
        }
    }
    let (eph, d_sig) = match view_handshake::d_start(&key, &s, now_s) {
        Ok(v) => v,
        Err(e) => {
            release();
            return Err(e);
        }
    };
    let body = json!({ "id": id, "to_node": to_node, "window_name": partner, "d_eph_pub": eph.public_b64(), "d_sig": d_sig, "expires_at": iso_secs(s.expires_s * 1000), "scope": scope.as_str() });
    let started = b.api("term_view_start", body, &token).await;
    let refused = started.as_ref().err().cloned().unwrap_or_default();
    let started = started.ok();
    let field = |k: &str| started.as_ref().and_then(|v| v.get(k).and_then(Value::as_str).map(str::to_string));
    let (Some(topic), Some(to_pub)) = (field("topic"), field("to_pub")) else {
        release();
        b.log(format!("remote-view start refused scope={} {refused}", scope.as_str()));
        return Err(view_remote::start_error_text(&refused, scope).into());
    };
    if started.as_ref().and_then(|v| v.get("to_signed")).and_then(Value::as_bool) == Some(true) {
        b.trust_signed(&to_node, &machine, &to_pub);
    }
    let (tofu, confirmed, remembered) = match b.known() {
        Ok(k) => {
            let t = k.check(&to_node, &to_pub);
            let remembered = k.peer(&to_node).map(|p| (p.name.clone(), p.sign_pub.clone(), p.confirmed_at.is_some()));
            // 確認只算在記住的同一把公鑰上：不是 Same 一律當沒確認
            (t, t == Tofu::Same && crate::device_id::phone_input_allowed(k.peer(&to_node)), remembered)
        }
        Err(e) => {
            release();
            report_ended(b, &id, &token).await;
            return Err(e);
        }
    };
    // 握手紀錄（#1700）：看的一端在拿到那台公鑰、比過 TOFU 之後記一行（換了公鑰就是被這一端擋下）
    let own_pub = key.public_b64();
    b.log(view_log::line(view_log::Side::Viewer, &id, scope, &own_pub, &to_pub, Some(tofu), if tofu == Tofu::Changed { "rejected" } else { "started" }, if tofu == Tofu::Changed { "key_changed" } else { "-" }));
    if tofu == Tofu::Changed {
        release();
        report_ended(b, &id, &token).await;
        b.block(&to_node, &to_pub);
        b.alert(&to_node, "changed", &to_pub).await;
        let msg = if phone {
            let (local_name, old_pub, was_confirmed) = remembered.unwrap_or_default();
            // 原本那把還沒確認過：不顯示它的指紋（確認時要從選項選出它，不能先給網頁看到）
            let old_fp = was_confirmed.then(|| crate::device_id::fp_grouped(&old_pub));
            view_remote::phone_key_changed_text(&clean_machine(Some(local_name)), old_fp.as_deref(), &crate::device_id::fp_grouped(&to_pub))
        } else {
            view_remote::TARGET_KEY_CHANGED.to_string()
        };
        return Err(msg);
    }
    // 手機要打字得先確認過那台的指紋，而且確認的就是這次後台給的這把公鑰（Same）
    if phone && scope == Scope::Input && !confirmed {
        b.log(view_log::line(view_log::Side::Viewer, &id, scope, &own_pub, &to_pub, Some(tofu), "rejected", "input_needs_confirm"));
        release();
        report_ended(b, &id, &token).await;
        return Err(INPUT_NEEDS_CONFIRM.into());
    }
    Ok(Begun { id, session: s, eph, topic, target: Target { node: to_node, name: machine, sign_pub: to_pub, own: view_log::hash6(&own_pub), tofu, confirmed } })
}

/// 手機的入口：看畫面或打字（#1378）。打字要先確認過那台的指紋；那台照電腦的規則問那邊的人（允許移動設備關著就拒絕）
#[allow(clippy::too_many_arguments)]
pub async fn start_view<B: ViewBackend>(b: &B, views: &RemoteViews, inputs: &RemoteInputs, me_node: &str, to_node: String, partner: String, machine: Option<String>, scope: Option<&str>, now_ms: u64) -> Result<Begun, String> {
    let scope = parse_scope(scope)?;
    begin_on(b, views, inputs, me_node, to_node, partner, clean_machine(machine), scope, now_ms, true).await
}

/// 本人把觀看畫面藏起來（暫停）或叫出來（繼續）
pub fn set_paused(views: &RemoteViews, id: &str, paused: bool) {
    views.set(id, if paused { Want::Paused } else { Want::Watching });
}

/// 本人按「結束」
pub fn stop(views: &RemoteViews, id: &str) {
    views.set(id, Want::Ended);
}

pub fn frame_payload(id: &str, f: &Frame) -> Value {
    let mut v = json!({ "id": id, "text": f.text, "meta": { "cursor_x": f.cursor_x, "cursor_y": f.cursor_y, "cols": f.cols, "rows": f.rows } });
    if let Some(n) = f.keys_dropped {
        v["meta"]["keys_dropped"] = json!(n);
    }
    v
}

pub fn started_json(id: &str, expires_s: i64, scope: Scope) -> Value {
    json!({ "id": id, "expires_s": expires_s, "scope": scope.as_str() })
}

/// 手機看畫面開始後回給畫面的資料：多帶有沒有確認過、那台的節點。**不帶指紋**：
/// 沒確認過的電腦，畫面不能知道它的指紋（確認靠四選一，答案只在 Rust）
pub fn started_view_json(begun: &Begun) -> Value {
    let mut v = started_json(&begun.id, begun.session.expires_s, begun.session.scope);
    v["confirmed"] = json!(begun.target.confirmed);
    v["node"] = json!(begun.target.node);
    v
}

/// 手機的背景：每 15 秒回報一次（不簽章、不確認本人）；拿到對方的公鑰就導出金鑰、開頻道；結束就收掉、告訴畫面。
/// 收到的畫面經 view_remote::receive（解密、擋重放、再過濾）才交給畫面。看畫面只收不送；
/// 打字的工作階段在對方接受、驗過簽章、導出送字的金鑰之後才登記送出端（[`crate::view_d_input::RemoteInputs`]），結束時收掉
pub fn spawn_view<B: ViewBackend, S: ViewSink>(b: Arc<B>, sink: Arc<S>, views: Arc<RemoteViews>, inputs: Arc<RemoteInputs>, url: String, begun: Begun) {
    crate::rt::spawn(run_view(b, sink, views, inputs, url, begun));
}

async fn run_view<B: ViewBackend, S: ViewSink>(b: Arc<B>, sink: Arc<S>, views: Arc<RemoteViews>, inputs: Arc<RemoteInputs>, url: String, begun: Begun) {
    let Begun { id, session: s, eph, topic, target } = begun;
    let mut eph = Some(eph);
    let mut stop_tx: Option<tokio::sync::oneshot::Sender<()>> = None;
    let frames_seen = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let mut failed_since: Option<u64> = None;
    let mut shaken = false;   // 握手走完（驗章過、記得住）：握手紀錄用（#1700）
    let mut why: &str = "";   // 握手停在哪一步的原因代號（結束原因同是 rejected／failed 時分得出來）
    let began_ms = crate::auth::now_ms();
    let reason = loop {
        let want = views.want(&id);
        let token = b.token().await;
        let rep = match &token {
            Ok(t) => b.api("term_view_report", json!({ "id": id, "state": want.report_state() }), t).await,
            Err(e) => Err(e.clone()),
        };
        if want == Want::Ended {
            break "viewer_ended".to_string();
        }
        let now_ms = crate::auth::now_ms();
        match rep {
            Ok(v) => {
                failed_since = None;
                match view_remote::step_of(&v) {
                    view_remote::Step::Ended(r) => break r,
                    view_remote::Step::Accepted { t_eph, t_sig } if eph.is_some() => {
                        let Some(e) = eph.take() else { break "failed".to_string() };
                        let now_s = (now_ms / 1000) as i64;
                        // 打字：同一次握手另外導出送字的金鑰（只有打字的工作階段才有送出端）。走到這裡表示那台已經接受（那邊的人按過允許或符合免問）
                        let (mut rx, outbox) = match s.scope {
                            Scope::View => match view_remote::finish(&target.sign_pub, e, &s, &t_eph, &t_sig, now_s) {
                                Ok(rx) => (rx, None),
                                Err(_) => {
                                    why = "t_sig_invalid";
                                    break "rejected".to_string();
                                }
                            },
                            Scope::Input => match crate::view_input::d_finish(&target.sign_pub, e, &s, &t_eph, &t_sig, now_s) {
                                Ok((rx, ob)) => (rx, Some(Arc::new(std::sync::Mutex::new(ob)))),
                                Err(_) => {
                                    why = "t_sig_invalid";
                                    break "rejected".to_string();
                                }
                            },
                        };
                        // 第一次看到這台：T 的簽章驗過才記住（first 通知只有 T 寄）；記不住就不看
                        if target.tofu == Tofu::New && !matches!(b.see(&target.node, &target.name, &target.sign_pub, now_ms), Ok(Tofu::New | Tofu::Same)) {
                            why = "see_failed";
                            break "failed".to_string();
                        }
                        shaken = true;
                        sink.log(format!("{} info [ASN] {}", iso_secs(crate::auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), "accepted", "-")));
                        let (tx, stop) = tokio::sync::oneshot::channel::<()>();
                        stop_tx = Some(tx);
                        // 打字才有送出端（要回條）；看畫面只收不送
                        let send = outbox.as_ref().map(|ob| {
                            let (otx, orx) = tokio::sync::mpsc::channel::<crate::bell::Outbound>(16);
                            inputs.add(&id, ob.clone(), otx);
                            crate::rt::spawn(crate::view_d_input::resend_loop(views.clone(), inputs.clone(), id.clone()));
                            orx
                        });
                        let ack_to = outbox.clone();
                        let (sink2, views2, id2, seen) = (sink.clone(), views.clone(), id.clone(), frames_seen.clone());
                        crate::rt::spawn(crate::bell::run_channel(url.clone(), topic.clone(), send.is_some(), send, async move { let _ = stop.await; }, move |ev| {
                            let crate::bell::Event::Broadcast { event, payload } = ev else { return };
                            // 那台先說它結束了（#2518）：記下原因讓回報迴圈馬上收，畫面講白話，不用等下一次回報
                            if let Some(code) = view_remote::receive_end(&mut rx, event, payload) {
                                views2.set_end(&id2, &code);
                                return;
                            }
                            let Some(w) = view_remote::frame_wire(event, payload) else { return };
                            match view_remote::receive(&mut rx, &w) {
                                view_remote::Show::Frame(f) => {
                                    seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                    // 打字：那台已經交給窗格到第幾號，之前的不用再補送
                                    if let (Some(ob), Some(a)) = (&ack_to, f.ack) {
                                        ob.lock().unwrap_or_else(|e| e.into_inner()).ack(a);
                                    }
                                    if views2.want(&id2) == Want::Watching {
                                        sink2.emit(FRAME_EVENT, frame_payload(&id2, &f));
                                    }
                                }
                                view_remote::Show::Skip => {}
                                view_remote::Show::End => views2.set(&id2, Want::Ended),
                            }
                        }));
                    }
                    _ => {}
                }
            }
            Err(_) => {
                let since = *failed_since.get_or_insert(now_ms);
                if now_ms.saturating_sub(since) > LOST_AFTER_MS {
                    break "failed".to_string();
                }
            }
        }
        if s.scope == Scope::View && view_remote::accept_timed_out(eph.is_none(), now_ms.saturating_sub(began_ms) / 1000) {
            break "no_response".to_string();
        }
        if (now_ms / 1000) as i64 >= s.expires_s {
            break "expired".to_string();
        }
        // 等下一次回報；本人按結束或藏起來時早一點回報
        let before = views.want(&id);
        let wait_s = view_remote::report_wait_s(eph.is_none(), crate::auth::now_ms().saturating_sub(began_ms) / 1000);
        for _ in 0..wait_s {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            if views.want(&id) != before {
                break;
            }
        }
    };
    // 先收掉打字（之後送字一律不收），再回報後台；打字的送出端停掉時是網路不穩：最後幾個字可能沒送到，要說清楚
    let stalled = inputs.remove(&id);
    if reason != "viewer_ended" {
        // 對方先結束、到期或出錯：照樣告訴後台這邊結束了（失敗也沒關係，後台到期會清）
        if let Ok(t) = b.token().await {
            report_ended(b.as_ref(), &id, &t).await;
        }
    }
    drop(stop_tx.take());
    let frames = frames_seen.load(std::sync::atomic::Ordering::Relaxed);
    let peer_end = views.take_end(&id);
    views.remove(&id);
    // 那台自己說的結束原因，比後台籠統的「failed」準；打字網路不穩另有說法
    let reason = if stalled { "input_stalled".to_string() } else { peer_end.unwrap_or(reason) };
    sink.emit(END_EVENT, json!({ "id": id, "text": view_remote::end_text(&reason) }));
    sink.log(format!("{} info [ASN] remote-view end reason={reason} frames={frames}", iso_secs(crate::auth::now_ms() as i64)));
    // 握手沒走完就結束：兩端的原因都在這一行（被拒絕、到期、本人取消、失敗），沒有另一行的話看不出握手停在哪
    if !shaken {
        let result = if reason == "viewer_ended" { "cancelled" } else { "rejected" };
        let end_reason = if why.is_empty() { reason.as_str() } else { why };
        sink.log(format!("{} info [ASN] {}", iso_secs(crate::auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), result, end_reason)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// 不加密的保護層（測試用）
    struct Plain;
    impl crate::auth::Protector for Plain {
        fn protect(&self, p: &[u8]) -> Result<Vec<u8>, String> {
            Ok(p.to_vec())
        }
        fn unprotect(&self, s: &[u8]) -> Result<Vec<u8>, String> {
            Ok(s.to_vec())
        }
    }

    /// 假後端：記下打了哪些動作，後台回什麼由測試決定
    struct Fake {
        dir: tempfile::TempDir,
        started: Option<Value>,
        start_err: &'static str,
        known: KnownPeers,
        calls: Mutex<Vec<(String, Value)>>,
        alerts: Mutex<Vec<(String, String)>>,
        logs: Mutex<Vec<String>>,
        trusted: Mutex<Vec<(String, String)>>,
    }

    impl Fake {
        fn new(started: Option<Value>, known: KnownPeers) -> Fake {
            Fake { dir: tempfile::tempdir().unwrap(), started, start_err: "壞了", known, calls: Mutex::new(vec![]), alerts: Mutex::new(vec![]), logs: Mutex::new(vec![]), trusted: Mutex::new(vec![]) }
        }
        fn actions(&self) -> Vec<String> {
            self.calls.lock().unwrap().iter().map(|c| c.0.clone()).collect()
        }
    }

    impl ViewBackend for Fake {
        fn token(&self) -> impl Future<Output = Result<String, String>> + Send {
            async { Ok("tok".to_string()) }
        }
        fn key(&self) -> impl Future<Output = Result<DeviceKey, String>> + Send {
            let r = crate::device_id::load_or_create(self.dir.path(), &Plain);
            async move { r }
        }
        fn api(&self, action: &str, body: Value, _token: &str) -> impl Future<Output = Result<Value, String>> + Send {
            self.calls.lock().unwrap().push((action.to_string(), body));
            let out = if action == "term_view_start" { self.started.clone().ok_or_else(|| self.start_err.to_string()) } else { Ok(json!({})) };
            async move { out }
        }
        fn known(&self) -> Result<KnownPeers, String> {
            let mut k = self.known.clone();
            for (node, sign_pub) in self.trusted.lock().unwrap().iter() {
                k.accept_signed(node, "", sign_pub, NOW);
            }
            Ok(k)
        }
        fn see(&self, _: &str, _: &str, _: &str, _: u64) -> Result<Tofu, String> {
            Ok(Tofu::New)
        }
        fn trust_signed(&self, node: &str, _name: &str, sign_pub: &str) {
            self.trusted.lock().unwrap().push((node.to_string(), sign_pub.to_string()));
        }
        fn alert(&self, peer: &str, kind: &str, _sign_pub: &str) -> impl Future<Output = ()> + Send {
            self.alerts.lock().unwrap().push((peer.to_string(), kind.to_string()));
            async {}
        }
        fn log(&self, line: String) {
            self.logs.lock().unwrap().push(line);
        }
    }

    fn run<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    fn known_with(node: &str, pubk: &str) -> KnownPeers {
        let mut k = KnownPeers::default();
        k.remember(node, "工作機", pubk, 1).unwrap();
        k
    }

    const NOW: u64 = 1_800_000_000_000;

    #[test]
    fn 發起成功_登記觀看_回頻道和那台的資料() {
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), KnownPeers::default());
        let v = RemoteViews::default();
        let got = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), Some("工作\n機".into()), None, NOW)).unwrap();
        assert_eq!(got.topic, "t1");
        assert_eq!(got.session.scope, Scope::View);
        assert_eq!((got.target.node.as_str(), got.target.name.as_str(), got.target.tofu), ("pc", "工作機", Tofu::New), "控制字元被去掉、第一次看到");
        assert_eq!(v.want(&got.id), Want::Watching);
        assert_eq!(b.actions(), vec!["term_view_start"]);
        let body = b.calls.lock().unwrap()[0].1.clone();
        assert_eq!(body["scope"], "view");
        assert_eq!(body["to_node"], "pc");
    }

    #[test]
    fn 握手紀錄_看的一端記一行_雜湊前六碼_tofu_範圍_換金鑰記拒絕與原因_不含完整公鑰_1700() {
        let own = |b: &Fake| crate::view_log::hash6(&run(b.key()).unwrap().public_b64());
        // 第一次看到（New）：started
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "PEER_PUB_NEW_AAAA" })), KnownPeers::default());
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        let logs = b.logs.lock().unwrap().clone();
        assert_eq!(logs.len(), 1, "{logs:?}");
        assert!(logs[0].starts_with("view-handshake side=viewer ") && logs[0].contains("scope=view") && logs[0].contains("tofu=New") && logs[0].contains("result=started"), "{}", logs[0]);
        assert!(logs[0].contains(&format!("me={}", own(&b))) && logs[0].contains(&format!("peer={}", crate::view_log::hash6("PEER_PUB_NEW_AAAA"))), "{}", logs[0]);
        assert_eq!(got.target.own, own(&b), "Target 帶自己的雜湊前 6 碼（結束那行用）");
        assert!(!logs[0].contains("PEER_PUB_NEW_AAAA") && !logs[0].contains(&run(b.key()).unwrap().public_b64()), "完整公鑰不能進 log");
        // 同一把（Same）
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), known_with("pc", "same"));
        run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert!(b.logs.lock().unwrap()[0].contains("tofu=Same"));
        // 換了金鑰（Changed）：被這一端擋下，記拒絕與原因
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "new-key" })), known_with("pc", "old-key"));
        assert!(run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).is_err());
        let l = b.logs.lock().unwrap().clone();
        assert_eq!(l.len(), 1);
        assert!(l[0].contains("tofu=Changed") && l[0].contains("result=rejected") && l[0].contains("reason=key_changed"), "{}", l[0]);
        assert!(!l[0].contains("old-key") && !l[0].contains("new-key"), "{}", l[0]);
        // 手機要打字但那台指紋還沒確認：發到後台以前就擋，不算握手
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), known_with("pc", "same"));
        let r = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW));
        assert!(r.is_err());
        assert!(b.logs.lock().unwrap().is_empty(), "還沒發到後台、沒有握手就沒有握手紀錄");
    }

    #[test]
    fn 那台換金鑰_不開始_通知本人_回報結束_不留登記() {
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "new-key" })), known_with("pc", "old-key"));
        let v = RemoteViews::default();
        // 後台這次給的名字不能出現在說明裡：只用這支手機自己記住的「工作機」
        let err = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), Some("後台給的名字".into()), None, NOW)).err().unwrap();
        let (old_fp, new_fp) = (crate::device_id::fp_grouped("old-key"), crate::device_id::fp_grouped("new-key"));
        assert!(err.contains(&new_fp), "手機看到的話帶新的完整指紋（分組）：{err}");
        assert!(!err.contains(&old_fp), "原本那把還沒確認過：不顯示它的指紋：{err}");
        assert!(err.contains("「設備」裡那台的「詳情」按「重新認這台」"), "{err}");
        assert!(err.contains("「工作機」") && !err.contains("後台給的名字"), "名字用本機記住的：{err}");
        assert_eq!(err, view_remote::phone_key_changed_text("工作機", None, &new_fp));
        assert!(view_remote::phone_key_changed_text("", None, &new_fp).starts_with("這台電腦的金鑰"), "本機沒記名字就寫這台電腦");
        // 原本那把確認過：才帶原本的指紋
        let mut k = known_with("pc", "old-key");
        assert!(k.confirm("pc", &crate::device_id::fingerprint("old-key"), NOW));
        let b2 = Fake::new(Some(json!({ "topic": "t1", "to_pub": "new-key" })), k);
        let err2 = run(start_view(&b2, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).err().unwrap();
        assert!(err2.contains(&old_fp) && err2.contains(&new_fp), "{err2}");
        assert_eq!(b.alerts.lock().unwrap().clone(), vec![("pc".to_string(), "changed".to_string())]);
        assert_eq!(b.actions(), vec!["term_view_start", "term_view_report"]);
        let sent_id = b.calls.lock().unwrap()[0].1["id"].as_str().unwrap().to_string();
        assert_eq!(v.want(&sent_id), Want::Ended, "登記已經拿掉");
        for _ in 0..view_remote::MAX_OPEN {
            v.add(&format!("x{}", sent_id.len())).ok();
        }
    }

    #[test]
    fn 同一把金鑰照常看() {
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), known_with("pc", "same"));
        let v = RemoteViews::default();
        let got = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert_eq!(got.target.tofu, Tofu::Same);
        assert!(!got.target.confirmed, "記住了但沒確認過");
    }

    #[test]
    fn 手機的開始資料_帶有沒有確認_不帶指紋_確認只算記住的同一把() {
        let fp = crate::device_id::fingerprint("same");
        let mut k = known_with("pc", "same");
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), k.clone());
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), Some("工作機".into()), None, NOW)).unwrap();
        let j = started_view_json(&got);
        assert_eq!((j["confirmed"].clone(), j["node"].clone()), (json!(false), json!("pc")));
        assert!(j.get("fp").is_none() && j.get("fp8").is_none(), "不帶指紋：{j}");
        assert!(!j.to_string().contains(&fp));
        assert!(k.confirm("pc", &fp, NOW));
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), k.clone());
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert!(got.target.confirmed && started_view_json(&got)["confirmed"] == json!(true));
        // 第一次看到的：還沒記住，一定是沒確認
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "same" })), KnownPeers::default());
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert_eq!((got.target.tofu, got.target.confirmed), (Tofu::New, false));
        let j = started_view_json(&got);
        assert!(j.get("fp").is_none() && j.get("fp8").is_none() && !j.to_string().contains(&fp), "{j}");
    }

    #[test]
    fn 第一次看到的電腦_記住是沒確認的() {
        let mut k = KnownPeers::default();
        k.remember("pc", "工作機", "pk", 5).unwrap();
        assert_eq!(k.peer("pc").unwrap().confirmed_at, None);
        assert!(!crate::device_id::phone_input_allowed(k.peer("pc")));
    }

    #[test]
    fn 手機要求打字_那台指紋沒確認過_連後台都不打() {
        // 沒記住、記住了但沒確認：都擋，那台不會收到請求
        for known in [KnownPeers::default(), known_with("pc", "pk")] {
            let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), known);
            let v = RemoteViews::default();
            let err = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).err().unwrap();
            assert_eq!(err, INPUT_NEEDS_CONFIRM);
            assert!(b.actions().is_empty(), "連後台都不打");
        }
        assert!(INPUT_NEEDS_CONFIRM.contains("「設定 → 設備」打開這台電腦的「詳情」，確認它的指紋"), "寫清楚去哪裡確認");
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), KnownPeers::default());
        assert_eq!(run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("亂寫"), NOW)).err().unwrap(), "不認得的範圍");
        assert_eq!(parse_scope(None).unwrap(), Scope::View);
        assert_eq!(parse_scope(Some("view")).unwrap(), Scope::View);
        assert_eq!(parse_scope(Some("input")).unwrap(), Scope::Input);
    }

    #[test]
    fn 手機要求打字_確認過的同一把才發起_金鑰換了照樣不開始() {
        let mut k = known_with("pc", "pk");
        assert!(k.confirm("pc", &crate::device_id::fingerprint("pk"), NOW));
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), k.clone());
        let v = RemoteViews::default();
        let got = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), Some("工作機".into()), Some("input"), NOW)).unwrap();
        assert_eq!(got.session.scope, Scope::Input);
        assert!(got.target.confirmed);
        assert_eq!(b.calls.lock().unwrap()[0].1["scope"], "input", "範圍簽在握手裡、送給後台");
        assert_eq!(started_view_json(&got)["scope"], "input");
        assert_eq!(v.want(&got.id), Want::Watching);
        // 後台這次給的公鑰和確認過的不同：不開始、通知本人、回報結束
        let b2 = Fake::new(Some(json!({ "topic": "t1", "to_pub": "other" })), k);
        assert!(run(start_view(&b2, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).is_err());
        assert_eq!(b2.actions(), vec!["term_view_start", "term_view_report"]);
        assert_eq!(b2.alerts.lock().unwrap().clone(), vec![("pc".to_string(), "changed".to_string())]);
    }

    #[test]
    fn 打字同時只能一個_發起時占位_失敗會放掉_看畫面不占() {
        let mut k = known_with("pc", "pk");
        assert!(k.confirm("pc", &crate::device_id::fingerprint("pk"), NOW));
        let inputs = RemoteInputs::default();
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), k.clone());
        let got = run(start_view(&b, &RemoteViews::default(), &inputs, "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).unwrap();
        assert_eq!(inputs.count(), 1, "發起成功就占著位子");
        let err = run(start_view(&b, &RemoteViews::default(), &inputs, "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).err().unwrap();
        assert_eq!(err, crate::view_input::TOO_MANY);
        assert_eq!(b.actions(), vec!["term_view_start"], "第二次沒打後台");
        run(start_view(&b, &RemoteViews::default(), &inputs, "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert_eq!(inputs.count(), 1, "看畫面不占打字的位子");
        inputs.remove(&got.id);
        // 失敗的發起放掉位子：後台沒回頻道、那台金鑰換了
        let none = Fake::new(None, k.clone());
        assert!(run(start_view(&none, &RemoteViews::default(), &inputs, "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).is_err());
        assert_eq!(inputs.count(), 0);
        let changed = Fake::new(Some(json!({ "topic": "t1", "to_pub": "other" })), k);
        assert!(run(start_view(&changed, &RemoteViews::default(), &inputs, "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).is_err());
        assert_eq!(inputs.count(), 0);
        // 觀看滿了（登記觀看失敗）也不留位子
        let v = RemoteViews::default();
        for i in 0..view_remote::MAX_OPEN {
            v.add(&format!("x{i}")).unwrap();
        }
        let mut k2 = known_with("pc", "pk");
        assert!(k2.confirm("pc", &crate::device_id::fingerprint("pk"), NOW));
        let b2 = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), k2);
        assert!(run(start_view(&b2, &v, &inputs, "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).is_err());
        assert_eq!(inputs.count(), 0);
    }

    #[test]
    fn 手機看畫面照舊_不用確認指紋() {
        let b = Fake::new(Some(json!({ "topic": "t1", "to_pub": "pk" })), known_with("pc", "pk"));
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("view"), NOW)).unwrap();
        assert_eq!((got.session.scope, got.target.confirmed), (Scope::View, false));
        assert_eq!(b.calls.lock().unwrap()[0].1["scope"], "view");
    }

    #[test]
    fn 帶本人證明的那台_金鑰換了自動認_手機打字不必比指紋_沒帶的照舊擋() {
        let (old, new) = ("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE", "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI");
        let reply = |signed: bool| Some(json!({ "topic": "t1", "to_pub": new, "to_signed": signed }));
        let b = Fake::new(reply(true), known_with("pc", old));
        let got = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).unwrap();
        assert_eq!((got.target.tofu, got.target.confirmed), (Tofu::Same, true));
        assert!(b.alerts.lock().unwrap().is_empty());
        let typed = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some("input"), NOW)).unwrap();
        assert_eq!(typed.session.scope, Scope::Input);
        let plain = Fake::new(reply(false), known_with("pc", old));
        assert!(run(start_view(&plain, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).is_err());
        assert_eq!(plain.alerts.lock().unwrap().clone(), vec![("pc".to_string(), "changed".to_string())]);
        assert!(plain.trusted.lock().unwrap().is_empty());
    }

    #[test]
    fn 後台沒回頻道_發起失敗_不留登記() {
        let b = Fake::new(None, KnownPeers::default());
        let v = RemoteViews::default();
        for _ in 0..(view_remote::MAX_OPEN + 1) {
            assert_eq!(run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).err().unwrap(), "沒有發起成功，請稍後再試", "失敗不佔名額");
        }
    }

    #[test]
    fn 這台時間不準_7415_後台說期限不對_發起失敗要說是時間() {
        let b = Fake { start_err: "term_view_start HTTP 400 clock_off", ..Fake::new(None, KnownPeers::default()) };
        let v = RemoteViews::default();
        for _ in 0..(view_remote::MAX_OPEN + 1) {
            let e = run(start_view(&b, &v, &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, None, NOW)).err().unwrap();
            assert_eq!(e, "這台設備的時間不準，所以看不了。請到系統設定打開「自動設定時間」，再試一次");
        }
    }

    #[test]
    fn 開不起來_8531_後台說的每個原因各說各的_原文寫進紀錄_認不得的才用通用那句() {
        let sql = include_str!("../../../../supabase/migrations/20261107110000_term_views.sql").replace("\r\n", "\n");
        let start = sql.split("function public.asn_relay_term_view_start(").nth(1).unwrap().split("$function$;").next().unwrap();
        let known: std::collections::BTreeSet<&str> = start.split("'error', '").skip(1).map(|x| x.split('\'').next().unwrap()).collect();
        assert_eq!(known.iter().copied().collect::<Vec<_>>(), ["bad_request", "busy", "forbidden", "no_key", "not_found", "rate_limited"], "後台多了代碼就要補一句");
        let unknown = "沒有發起成功，請稍後再試";
        let mut k = known_with("pc", "pk");
        assert!(k.confirm("pc", &crate::device_id::fingerprint("pk"), NOW));
        let say = |err: &'static str, scope: &str| {
            let b = Fake { start_err: err, ..Fake::new(None, k.clone()) };
            let text = run(start_view(&b, &RemoteViews::default(), &RemoteInputs::default(), "phone", "pc".into(), "夥伴".into(), None, Some(scope), NOW)).err().unwrap();
            assert!(b.logs.lock().unwrap().iter().any(|l| l.contains(err)), "{err} 的原文要留在紀錄");
            text
        };
        for (err, scope, want) in [
            ("term_view_start HTTP 409 busy", "input", "另一台設備正在那台電腦打字，請先結束那邊"),
            ("term_view_start HTTP 409 busy", "view", "三個畫面在看那台電腦，請先關掉一個"),
            ("term_view_start HTTP 429 rate_limited", "input", "這一小時開太多次了，請晚一點再試"),
            ("term_view_start HTTP 429 rate_limited", "view", "這一小時開太多次了，請晚一點再試"),
            ("term_view_start HTTP 404 not_found", "input", "找不到那台電腦"),
            ("term_view_start HTTP 400 no_key", "view", "請先在那台打開最新版的 ASN"),
            ("term_view_start HTTP 403 forbidden", "input", "同一個帳號"),
        ] {
            let text = say(err, scope);
            assert!(text.contains(want), "{err} {scope}：{text}");
            assert!(!text.is_empty() && !text.chars().any(|c| c.is_ascii_lowercase()), "不露英文代碼：{text}");
        }
        for err in ["term_view_start HTTP 400 bad_request", "term_view_start HTTP 500 internal", "term_view_start HTTP 503", "term_view_start 連線失敗：busy 之後的字"] {
            assert_eq!(say(err, "view"), unknown, "{err}");
        }
        assert_eq!(view_remote::MAX_OPEN, 3, "上面那句寫了三個");
    }

    #[test]
    fn 暫停_繼續_結束() {
        let v = RemoteViews::default();
        v.add("a").unwrap();
        set_paused(&v, "a", true);
        assert_eq!(v.want("a"), Want::Paused);
        set_paused(&v, "a", false);
        assert_eq!(v.want("a"), Want::Watching);
        stop(&v, "a");
        assert_eq!(v.want("a"), Want::Ended);
        set_paused(&v, "a", false);
        assert_eq!(v.want("a"), Want::Ended, "結束了就是結束了");
    }

    #[test]
    fn 到期時間格式和畫面事件() {
        assert_eq!(iso_secs(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_secs(1_800_000_000_000), crate::quota_core::iso_secs(1_800_000_000_000));
        assert_eq!((FRAME_EVENT, END_EVENT), ("term-view-remote-frame", "term-view-remote-end"));
        let f = Frame { text: "x".into(), cursor_x: 1, cursor_y: 2, cols: 80, rows: 24, ack: None, keys_dropped: None };
        assert_eq!(frame_payload("i", &f), json!({ "id": "i", "text": "x", "meta": { "cursor_x": 1, "cursor_y": 2, "cols": 80, "rows": 24 } }));
        let dropped = Frame { keys_dropped: Some(3), ..f.clone() };
        assert_eq!(frame_payload("i", &dropped)["meta"]["keys_dropped"], json!(3), "手機的畫面也拿得到擋下的批數");
        assert_eq!(started_json("i", 5, Scope::View), json!({ "id": "i", "expires_s": 5, "scope": "view" }));
    }

    #[cfg(desktop)]
    #[test]
    fn 放棄時限和電腦版相同() {
        assert_eq!(LOST_AFTER_MS, crate::view_stream::LOST_AFTER_MS);
    }

    #[test]
    fn 守門_這裡只收不送_不確認本人() {
        let src = include_str!("view_d.rs");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["send_via", "presence::", "sign_b64", "live::forget", "live::confirm"] {
            assert!(!code.contains(bad), "看的那台的背景流程不能有：{bad}");
        }
    }
}
