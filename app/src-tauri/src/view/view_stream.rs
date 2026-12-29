//! 別台看畫面的傳輸邏輯（#597 工作包 F）。只有判斷和加解密，網路和窗格都經 `TPort`，測試接假的。
//!
//! - **T 先確認視窗認得，再通知本人的其他設備，送不出去就不傳第一幅。** 通知由 T 送，D 上的程式沒有機會不送。
//! - **T 查不到就當停：** 控制面的列不見了、查詢連續失敗超過 90 秒、D 太久沒回報、超過本機算的到期時間。
//! - **沒有反向通道：** 這裡只有 T 到 D 的幀，AAD 綁方向。D 的暫停和結束只走控制面的固定狀態值。
//! - **紀錄不能有畫面：** 只記長度和次數，有守門測試。
#![cfg_attr(not(test), allow(dead_code))]
use crate::term_frame::filter_frame;
pub use crate::view_frame::{open_frame, seal_end, seal_frame, DReceiver, Frame, Received, BAD_FRAMES_END, MAX_FRAME_BYTES};
use crate::view_handshake::{Session, SessionKey};

pub const FRAME_EVERY_MS: u64 = 2_000;
/// 畫面沒變也隔這麼久補送一次（最新那幅）：看的那台開始收之前送的幅會漏掉（頻道不留訊息），閒著的畫面不補送就一直是空的
pub const RESEND_SAME_MS: u64 = 5_000;
/// 打字時多久看一次窗格（毫秒）：打的字要快一點出現，確認也跟著畫面幀回去
pub const INPUT_FRAME_EVERY_MS: u64 = 300;
pub const CTL_EVERY_MS: u64 = 15_000;
/// 控制面或傳輸連續失敗多久就停
pub const LOST_AFTER_MS: u64 = 90_000;

/// 控制面查到的狀態
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ctl {
    Active { paused: bool, viewer_stale: bool },
    Gone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    TargetEnded,
    ViewerGone,
    Failed,
    Expired,
    Gone,
    NotAllowed,
    InputIdle,
    InputStopped,
    InputUntrusted,
    HeldPrompt,
}

/// 窗格停在外來訊息的確認框而結束時，回報後台的原因（舊後台不認得就改回 failed，見 lib.rs）
pub const HELD_PROMPT: &str = "held_prompt";

/// `term_view_stop` 這次有沒有被後台拒絕：連線失敗（Err），或回應內容帶了 `error`（不是 null、不是空字串）都算。
/// 舊後台不認得新的原因（如 busy）時，回的是成功的 HTTP、內容是 `{"error":"bad_request"}`，不是 Err，所以不能只看 Err（#1303）
pub fn stop_refused<E>(r: &Result<serde_json::Value, E>) -> bool {
    match r {
        Err(_) => true,
        Ok(body) => match body.get("error") {
            None | Some(serde_json::Value::Null) => false,
            Some(serde_json::Value::String(s)) => !s.is_empty(),
            Some(_) => true,
        },
    }
}

impl End {
    /// 後台 `term_view_stop` 的原因；不用回報的是 None
    pub fn reason(self) -> Option<&'static str> {
        match self {
            End::TargetEnded | End::NotAllowed | End::InputIdle => Some("target_ended"),
            End::ViewerGone => Some("viewer_gone"),
            End::Failed | End::InputStopped | End::InputUntrusted => Some("failed"),
            End::HeldPrompt => Some(HELD_PROMPT),
            End::Expired | End::Gone => None,
        }
    }
}

