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
    /// 這筆已經不在（結束了，或被新的取代）
    Gone,
}

/// T 為什麼停。對應後台的固定原因
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// 本人在這台按了結束
    TargetEnded,
    /// D 太久沒回報
    ViewerGone,
    /// 通知送不出去、讀不到窗格、連不上
    Failed,
    /// 到期
    Expired,
    /// 控制面已經沒有這筆，不用再回報
    Gone,
    /// 本人在這台關掉了「允許其他設備替這台開新視窗」
    NotAllowed,
    /// 打字：太久沒有新的字
    InputIdle,
    /// 打字：缺字太久（網路不穩）、太快太多、一直解不開。不跳過缺的字
    InputStopped,
    /// 打字：窗格停在需要本人確認的外來訊息框（#1254），遠端輸入一律停止
    HeldPrompt,
}

/// 這台關著「允許遠端在這台打字」：別台要打字馬上被拒，D 端看到一句清楚的話（#1745）
pub const INPUT_OFF: &str = "input_off";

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
            End::Failed | End::InputStopped => Some("failed"),
            End::HeldPrompt => Some(HELD_PROMPT),
            End::Expired | End::Gone => None,
        }
    }
}

/// T 這邊要的外部動作
pub trait TPort {
    /// 這個視窗認不認得（不讀畫面內容）。認不得就不通知，免得告訴本人有人在看一個看不到的東西
    fn window_ok(&mut self) -> bool;
    /// 通知本人的其他設備，固定文字。**成功才會傳第一幅**
    fn notify(&mut self) -> Result<(), String>;
    /// 顯示或收掉「正在被看」。開始傳之前就要顯示
    fn set_watching(&mut self, on: bool);
    fn frame(&mut self) -> Result<Frame, String>;
    fn ctl(&mut self) -> Result<Ctl, String>;
    fn send(&mut self, wire: &str) -> Result<(), String>;
    /// 本人按了結束
    fn stop_requested(&mut self) -> bool;
    /// 本機現在還允許別台看嗎（「允許其他設備替這台開新視窗」）。每次查控制面時一起查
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
    /// 打字的工作階段：到現在有幾批按鍵被拿掉（畫面需要人確認，只交了文字，#1512 B）。沒拿掉過、看畫面時回 None
    fn keys_dropped(&mut self) -> Option<u64> {
        None
    }
    /// 結束前把原因告訴看的那一台（#2518）：`wire` 是加密過的結束訊號。送不出去只會被記錄，不影響結束。
    /// 預設不送（沒有頻道的傳輸、測試用的假傳輸）
    fn send_end(&mut self, _wire: &str) -> Result<(), String> {
        Ok(())
    }
}