pub trait TPort {
    fn window_ok(&mut self) -> bool;
    fn window_gone(&mut self) -> bool;
    fn notify(&mut self) -> Result<(), String>;
    fn set_watching(&mut self, on: bool);
    fn frame(&mut self) -> Result<Frame, String>;
    fn ctl(&mut self) -> Result<Ctl, String>;
    fn ctl_rang(&mut self) -> bool {
        false
    }
    fn send(&mut self, wire: &str) -> Result<(), String>;
    fn stop_requested(&mut self) -> bool;
    fn allowed(&mut self) -> bool;
    fn now_ms(&mut self) -> u64;
    fn sleep_ms(&mut self, ms: u64);
    /// 只記長度和次數
    fn log(&mut self, line: &str);
    /// 打字的工作階段：把收到、排好順序的字交給窗格，回已經交到第幾號（放進畫面幀給 D 確認）。
    /// 看畫面時沒有打字，回 None。出錯（缺字太久、窗格收不了）回結束原因
    fn input(&mut self, _now_ms: u64) -> Result<Option<u64>, End> {
        Ok(None)
    }
    fn keys_dropped(&mut self) -> Option<u64> {
        None
    }
    fn send_end(&mut self, _wire: &str) -> Result<(), String> {
        Ok(())
    }
}

pub const END_READ_FAILED: &str = "read_failed";
pub const END_WINDOW_GONE: &str = "window_gone";
pub const END_SEAL_FAILED: &str = "seal_failed";
pub const END_CTL_LOST: &str = "ctl_lost";
pub const END_NOT_ALLOWED: &str = "not_allowed";
pub const END_SESSION_GONE: &str = "session_gone";
pub const END_EXPIRED: &str = "expired";
pub const END_TARGET_ENDED: &str = "target_ended";

impl End {
    /// 打字的工作階段結束時告訴 D 的原因代碼；其他結束原因在 pump 裡各自送
    fn input_notice(self) -> Option<&'static str> {
        match self {
            End::InputIdle => Some("input_idle"),
            End::InputStopped => Some("input_stopped"),
            End::InputUntrusted => Some("input_untrusted"),
            End::HeldPrompt => Some(HELD_PROMPT),
            _ => None,
        }
    }
}

/// 結束前告訴 D 一聲。失敗（加密或傳輸）只記一行，不帶內容，不影響原本的結束
fn tell_end(port: &mut impl TPort, s: &Session, key: &SessionKey, seq: u64, code: &str) {
    match seal_end(key, &s.id, seq + 1, code) {
        Ok(wire) => {
            if port.send_end(&wire).is_err() {
                port.log(&format!("view {}: end notice not sent code={code}", s.id));
            }
        }
        Err(_) => port.log(&format!("view {}: end notice not sealed code={code}", s.id)),
    }
}

/// T 傳畫面，跑到該停為止。金鑰在這裡被消耗，回來就沒了。一定會收掉「正在被看」
pub fn run_t(s: &Session, key: SessionKey, port: &mut impl TPort) -> End {
    if !port.window_ok() {
        port.log(&format!("view {}: unknown window", s.id));
        return End::Failed;
    }
    if let Err(e) = port.notify() {
        port.log(&format!("view {}: notify failed: {}", s.id, e.chars().count()));
        return End::Failed;
    }
    port.set_watching(true);
    let end = pump(s, &key, port);
    port.set_watching(false);
    end
}

fn pump(s: &Session, key: &SessionKey, port: &mut impl TPort) -> End {
    let started = port.now_ms();
    let expires_ms = u64::try_from(s.expires_s).unwrap_or(0).saturating_mul(1000);
    let (mut last_ctl, mut ctl_ok_at, mut send_ok_at) = (None::<u64>, started, started);
    let (mut ctl_seen, mut paused) = (false, false);
    let (mut seq, mut sent, mut bytes) = (0u64, 0u64, 0u64);
    let mut last: Option<Frame> = None;
    let mut last_sent_at = started;
    let finish = |port: &mut dyn FnMut(&str), why: &str, sent: u64, bytes: u64| port(&format!("view {}: end {why} frames={sent} bytes={bytes}", s.id));
    loop {
        let now = port.now_ms();
        if port.stop_requested() {
            finish(&mut |l| port.log(l), "target_ended", sent, bytes);
            tell_end(port, s, key, seq, END_TARGET_ENDED);
            return End::TargetEnded;
        }
        if now >= expires_ms {
            finish(&mut |l| port.log(l), "expired", sent, bytes);
            tell_end(port, s, key, seq, END_EXPIRED);
            return End::Expired;
        }
        if port.ctl_rang() || last_ctl.is_none_or(|t| now.saturating_sub(t) >= CTL_EVERY_MS) {
            last_ctl = Some(now);
            if !port.allowed() {
                finish(&mut |l| port.log(l), "not_allowed", sent, bytes);
                tell_end(port, s, key, seq, END_NOT_ALLOWED);
                return End::NotAllowed;
            }
            match port.ctl() {
                Ok(Ctl::Gone) => {
                    finish(&mut |l| port.log(l), "gone", sent, bytes);
                    tell_end(port, s, key, seq, END_SESSION_GONE);
                    return End::Gone;
                }
                Ok(Ctl::Active { viewer_stale: true, .. }) => {
                    finish(&mut |l| port.log(l), "viewer_gone", sent, bytes);
                    return End::ViewerGone;
                }
                Ok(Ctl::Active { paused: p, .. }) => {
                    paused = p;
                    ctl_seen = true;
                    ctl_ok_at = now;
                }
                Err(e) if ctl_refused(&e) => {
                    finish(&mut |l| port.log(l), "ctl_refused", sent, bytes);
                    tell_end(port, s, key, seq, END_SESSION_GONE);
                    return End::Gone;
                }
                Err(_) if now.saturating_sub(ctl_ok_at) > LOST_AFTER_MS => {
                    finish(&mut |l| port.log(l), "ctl_lost", sent, bytes);
                    tell_end(port, s, key, seq, END_CTL_LOST);
                    return End::Failed;
                }
                Err(_) => {}
            }
        }
        // 打字：控制面查到之後才收；收到的字依序交給窗格，確認跟著下一幅回去
        let ack = if ctl_seen {
            match port.input(now) {
                Ok(a) => a,
                Err(e) => {
                    finish(&mut |l| port.log(l), "input_ended", sent, bytes);
                    if let Some(code) = e.input_notice() {
                        tell_end(port, s, key, seq, code);
                    }
                    return e;
                }
            }
        } else {
            None
        };
        if ctl_seen && !paused {
            let frame = match port.frame() {
                Ok(f) => Frame { text: filter_frame(&f.text), ack, keys_dropped: port.keys_dropped(), ..f },
                Err(_) => {
                    let why = if port.window_gone() { END_WINDOW_GONE } else { END_READ_FAILED };
                    finish(&mut |l| port.log(l), why, sent, bytes);
                    tell_end(port, s, key, seq, why);
                    return End::Failed;
                }
            };
            if last.as_ref() != Some(&frame) || now.saturating_sub(last_sent_at) >= RESEND_SAME_MS {
                let plain = serde_json::to_vec(&frame).unwrap_or_default();
                if plain.is_empty() || plain.len() > MAX_FRAME_BYTES {
                    port.log(&format!("view {}: frame skipped len={}", s.id, plain.len()));
                } else {
                    seq += 1;
                    let wire = match seal_frame(key, &s.id, seq, &plain) {
                        Ok(w) => w,
                        Err(_) => {
                            finish(&mut |l| port.log(l), "seal_failed", sent, bytes);
                            tell_end(port, s, key, seq, END_SEAL_FAILED);
                            return End::Failed;
                        }
                    };
                    match port.send(&wire) {
                        Ok(()) => {
                            sent += 1;
                            bytes += wire.len() as u64;
                            send_ok_at = now;
                            last_sent_at = now;
                            last = Some(frame);
                        }
                        Err(_) if now.saturating_sub(send_ok_at) > LOST_AFTER_MS => {
                            finish(&mut |l| port.log(l), "send_lost", sent, bytes);
                            return End::Failed;
                        }
                        Err(_) => {}
                    }
                }
            } else {
                send_ok_at = now;
            }
        } else {
            send_ok_at = now;
        }
        port.sleep_ms(if s.scope == crate::view_handshake::Scope::Input { INPUT_FRAME_EVERY_MS } else { FRAME_EVERY_MS });
    }
}