/// 結束原因代碼（只放固定的短代碼，D 端換成白話）。手機已經不在的（viewer_gone、send_lost）不用送
pub const END_READ_FAILED: &str = "read_failed";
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
        if last_ctl.is_none_or(|t| now.saturating_sub(t) >= CTL_EVERY_MS) {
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
        // 控制面還沒查到過就不傳；暫停時不讀窗格
        if ctl_seen && !paused {
            let frame = match port.frame() {
                Ok(f) => Frame { text: filter_frame(&f.text), ack, keys_dropped: port.keys_dropped(), ..f },
                Err(_) => {
                    finish(&mut |l| port.log(l), "read_failed", sent, bytes);
                    tell_end(port, s, key, seq, END_READ_FAILED);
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
    /// 要的是打字，而本機關著「允許遠端在這台打字」（#1745）：驗章與金鑰比對都過了才算這個，呼叫端用 [`INPUT_OFF`] 回報。
    /// 金鑰對不上、驗章失敗的請求照舊用自己的原因被拒，不會被這個蓋掉
    InputOff,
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
#[cfg(test)]
pub fn accept_request(row: &serde_json::Value, me_node: &str, known: &crate::device_id::KnownPeers, key: &crate::device_id::DeviceKey, now_s: i64, allow_mobile: bool) -> Result<Accepted, Refused> {
    accept_request_with(row, me_node, known, key, now_s, allow_mobile, true)
}

/// 同 [`accept_request`]，另外帶本機「允許遠端在這台打字」的現在值（#1745）：關著時，要打字的請求在公鑰比對與驗章都通過之後才拒絕
/// （[`Refused::InputOff`]）；金鑰變了或驗章失敗的，照舊用自己的原因拒絕
pub fn accept_request_with(row: &serde_json::Value, me_node: &str, known: &crate::device_id::KnownPeers, key: &crate::device_id::DeviceKey, now_s: i64, allow_mobile: bool, allow_input: bool) -> Result<Accepted, Refused> {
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
    if s.scope == crate::view_handshake::Scope::Input && !allow_input {
        return Err(Refused::InputOff);
    }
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

#[cfg(test)]
mod tests {
    /// #1303：busy 被舊後台拒絕要退回 rejected；三種情況都要分得出來
    #[test]
    fn 結束被後台拒絕_要看內容不只看連線() {
        let refused: Result<serde_json::Value, String> = Ok(serde_json::json!({ "error": "bad_request" }));
        assert!(super::stop_refused(&refused), "舊後台不認得：Ok 但帶 error，要退回");
        let ok: Result<serde_json::Value, String> = Ok(serde_json::json!({ "ok": true }));
        assert!(!super::stop_refused(&ok), "正常成功：不退回");
        let down: Result<serde_json::Value, String> = Err("term_view_stop 連線失敗".into());
        assert!(super::stop_refused(&down), "連線失敗：退回");
        for body in [serde_json::json!({ "ok": true, "error": null }), serde_json::json!({ "error": "" }), serde_json::Value::Null] {
            assert!(!super::stop_refused(&Ok::<_, String>(body.clone())), "{body}");
        }
        assert!(super::stop_refused(&Ok::<_, String>(serde_json::json!({ "error": "not_found" }))));
    }

    use super::*;
    use crate::view_handshake::test_key;

    const SECRET: &str = "SECRET-PASSWORD-123";
    const START_MS: u64 = 1_800_000_000_000;

    fn session() -> Session {
        Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: (START_MS / 1000 + 600) as i64 }
    }
    fn frame(text: &str) -> Frame {
        Frame { text: text.to_string(), cursor_x: 1, cursor_y: 2, cols: 120, rows: 40, ack: None, keys_dropped: None }
    }

    #[derive(Default)]
    struct Fake {
        calls: Vec<String>,
        notify_err: bool,
        unknown_window: bool,
        now: u64,
        frames: Vec<Result<Frame, String>>,
        ctl: Vec<Result<Ctl, String>>,
        sent: Vec<String>,
        send_err: bool,
        stop_at_ms: Option<u64>,
        /// 從這個時間起本機不再允許
        disallow_at_ms: Option<u64>,
        logs: Vec<String>,
        reads: u32,
        /// 結束前送給 D 的結束訊號（#2518）
        ends: Vec<String>,
        end_err: bool,
    }

    fn fake() -> Fake {
        Fake { now: START_MS, ..Fake::default() }
    }

    impl TPort for Fake {
        fn window_ok(&mut self) -> bool {
            self.calls.push("window_ok".into());
            !self.unknown_window
        }
        fn notify(&mut self) -> Result<(), String> {
            self.calls.push("notify".into());
            if self.notify_err {
                Err("送不出去".into())
            } else {
                Ok(())
            }
        }
        fn set_watching(&mut self, on: bool) {
            self.calls.push(format!("watching={on}"));
        }
        fn frame(&mut self) -> Result<Frame, String> {
            self.reads += 1;
            if self.frames.is_empty() {
                Ok(frame(SECRET))
            } else {
                self.frames.remove(0)
            }
        }
        fn ctl(&mut self) -> Result<Ctl, String> {
            if self.ctl.is_empty() {
                Ok(Ctl::Active { paused: false, viewer_stale: false })
            } else {
                self.ctl.remove(0)
            }
        }
        fn send(&mut self, wire: &str) -> Result<(), String> {
            self.calls.push("send".into());
            if self.send_err {
                return Err("斷線".into());
            }
            self.sent.push(wire.to_string());
            Ok(())
        }
        fn stop_requested(&mut self) -> bool {
            self.stop_at_ms.is_some_and(|t| self.now >= t)
        }
        fn allowed(&mut self) -> bool {
            !self.disallow_at_ms.is_some_and(|t| self.now >= t)
        }
        fn now_ms(&mut self) -> u64 {
            self.now
        }
        fn sleep_ms(&mut self, ms: u64) {
            self.now += ms;
        }
        fn log(&mut self, line: &str) {
            self.logs.push(line.to_string());
        }
        fn send_end(&mut self, wire: &str) -> Result<(), String> {
            if self.end_err {
                return Err("斷線".into());
            }
            self.ends.push(wire.to_string());
            Ok(())
        }
    }

    /// D 那邊讀結束訊號：回原因代碼
    fn end_code(f: &Fake, b: SessionKey) -> Option<String> {
        assert_eq!(f.ends.len(), 1, "結束只告訴 D 一次");
        DReceiver::new(b, "s1").receive_end(&f.ends[0])
    }

    #[test]
    fn 讀不到窗格而結束_結束原因送給手機_2518() {
        let (a, b) = pair();
        let mut f = Fake { frames: vec![Err(SECRET.into())], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        assert_eq!(end_code(&f, b).as_deref(), Some("read_failed"));
        assert!(f.logs.iter().any(|l| l.contains("end read_failed")), "原本的紀錄照舊");
        assert!(f.ends.iter().all(|w| !w.contains(SECRET)), "結束訊號不帶畫面");
    }

    #[test]
    fn 結束訊號的序號比送過的畫面新_d_收得下來_2518() {
        let (a, b) = pair();
        // 先正常送幾幅，再讀不到
        let mut f = Fake { frames: vec![Ok(frame("甲")), Ok(frame("乙")), Err("x".into())], ..fake() };
        run_t(&session(), a, &mut f);
        let mut r = DReceiver::new(b, "s1");
        for w in &f.sent {
            assert!(matches!(r.receive(w), Received::Frame(..)));
        }
        assert_eq!(r.receive_end(&f.ends[0]).as_deref(), Some("read_failed"));
        assert_eq!(r.receive_end(&f.ends[0]), None, "重放不算");
    }

    #[test]
    fn 其他結束原因也送_手機已經不在的不送_2518() {
        // 控制面連不上太久
        let (a, b) = pair();
        let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: false }), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into())], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        assert_eq!(end_code(&f, b).as_deref(), Some("ctl_lost"));
        // 本機關掉允許
        let (a, b) = pair();
        let mut f = Fake { disallow_at_ms: Some(START_MS), ..fake() };
        run_t(&session(), a, &mut f);
        assert_eq!(end_code(&f, b).as_deref(), Some("not_allowed"));
        // 控制面沒有這筆
        let (a, b) = pair();
        let mut f = Fake { ctl: vec![Ok(Ctl::Gone)], ..fake() };
        run_t(&session(), a, &mut f);
        assert_eq!(end_code(&f, b).as_deref(), Some("session_gone"));
        // 本人在這台按結束、到期
        let (a, b) = pair();
        let mut f = Fake { stop_at_ms: Some(START_MS + 1), ..fake() };
        run_t(&session(), a, &mut f);
        assert_eq!(end_code(&f, b).as_deref(), Some("target_ended"));
        let (a, b) = pair();
        let mut f = fake();
        run_t(&session(), a, &mut f);
        assert_eq!(end_code(&f, b).as_deref(), Some("expired"));
        // 手機已經不在、傳不出去：沒人收，不送
        let (a, _) = pair();
        let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: true })], ..fake() };
        run_t(&session(), a, &mut f);
        assert!(f.ends.is_empty(), "viewer_gone 不送");
        let (a, _) = pair();
        let mut f = Fake { send_err: true, ..fake() };
        run_t(&session(), a, &mut f);
        assert!(f.ends.is_empty(), "send_lost 不送");
    }

    #[test]
    fn 結束訊號送不出去_原本的結束和紀錄不受影響_2518() {
        let (a, _) = pair();
        let mut f = Fake { frames: vec![Err(SECRET.into())], end_err: true, ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed, "照樣結束");
        assert!(f.ends.is_empty());
        assert!(f.logs.iter().any(|l| l.contains("end read_failed")), "結束紀錄照舊");
        assert!(f.logs.iter().any(|l| l.contains("end notice not sent")), "送不出去記一行");
        assert!(f.logs.iter().all(|l| !l.contains(SECRET) && !l.contains("斷線")), "紀錄不帶內容");
        assert_eq!(f.calls.last().unwrap(), "watching=false", "照樣收掉正在被看");
    }

    #[test]
    fn 打字結束的原因也送_2518() {
        assert_eq!(End::InputIdle.input_notice(), Some("input_idle"));
        assert_eq!(End::InputStopped.input_notice(), Some("input_stopped"));
        assert_eq!(End::HeldPrompt.input_notice(), Some(HELD_PROMPT));
        assert_eq!(End::Failed.input_notice(), None);
    }

    #[test]
    fn 守門_被看的那台用專用事件送結束訊號_舊手機只認_frame_不會壞_2518() {
        let lib = include_str!("lib.rs");
        let port = lib.split("impl view_stream::TPort for LiveTPort {").nth(1).expect("有 LiveTPort").split("\n}").next().unwrap();
        let send_end = port.split("fn send_end(").nth(1).expect("LiveTPort 有 send_end").split("\n    }").next().unwrap();
        assert!(send_end.contains("view_frame::END_NOTICE_EVENT") && !send_end.contains("\"frame\""), "結束訊號不走 frame 事件");
        assert_eq!(crate::view_frame::END_NOTICE_EVENT, "end");
        assert!(crate::view_remote::frame_wire("end", &serde_json::json!({ "w": "x" })).is_none(), "舊式只認 frame 的一端略過它");
    }

    fn pair()-> (SessionKey, SessionKey) {
        (test_key(7), test_key(7))
    }

    #[test]
    fn 通知送不出去_不傳第一幅_也不讀窗格() {
        let (a, _) = pair();
        let mut f = Fake { notify_err: true, ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        assert_eq!(f.calls, vec!["window_ok", "notify"]);
        assert_eq!(f.reads, 0);
    }

    #[test]
    fn 視窗認不得_不通知_不顯示_不傳() {
        let (a, _) = pair();
        let mut f = Fake { unknown_window: true, ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        assert_eq!(f.calls, vec!["window_ok"], "本人不會收到有人在看的通知");
        assert_eq!(f.reads, 0);
    }

    #[test]
    fn 順序_先通知_再顯示正在被看_才傳第一幅_結束一定收掉() {
        let (a, _) = pair();
        let mut f = Fake { stop_at_ms: Some(START_MS + 1), ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::TargetEnded);
        assert_eq!(f.calls[0], "window_ok");
        assert_eq!(f.calls[1], "notify");
        assert_eq!(f.calls[2], "watching=true");
        assert_eq!(f.calls[3], "send");
        assert_eq!(f.calls.last().unwrap(), "watching=false");
    }

    #[test]
    fn 控制面還沒查到_不傳第一幅() {
        let (a, _) = pair();
        let mut f = Fake { ctl: vec![Err("斷線".into()); 20], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed, "超過 90 秒就停");
        assert_eq!(f.reads, 0);
        assert!(f.sent.is_empty());
        assert_eq!(f.calls.last().unwrap(), "watching=false");
    }

    #[test]
    fn 控制面連續失敗超過_90_秒就停() {
        let (a, _) = pair();
        let mut ctl = vec![Ok(Ctl::Active { paused: false, viewer_stale: false })];
        ctl.extend(vec![Err("斷線".to_string()); 30]);
        let mut f = Fake { ctl, ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        let used = f.now - START_MS;
        assert!(used > LOST_AFTER_MS && used <= LOST_AFTER_MS + CTL_EVERY_MS + FRAME_EVERY_MS, "{used}");
    }

    #[test]
    fn 這筆不見了_d_太久沒回報_都馬上停() {
        let (a, _) = pair();
        let mut f = Fake { ctl: vec![Ok(Ctl::Gone)], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Gone);
        assert!(f.sent.is_empty());
        let (a, _) = pair();
        let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: true })], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::ViewerGone);
        assert_eq!(End::ViewerGone.reason(), Some("viewer_gone"));
    }

    #[test]
    fn 到期用本機時鐘_不靠控制面() {
        let (a, _) = pair();
        let mut f = fake();
        assert_eq!(run_t(&session(), a, &mut f), End::Expired);
        assert!(f.now - START_MS >= 600_000);
    }

    #[test]
    fn 傳不出去超過_90_秒就停_不會對空氣送滿十分鐘() {
        let (a, _) = pair();
        let mut f = Fake { send_err: true, ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed);
        assert!(f.now - START_MS <= LOST_AFTER_MS + 2 * FRAME_EVERY_MS);
    }

    #[test]
    fn 守門_被看的那台每次查控制面都看本機還允不允許() {
        let lib = include_str!("lib.rs");
        let port = lib.split("impl view_stream::TPort for LiveTPort {").nth(1).expect("有 LiveTPort").split("\n}").next().unwrap();
        let allowed = port.split("fn allowed(").nth(1).expect("有 allowed").split("\n    }").next().unwrap();
        assert!(allowed.contains("bridge::read_settings(") && allowed.contains(".view_allowed(self.mobile)"), "每次都重讀設定，不用快取；移動設備另外看「允許移動設備查看終端」");
    }

    #[test]
    fn 本機關掉允許_進行中的觀看下一次查控制面就結束() {
        let (a, _) = pair();
        let mut f = Fake { disallow_at_ms: Some(START_MS + 1), ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::NotAllowed);
        assert_eq!(End::NotAllowed.reason(), Some("target_ended"));
        let sent = f.sent.len();
        assert!(sent >= 1, "關掉之前照常傳");
        assert!(f.now - START_MS <= CTL_EVERY_MS + FRAME_EVERY_MS, "最晚下一次查控制面就停：{}", f.now - START_MS);
        assert!(f.calls.last().is_some_and(|c| c == "watching=false"), "收掉「正在被看」");
        let (b, _) = pair();
        let mut off = Fake { disallow_at_ms: Some(START_MS), ..fake() };
        assert_eq!(run_t(&session(), b, &mut off), End::NotAllowed);
        assert!(off.sent.is_empty(), "一開始就關著：一幅都不送");
    }

    #[test]
    fn 暫停時不讀窗格_恢復再傳() {
        let (a, _) = pair();
        let ctl = vec![Ok(Ctl::Active { paused: true, viewer_stale: false }), Ok(Ctl::Active { paused: false, viewer_stale: false })];
        let mut f = Fake { ctl, stop_at_ms: Some(START_MS + CTL_EVERY_MS + FRAME_EVERY_MS + 1), ..fake() };
        run_t(&session(), a, &mut f);
        assert_eq!(f.reads, 1, "暫停那段沒有讀");
    }

    #[test]
    fn 畫面沒變不送_過濾過才送_d_再解得開() {
        let (a, b) = pair();
        let frames = vec![Ok(frame("甲\x1b]52;c;x\x07")), Ok(frame("甲")), Ok(frame("乙"))];
        let mut f = Fake { frames, stop_at_ms: Some(START_MS + 3 * FRAME_EVERY_MS), ..fake() };
        run_t(&session(), a, &mut f);
        assert!(f.sent.len() >= 2);
        let mut r = DReceiver::new(b, "s1");
        match r.receive(&f.sent[0]) {
            Received::Frame(1, got) => assert_eq!(got.text, "甲"),
            other => panic!("{other:?}"),
        }
        match r.receive(&f.sent[1]) {
            Received::Frame(2, got) => assert_eq!(got.text, "乙", "相同的那幅沒有送"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn 畫面一直沒變_隔一陣子補送最新那幅_晚來的那台也看得到() {
        // 看的那台要等下一次回報才開始收，之前送的幅收不到；閒著的畫面不補送，那邊就一直是空的
        let (a, b) = pair();
        let mut f = Fake { stop_at_ms: Some(START_MS + 4 * RESEND_SAME_MS + 1), ..fake() };
        run_t(&session(), a, &mut f);
        let n = f.sent.len();
        assert!((4..=6).contains(&n), "第一幅加上每 {RESEND_SAME_MS} 毫秒補送一次：{n}");
        let mut r = DReceiver::new(b, "s1");
        // 晚來：前面幾幅都沒收到，只收最後一幅也畫得出來
        match r.receive(f.sent.last().unwrap()) {
            Received::Frame(_, got) => assert_eq!(got.text, SECRET),
            other => panic!("{other:?}"),
        }
        assert!(FRAME_EVERY_MS < RESEND_SAME_MS && RESEND_SAME_MS < CTL_EVERY_MS, "比看窗格慢、比回報快");
    }

    #[test]
    fn 補送不增加送的次數上限_暫停或結束就不送() {
        // 補送和換畫面共用同一個「每 FRAME_EVERY_MS 最多一幅」的位置：再怎麼補也不會超過原本的上限
        let (a, _) = pair();
        let span = 60_000;
        let mut f = Fake { stop_at_ms: Some(START_MS + span), ..fake() };
        run_t(&session(), a, &mut f);
        assert!(f.sent.len() as u64 <= span / FRAME_EVERY_MS + 1, "一直沒變：{} 幅", f.sent.len());
        assert!(f.sent.len() as u64 <= span / RESEND_SAME_MS + 2, "沒變的畫面只照補送的間隔送：{} 幅", f.sent.len());
        // 暫停：一幅都不補（也不讀窗格）
        let (b, _) = pair();
        let ctl = vec![Ok(Ctl::Active { paused: true, viewer_stale: false }); 10];
        let mut p = Fake { ctl, stop_at_ms: Some(START_MS + 4 * CTL_EVERY_MS), ..fake() };
        run_t(&session(), b, &mut p);
        assert!(p.sent.is_empty() && p.reads == 0, "暫停時不補送");
        // 結束（控制面沒有這筆）：馬上停，不補送
        let (c, _) = pair();
        let mut g = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: false }), Ok(Ctl::Gone)], ..fake() };
        assert_eq!(run_t(&session(), c, &mut g), End::Gone);
        let max = (CTL_EVERY_MS / RESEND_SAME_MS + 1) as usize;
        assert!(g.sent.len() <= max, "結束之後不再送：{}", g.sent.len());
    }

    #[test]
    fn 太大的一幅不送() {
        let (a, _) = pair();
        let frames = vec![Ok(frame(&"x".repeat(MAX_FRAME_BYTES + 1)))];
        let mut f = Fake { frames, stop_at_ms: Some(START_MS + 1), ..fake() };
        run_t(&session(), a, &mut f);
        assert_eq!(f.sent.len(), 0);
        assert!(f.logs.iter().any(|l| l.contains("skipped")));
    }

    #[test]
    fn 守門_紀錄不能有畫面() {
        let (a, _) = pair();
        let mut f = Fake { frames: vec![Err(SECRET.into())], ..fake() };
        run_t(&session(), a, &mut f);
        let (a2, _) = pair();
        let mut g = Fake { stop_at_ms: Some(START_MS + 3 * FRAME_EVERY_MS), ..fake() };
        run_t(&session(), a2, &mut g);
        let (a3, _) = pair();
        let mut h = Fake { notify_err: true, ..fake() };
        run_t(&session(), a3, &mut h);
        for l in f.logs.iter().chain(&g.logs).chain(&h.logs) {
            assert!(!l.contains(SECRET), "{l}");
            assert!(!l.contains("送不出去"), "錯誤內容也不記：{l}");
        }
        assert!(g.logs.iter().any(|l| l.contains("frames=") && l.contains("bytes=")));
        let src = include_str!("view_stream.rs");
        let code = &crate::settings::src_scan::prod_source(src);
        assert!(!code.contains("elog!") && !code.contains("println!") && !code.contains("eprintln!"), "紀錄只走 port.log");
    }

    #[test]
    fn 守門_沒有反向通道_傳輸只有一個方向() {
        let src = include_str!("view_stream.rs");
        let code = &crate::settings::src_scan::prod_source(src);
        let frame_src = include_str!("view_frame.rs");
        assert!(crate::settings::src_scan::prod_source(frame_src).contains("|t2d|"));
        assert!(!code.contains("d2t"), "不留反向");
        assert!(!code.contains("send_text") && !code.contains("send_bytes") && !code.contains("view_input"), "這裡碰不到打字（本機看畫面的打字走 view_input，別台看畫面不能呼叫）");
    }

    #[test]
    fn 控制面清單_不在就是不在了_暫停和太久沒回報() {
        use serde_json::json;
        let a = vec![json!({ "id": "s1", "status": "paused", "viewer_stale": false }), json!({ "id": "s2", "status": "watching", "viewer_stale": true })];
        assert_eq!(ctl_from_active(&a, "s1"), Ctl::Active { paused: true, viewer_stale: false });
        assert_eq!(ctl_from_active(&a, "s2"), Ctl::Active { paused: false, viewer_stale: true });
        assert_eq!(ctl_from_active(&a, "s3"), Ctl::Gone);
        assert_eq!(ctl_from_active(&[], "s1"), Ctl::Gone);
    }

    #[test]
    fn 請求_第一次看到要記住_一樣的照常_換了就拒絕_缺欄位回錯誤() {
        use crate::device_id::{KnownPeers, Tofu};
        use serde_json::json;
        let dir = |_: u8| tempfile::tempdir().unwrap();
        let (dd, td) = (dir(0), dir(1));
        let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
        let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
        let now = 1_800_000_000i64;
        let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: now + 60 };
        let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
        let row = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
        let mut known = KnownPeers::default();
        let a = accept_request(&row, "t", &known, &t, now, true).unwrap();
        assert_eq!((a.tofu, a.from_name.as_str()), (Tofu::New, "工作機"), "第一次：呼叫端要記住");
        known.remember("d", "工作機", &d.public_b64(), 1).unwrap();
        assert_eq!(accept_request(&row, "t", &known, &t, now, true).unwrap().tofu, Tofu::Same);
        let mut other = KnownPeers::default();
        other.remember("d", "工作機", "別的公鑰", 1).unwrap();
        assert!(matches!(accept_request(&row, "t", &other, &t, now, true), Err(Refused::KeyChanged { .. })), "公鑰換了：拒絕");
        let mut forged = row.clone();
        forged["from_pub"] = json!(t.public_b64());
        assert!(matches!(accept_request(&forged, "t", &KnownPeers::default(), &t, now, true), Err(Refused::Bad(_))), "公鑰對不上簽章：拒絕");
        assert!(matches!(accept_request(&json!({ "id": "s1" }), "t", &known, &t, now, true), Err(Refused::Bad(_))));
    }

    #[test]
    fn 看的那台是不是移動設備_依後台登記_對不上一律當移動設備() {
        use serde_json::json;
        assert!(!viewer_is_mobile(None, None), "缺欄位（舊後台）＝電腦");
        assert!(!viewer_is_mobile(Some(&json!(null)), None), "登記是空的（舊資料）＝電腦");
        assert!(!viewer_is_mobile(Some(&json!("desktop")), None));
        assert!(viewer_is_mobile(Some(&json!("android")), None));
        assert!(viewer_is_mobile(Some(&json!("ios")), None), "不認得的值＝移動設備");
        assert!(viewer_is_mobile(Some(&json!(7)), None), "型別不對＝移動設備");
        assert!(!viewer_is_mobile(Some(&json!("desktop")), Some("desktop")));
        assert!(!viewer_is_mobile(None, Some("desktop")), "登記沒有、D 報電腦：一致");
        assert!(viewer_is_mobile(Some(&json!("android")), Some("android")));
        assert!(viewer_is_mobile(Some(&json!("desktop")), Some("android")), "D 報的和登記對不上＝移動設備");
        assert!(viewer_is_mobile(Some(&json!("android")), Some("desktop")), "D 報的和登記對不上＝移動設備");
        assert!(viewer_is_mobile(None, Some("android")), "登記沒有、D 報手機＝移動設備");
    }

    #[test]
    fn 允許移動設備查看終端_開關與登記平台的組合() {
        use serde_json::json;
        let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
        let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
        let now = 1_800_000_000i64;
        let known = crate::device_id::KnownPeers::default();
        let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: now + 60 };
        let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
        let base = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
        let with = |p: Option<serde_json::Value>| {
            let mut r = base.clone();
            if let Some(p) = p {
                r["from_platform"] = p;
            }
            r
        };
        // 登記 desktop／null／缺欄位：開關開、關都照常
        for allow in [true, false] {
            for p in [Some(json!("desktop")), Some(json!(null)), None] {
                let a = accept_request(&with(p.clone()), "t", &known, &t, now, allow).unwrap_or_else(|_| panic!("電腦照常 allow={allow} p={p:?}"));
                assert!(!a.mobile);
            }
        }
        // 登記 android：開著可以看；關著拒絕
        assert!(accept_request(&with(Some(json!("android"))), "t", &known, &t, now, true).unwrap().mobile);
        assert!(matches!(accept_request(&with(Some(json!("android"))), "t", &known, &t, now, false), Err(Refused::MobileOff)));
        // 不認得的登記值：當移動設備
        assert!(matches!(accept_request(&with(Some(json!("tablet"))), "t", &known, &t, now, false), Err(Refused::MobileOff)));
        assert_eq!(MOBILE_OFF, "mobile_off");
    }

    #[test]
    fn 守門_移動設備被擋要在記住對方和驗章之前() {
        let src = include_str!("view_stream.rs");
        let f = src.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
        let block = f.find("Refused::MobileOff").expect("有擋移動設備");
        assert!(block < f.find("known.check(").unwrap() && block < f.find("t_accept(").unwrap(), "先擋，再 TOFU、驗章");
    }

    #[test]
    fn 請求的範圍_沒帶是看畫面_打字要簽進去_不認得的不接受() {
        use crate::view_handshake::Scope;
        use serde_json::json;
        let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
        let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
        let now = 1_800_000_000i64;
        let known = crate::device_id::KnownPeers::default();
        let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: Scope::Input, expires_s: now + 60 };
        let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
        let row = json!({ "id": "s1", "scope": "input", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
        assert_eq!(accept_request(&row, "t", &known, &t, now, true).unwrap().session.scope, Scope::Input);
        let mut as_view = row.clone();
        as_view.as_object_mut().unwrap().remove("scope");
        assert!(matches!(accept_request(&as_view, "t", &known, &t, now, true), Err(Refused::Bad(_))), "打字的簽章不能當看畫面接受");
        let mut odd = row.clone();
        odd["scope"] = json!("admin");
        assert!(matches!(accept_request(&odd, "t", &known, &t, now, true), Err(Refused::Bad(_))));
    }

    #[test]
    fn 移動設備的工作階段_查看照舊_打字也接受_允許移動設備關著一律拒絕() {
        use crate::view_handshake::Scope;
        use serde_json::json;
        let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
        let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
        let now = 1_800_000_000i64;
        let known = crate::device_id::KnownPeers::default();
        let row_of = |scope: Scope, platform: Option<&str>| {
            let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope, expires_s: now + 60 };
            let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
            let mut row = json!({ "id": "s1", "from_node": "d", "from_name": "手機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
            if scope == Scope::Input {
                row["scope"] = json!("input");
            }
            if let Some(p) = platform {
                row["from_platform"] = json!(p);
            }
            row
        };
        // 移動設備查看：和以前一樣
        let a = accept_request(&row_of(Scope::View, Some("android")), "t", &known, &t, now, true).unwrap();
        assert_eq!((a.session.scope, a.mobile), (Scope::View, true));
        // 移動設備打字：本機允許移動設備時接受（之後問不問本人由呼叫端決定，規則和電腦相同），帶著是移動設備
        let a = accept_request(&row_of(Scope::Input, Some("android")), "t", &known, &t, now, true).unwrap();
        assert_eq!((a.session.scope, a.mobile, a.tofu), (Scope::Input, true, crate::device_id::Tofu::New));
        // 「允許移動設備」關著：查看、打字一律拒絕
        for scope in [Scope::View, Scope::Input] {
            assert!(matches!(accept_request(&row_of(scope, Some("android")), "t", &known, &t, now, false), Err(Refused::MobileOff)), "{scope:?}");
            assert!(matches!(accept_request(&row_of(scope, Some("ios")), "t", &known, &t, now, false), Err(Refused::MobileOff)), "{scope:?}");
        }
        // 範圍簽在握手裡：打字的簽章不能被改成查看，查看的也不能被改成打字
        let mut as_view = row_of(Scope::Input, Some("android"));
        as_view.as_object_mut().unwrap().remove("scope");
        assert!(matches!(accept_request(&as_view, "t", &known, &t, now, true), Err(Refused::Bad(_))));
        let mut as_input = row_of(Scope::View, Some("android"));
        as_input["scope"] = json!("input");
        assert!(matches!(accept_request(&as_input, "t", &known, &t, now, true), Err(Refused::Bad(_))));
        // 電腦照舊
        assert_eq!(accept_request(&row_of(Scope::Input, Some("desktop")), "t", &known, &t, now, false).unwrap().session.scope, Scope::Input);
        assert_eq!(accept_request(&row_of(Scope::Input, None), "t", &known, &t, now, true).unwrap().session.scope, Scope::Input);
    }

    #[test]
    fn 守門_打字不再問本人_電腦和手機同一套規則() {
        // start_view_poller 打字的分支（#1745）：不問、不等、不記按過允許；不看是不是移動設備
        let lib = include_str!("lib.rs").replace("\r\n", "\n");
        let poller = lib.split("fn start_view_poller(").nth(1).expect("有 start_view_poller").split("\n}\n").next().unwrap();
        assert!(!poller.contains("input_consent::ask(") && !poller.contains("confirm_input") && !poller.contains("view_still_pending"), "遠端打字不再有確認框");
        assert!(poller.contains("accept_request_with(&row, &me_node, &known, &key, now_s, allow_mobile, allow_input)"), "打字開關跟驗章在同一個函式裡先後處理");
        assert!(poller.contains("let allow_input = settings.input_allowed();"), "每一輪都重讀開關");
        // 每次把字交給窗格前都重讀「允許移動設備」「允許遠端在這台打字」（關掉就結束）
        let port = lib.split("    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {").nth(1).expect("有 LiveTPort::input");
        assert!(port.contains(".view_allowed(self.mobile)") && port.contains("!st.input_allowed()"));
        let allowed = lib.split("    fn allowed(&mut self) -> bool {").nth(1).expect("有 LiveTPort::allowed").split("\n    }\n").next().unwrap();
        assert!(allowed.contains("st.input_allowed()") && allowed.contains("self.input.is_none()"), "進行中的打字也看開關，看畫面的不受影響");
        // 移動設備的範圍不再寫死只能查看
        let me = include_str!("view_stream.rs");
        let f = me.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
        assert!(!f.contains("Scope::View {"), "accept_request 不依設備種類限制範圍");
    }

    /// #1745：關著「允許遠端在這台打字」只擋打字，而且排在公鑰比對與驗章之後：
    /// 金鑰變了、驗章失敗的請求照舊用自己的原因被拒（不管開關開或關），不會被「沒開啟遠端打字」蓋掉
    #[test]
    fn 遠端打字開關_只擋打字_金鑰對不上仍然被拒() {
        use crate::view_handshake::Scope;
        use serde_json::json;
        let (dd, td, ed) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
        let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
        let evil = crate::device_id::load_or_create(ed.path(), &crate::auth::PlainFile).unwrap();
        let now = 1_800_000_000i64;
        let row_of = |scope: Scope, signer: &crate::device_id::DeviceKey| {
            let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope, expires_s: now + 60 };
            let (eph, sig) = crate::view_handshake::d_start(signer, &s, now).unwrap();
            let mut row = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": signer.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
            if scope == Scope::Input {
                row["scope"] = json!("input");
            }
            row
        };
        let known = crate::device_id::KnownPeers::default();
        // 開關開著（預設）：打字直接接受，不需要任何確認；看畫面也照常
        for scope in [Scope::View, Scope::Input] {
            assert_eq!(accept_request_with(&row_of(scope, &d), "t", &known, &t, now, true, true).unwrap().session.scope, scope);
        }
        // 開關關著：打字被拒（InputOff），看畫面照常
        assert!(matches!(accept_request_with(&row_of(Scope::Input, &d), "t", &known, &t, now, true, false), Err(Refused::InputOff)));
        assert_eq!(accept_request_with(&row_of(Scope::View, &d), "t", &known, &t, now, true, false).unwrap().session.scope, Scope::View);
        // 預設的 accept_request（開關開著）和舊行為一樣
        assert!(accept_request(&row_of(Scope::Input, &d), "t", &known, &t, now, true).is_ok());
        // 本機已經記住 d 的公鑰；另一把金鑰冒名送來：不管開關開或關，都是 KeyChanged，不會變成 InputOff 或被接受
        let mut known = crate::device_id::KnownPeers::default();
        known.remember("d", "工作機", &d.public_b64(), 1).unwrap();
        for allow_input in [true, false] {
            let r = accept_request_with(&row_of(Scope::Input, &evil), "t", &known, &t, now, true, allow_input);
            assert!(matches!(r, Err(Refused::KeyChanged { .. })), "金鑰變了照樣拒絕（allow_input={allow_input}）：{:?}", r.as_ref().err());
        }
        // 公鑰對得上、但簽章被改過（換了視窗名）：驗章失敗，同樣不是 InputOff
        for allow_input in [true, false] {
            let mut forged = row_of(Scope::Input, &d);
            forged["window_name"] = json!("別的視窗");
            let r = accept_request_with(&forged, "t", &known, &t, now, true, allow_input);
            assert!(matches!(r, Err(Refused::Bad(_))), "驗章失敗照樣拒絕（allow_input={allow_input}）：{:?}", r.as_ref().err());
        }
        // 本機有記住且金鑰對得上、開關關著：才是 InputOff
        assert!(matches!(accept_request_with(&row_of(Scope::Input, &d), "t", &known, &t, now, true, false), Err(Refused::InputOff)));
        assert_eq!(INPUT_OFF, "input_off");
    }

    #[test]
    fn 守門_移動設備被擋也在記住對方和驗章之前_查看打字都一樣() {
        let src = include_str!("view_stream.rs");
        let f = src.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
        let block = f.find("if mobile && !allow_mobile {").expect("有擋移動設備");
        assert!(block < f.find("known.check(").unwrap() && block < f.find("t_accept(").unwrap(), "先擋，再 TOFU、驗章");
        assert!(!f[..block].contains("scope =="), "擋移動設備不看範圍");
    }

    #[test]
    fn 打字_收到的字依序交出_確認放進下一幅_出錯就結束() {
        struct Typing {
            inner: Fake,
            acks: Vec<Result<Option<u64>, End>>,
            sleeps: Vec<u64>,
        }
        impl TPort for Typing {
            fn window_ok(&mut self) -> bool {
                self.inner.window_ok()
            }
            fn notify(&mut self) -> Result<(), String> {
                self.inner.notify()
            }
            fn set_watching(&mut self, on: bool) {
                self.inner.set_watching(on)
            }
            fn frame(&mut self) -> Result<Frame, String> {
                self.inner.frame()
            }
            fn ctl(&mut self) -> Result<Ctl, String> {
                self.inner.ctl()
            }
            fn send(&mut self, wire: &str) -> Result<(), String> {
                self.inner.send(wire)
            }
            fn stop_requested(&mut self) -> bool {
                self.inner.stop_requested()
            }
            fn allowed(&mut self) -> bool {
                self.inner.allowed()
            }
            fn now_ms(&mut self) -> u64 {
                self.inner.now_ms()
            }
            fn sleep_ms(&mut self, ms: u64) {
                self.sleeps.push(ms);
                self.inner.sleep_ms(ms)
            }
            fn log(&mut self, line: &str) {
                self.inner.log(line)
            }
            fn input(&mut self, _now_ms: u64) -> Result<Option<u64>, End> {
                if self.acks.is_empty() {
                    Err(End::InputIdle)
                } else {
                    self.acks.remove(0)
                }
            }
        }
        let (tk, dk) = pair();
        let s = Session { scope: crate::view_handshake::Scope::Input, ..session() };
        let mut p = Typing { inner: fake(), acks: vec![Ok(Some(1)), Ok(Some(2)), Err(End::InputStopped)], sleeps: Vec::new() };
        assert_eq!(run_t(&s, tk, &mut p), End::InputStopped);
        let mut rx = DReceiver::new(dk, &s.id);
        let acks: Vec<Option<u64>> = p.inner.sent.iter().filter_map(|w| match rx.receive(w) {
            Received::Frame(_, f) => Some(f.ack),
            _ => None,
        }).collect();
        assert_eq!(acks.first().copied().flatten(), Some(1), "確認跟著畫面幀：{acks:?}");
        assert!(acks.contains(&Some(2)), "確認變了就算畫面沒變也要再送一幅：{acks:?}");
        assert!(p.sleeps.iter().all(|&ms| ms == INPUT_FRAME_EVERY_MS), "打字時看得比較勤");
        assert_eq!(End::InputStopped.reason(), Some("failed"));
        assert_eq!(End::HeldPrompt.reason(), Some("held_prompt"), "#1254：窗格停在外來訊息的確認框");
        assert_eq!(End::InputIdle.reason(), Some("target_ended"));
    }

    #[test]
    fn 看畫面的幀沒有確認欄位_和以前一樣() {
        let f = frame("x");
        let j = serde_json::to_string(&f).unwrap();
        assert!(!j.contains("ack"), "{j}");
        let back: Frame = serde_json::from_str(r#"{"text":"x","cursor_x":1,"cursor_y":2,"cols":120,"rows":40}"#).unwrap();
        assert_eq!(back, f, "舊的幀照樣解得開");
    }

    #[test]
    fn 按鍵被拿掉的次數跟著畫面幀_沒拿掉過就沒有這一欄_舊的幀照樣解得開() {
        let mut f = frame("x");
        assert!(!serde_json::to_string(&f).unwrap().contains("keys_dropped"), "沒拿掉過：沒有這一欄（舊的一端看到的跟以前一樣）");
        f.keys_dropped = Some(2);
        let j = serde_json::to_string(&f).unwrap();
        assert!(j.contains(r#""keys_dropped":2"#), "{j}");
        assert_eq!(serde_json::from_str::<Frame>(&j).unwrap(), f);
    }

    #[test]
    fn 守門_遠端打字_enter_前補間隔_拿掉按鍵要記下來告訴_d() {
        // #1512 B：同一輪收進來的字一口氣交給窗格，字和 Enter 之間的間隔要由電腦這頭補；畫面需要人確認時拿掉的按鍵要記下來，跟著畫面幀告訴 D
        let lib = include_str!("lib.rs").replace("\r\n", "\n");
        let port = lib.split("    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {").nth(1).expect("有 LiveTPort::input");
        let port = &port[..port.find("\n    }\n").unwrap()];
        let gap = port.find("enter_wait_ms(").expect("Enter 前算要等多久");
        let send = port.find(".view_input(&pane, d, k.p)").expect("交給窗格");
        assert!(gap < send, "等完才交");
        assert!(port.find("remote_input_guard(").unwrap() < send, "交之前照樣重讀畫面（單鍵也一樣，不另開入口）");
        assert!(port.contains("self.keys_dropped += 1"), "拿掉了要記");
        // 貼上結尾換行只在手機遠端打字拿掉（#1561 必修②）；共用的 view_input 不拿
        assert!(port.contains("let d = if k.p && self.mobile {") && port.contains("trim_paste_tail(d)"), "只有手機的貼上才拿掉結尾換行");
        let term = include_str!("launch/term.rs").replace("\r\n", "\n");
        let vi = term.split("pub fn view_input(").nth(1).unwrap().split("pub fn remote_input_guard").next().unwrap();
        assert!(!vi.contains("trim_paste_tail"), "本機看終端共用的入口不動貼上的內容");
        assert!(lib.contains(r#""keys_dropped": f.keys_dropped"#), "D 收到的幀把這個數字交給畫面");
    }

    #[test]
    fn 傳輸沒接上就送不出去() {
        assert!(NoTransport.send("x").is_err());
    }

    /// 從一段程式碼找出 get("鍵")／field("鍵")／s("鍵") 讀的鍵
    fn read_keys(code: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut rest = code;
        while let Some(i) = rest.find("(\"") {
            let before = &rest[..i];
            let name: String = before.chars().rev().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<Vec<_>>().into_iter().rev().collect();
            let after = &rest[i + 2..];
            if let Some(j) = after.find('"') {
                let key = &after[..j];
                if ["get", "field", "s"].contains(&name.as_str()) && !key.is_empty() && key.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                    out.push(key.to_string());
                }
            }
            rest = after;
        }
        out
    }

    /// 取一個函式的本體：頂層函式到 "\n}"，方法到 "\n    }"
    fn fn_body<'a>(src: &'a str, head: &str, method: bool) -> &'a str {
        let src_from = &src[src.find(head).unwrap_or_else(|| panic!("找不到 {head}"))..];
        let end = if method { "\n    }" } else { "\n}" };
        &src_from[..src_from.find(end).unwrap_or(src_from.len())]
    }

    #[test]
    fn 契約_電腦端讀的後台欄位都在共用清單裡() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../../../supabase/functions/_shared/term_view_contract.json")).unwrap();
        let listed = |k: &str| -> Vec<String> { contract[k].as_array().unwrap_or_else(|| panic!("清單少了 {k}")).iter().map(|v| v.as_str().unwrap().to_string()).collect() };
        let lib = include_str!("lib.rs").replace("\r\n", "\n");
        let me = include_str!("view_stream.rs").replace("\r\n", "\n");
        let remote = include_str!("view_remote.rs").replace("\r\n", "\n");
        let cases: [(&str, String); 6] = [
            ("term_view_start", fn_body(&include_str!("view_d.rs").replace("\r\n", "\n"), "async fn begin_on<", false).to_string()),
            ("term_view_report", fn_body(&remote, "pub fn step_of(", false).to_string()),
            ("term_view_pending.requests[]", fn_body(&me, "pub fn accept_request_with(", false).to_string()),
            ("term_view_pending.active[]", fn_body(&me, "pub fn ctl_from_active(", false).to_string()),
            ("term_view_notice", fn_body(&lib, "    fn notify(&mut self)", true).to_string()),
            ("term_view_pending", fn_body(&lib, "    fn ctl(&mut self)", true).to_string()),
        ];
        for (action, code) in cases {
            let keys = read_keys(&code);
            assert!(!keys.is_empty(), "{action}：找不到讀欄位的程式，守門失效");
            let ok = listed(action);
            for k in keys {
                assert!(ok.contains(&k), "{action} 讀了 {k}，但共用清單沒有（Edge 不一定會回）");
            }
        }
        // 被看的那台領請求時讀的
        let poll = fn_body(&lib, "fn start_view_poller(", false);
        let mut ok = listed("term_view_pending");
        ok.extend(listed("term_view_pending.requests[]"));
        for k in read_keys(poll) {
            assert!(ok.contains(&k), "start_view_poller 讀了 {k}，但共用清單沒有");
        }
    }
}