/// 後台回的 `active` 清單 → 這一筆的狀態。不在清單裡就是不在了
pub fn ctl_from_active(active: &[serde_json::Value], id: &str) -> Ctl {
    match active.iter().find(|a| a.get("id").and_then(serde_json::Value::as_str) == Some(id)) {
        None => Ctl::Gone,
        Some(a) => Ctl::Active {
            paused: a.get("status").and_then(serde_json::Value::as_str) == Some("paused"),
            viewer_stale: a.get("viewer_stale").and_then(serde_json::Value::as_bool).unwrap_or(false),
        },
    }
}

/// T 接受的一筆請求
pub struct Accepted {
    pub session: Session,
    pub t_eph: String,
    pub t_sig: String,
    pub key: SessionKey,
    /// D 的名字和設備公鑰（第一次看到就要記住）
    pub from_name: String,
    pub from_pub: String,
    /// 和本機記住的比：New＝第一次（呼叫端記住並通知本人）、Same＝照常
    pub tofu: crate::device_id::Tofu,
    /// 看的那台是移動設備（手機）。進行中的觀看每次也要看本機「允許移動設備查看終端」還開不開
    pub mobile: bool,
}

/// T 拒絕一筆請求的原因
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// D 的設備公鑰和本機記住的不同：呼叫端通知本人
    KeyChanged { node: String, sign_pub: String },
    Bad(String),
    /// 看的那台是移動設備，而本機關著「允許移動設備查看終端」：呼叫端用 [`MOBILE_OFF`] 這個原因回報，D 才看得到一句清楚的話
    MobileOff,
}

/// 本機不允許移動設備查看時，拒絕的結束原因（後台 term_view_stop 的固定原因之一，D 端顯示一句清楚的話）
pub const MOBILE_OFF: &str = "mobile_off";

/// 看的那台是不是移動設備。**依後台登記的平台**（和 D 的設備公鑰同一列登記的，欄位 from_platform），不信 D 自己在握手裡報的：
/// - 登記沒有（null／缺欄位，舊資料或舊後台）＝電腦；登記是 desktop＝電腦；android 或任何不認得的值＝移動設備。
/// - D 在握手裡另外報了平台（`reported`），和登記值對不上，一律當移動設備。
pub fn viewer_is_mobile(registered: Option<&serde_json::Value>, reported: Option<&str>) -> bool {
    let reg_mobile = match registered {
        None | Some(serde_json::Value::Null) => false,
        Some(serde_json::Value::String(p)) => p != "desktop",
        Some(_) => true,
    };
    let mismatch = match reported {
        None => false,
        Some(r) => (r != "desktop") != reg_mobile,
    };
    reg_mobile || mismatch
}

/// T 收到一筆請求：D 的公鑰先和本機記住的比（TOFU），對不上就拒絕；再用那把公鑰驗章，全部驗過才接受。
/// **這裡不寫檔：** 第一次看到的公鑰由呼叫端在驗章通過之後才記住
pub fn accept_request(row: &serde_json::Value, me_node: &str, known: &crate::device_id::KnownPeers, key: &crate::device_id::DeviceKey, now_s: i64, allow_mobile: bool) -> Result<Accepted, Refused> {
    let bad = || Refused::Bad("後台回的資料不對".into());
    let get = |k: &str| row.get(k).and_then(serde_json::Value::as_str).ok_or_else(bad);
    let s = Session {
        id: get("id")?.to_string(),
        d_node: get("from_node")?.to_string(),
        t_node: me_node.to_string(),
        window: get("window_name")?.to_string(),
        // 沒帶就是看畫面（0.2.8 的後台）；帶了不認得的一律不接受。範圍簽在握手裡，後台改不了
        scope: match row.get("scope") {
            None => crate::view_handshake::Scope::View,
            Some(v) => v.as_str().and_then(crate::view_handshake::Scope::parse).ok_or_else(bad)?,
        },
        expires_s: row.get("expires_s").and_then(serde_json::Value::as_i64).ok_or_else(bad)?,
    };
    // 看的那台是移動設備而本機不允許：直接拒絕，什麼都不記（沒開始看，不跳紅條、不寄通知信）
    let mobile = viewer_is_mobile(row.get("from_platform"), None);
    if mobile && !allow_mobile {
        return Err(Refused::MobileOff);
    }
    // 移動設備也可以要求打字（#1378）：範圍簽在握手裡；要不要問本人、能不能免問，呼叫端的規則和電腦完全相同，不看設備種類。
    // 「允許移動設備」關著的在上面就拒絕了；進行中的打字每次交字前也會重讀這個開關（LiveTPort::input）
    let from_pub = get("from_pub")?.to_string();
    let tofu = known.check(&s.d_node, &from_pub);
    if tofu == crate::device_id::Tofu::Changed {
        return Err(Refused::KeyChanged { node: s.d_node.clone(), sign_pub: from_pub });
    }
    let (t_eph, t_sig, session_key) = crate::view_handshake::t_accept(&from_pub, key, &s, get("d_eph_pub")?, get("d_sig")?, now_s).map_err(Refused::Bad)?;
    let from_name = row.get("from_name").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
    Ok(Accepted { session: s, t_eph, t_sig, key: session_key, from_name, from_pub, tofu, mobile })
}

/// 傳輸還沒接上（要動 bell.rs，排在 0.2.4 之後）：送不出去，T 超過時限就會自己停
pub struct NoTransport;

impl NoTransport {
    pub fn send(&self, _wire: &str) -> Result<(), String> {
        Err("傳輸還沒接上".to_string())
    }
}

pub const CTL_REFUSED: &str = "HTTP 401 unauthorized";

pub fn ctl_refused(e: &str) -> bool {
    e.contains(CTL_REFUSED) || crate::relay::is_tenant_inactive(e)
}

#[derive(Clone, Default)]
pub struct CtlBell(std::sync::Arc<std::sync::atomic::AtomicU64>);

impl CtlBell {
    pub fn ring(&self) {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    pub fn ear(&self) -> CtlEar {
        CtlEar { bell: self.clone(), heard: self.0.load(std::sync::atomic::Ordering::SeqCst) }
    }
}

pub struct CtlEar {
    bell: CtlBell,
    heard: u64,
}

impl CtlEar {
    pub fn take(&mut self) -> bool {
        let now = self.bell.0.load(std::sync::atomic::Ordering::SeqCst);
        let rang = now != self.heard;
        self.heard = now;
        rang
    }
}

pub struct BellPort<P> {
    pub port: P,
    pub ear: CtlEar,
}

impl<P: TPort> TPort for BellPort<P> {
    fn window_ok(&mut self) -> bool {
        self.port.window_ok()
    }
    fn window_gone(&mut self) -> bool {
        self.port.window_gone()
    }
    fn notify(&mut self) -> Result<(), String> {
        self.port.notify()
    }
    fn set_watching(&mut self, on: bool) {
        self.port.set_watching(on)
    }
    fn frame(&mut self) -> Result<Frame, String> {
        self.port.frame()
    }
    fn ctl(&mut self) -> Result<Ctl, String> {
        self.port.ctl()
    }
    fn ctl_rang(&mut self) -> bool {
        let heard = self.ear.take();
        self.port.ctl_rang() || heard
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        self.port.send(wire)
    }
    fn stop_requested(&mut self) -> bool {
        self.port.stop_requested()
    }
    fn allowed(&mut self) -> bool {
        self.port.allowed()
    }
    fn now_ms(&mut self) -> u64 {
        self.port.now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.port.sleep_ms(ms)
    }
    fn log(&mut self, line: &str) {
        self.port.log(line)
    }
    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, End> {
        self.port.input(now_ms)
    }
    fn send_end(&mut self, wire: &str) -> Result<(), String> {
        self.port.send_end(wire)
    }
}

#[path = "view_stream/tests.rs"]
#[cfg(test)]
mod tests;

#[path = "view_stream/pause_tests.rs"]
#[cfg(test)]
mod pause_tests;
#[path = "view_stream/dropped_tests.rs"]
#[cfg(test)]
mod dropped_tests;
