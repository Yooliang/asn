//! T（被看／被打字的那台）的外部動作（#2863 (4)：從 `lib/view_poller.rs` 搬出來，不掛 gui，視窗版與無視窗版同一份）。
//! 畫面、打字、本機開關的檢查都在這裡；各版本不同的只有 [`PortShell`]（怎麼等非同步、「正在被看」怎麼讓本人知道、記錄寫到哪）。
use crate::launch::term::TermService;
use crate::launch::wezterm::{Fs, Runner};
use crate::partner::id::PartnerId;
use crate::relay::Relay;
use crate::{auth, bell, bridge, launch, view_frame, view_input, view_poll, view_stream};
use serde_json::Value;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// 一條被看的連線：（誰、哪個視窗、本人按結束、是不是打字、夥伴代號）
pub type Watch = (String, String, Arc<AtomicBool>, bool, Option<PartnerId>);

/// 各版本不同的那幾件事
pub trait PortShell {
    /// 在觀看的那條執行緒上等一件非同步的事做完
    fn block_on<F: std::future::Future>(&self, f: F) -> F::Output;
    /// 讓本人知道有人開始（或不再）看這台
    fn set_watching(&self, on: bool, id: &str, entry: Watch);
    /// 寫一行紀錄。呼叫端只給次數、長度與固定代號，不給打的字與畫面
    fn log(&self, line: &str);
}

/// T（被看／被打字的那台）的外部動作：讀窗格畫面、經即時頻道把加密的畫面送給 D、查控制面和本機「允許其他設備替這台開新視窗」、打字時把字交給窗格。
/// 沒有即時頻道（`out` 是 None）時畫面送不出去，T 超過時限會自己停
pub struct LiveTPort<S: PortShell, R: Runner = crate::launch::wezterm::RealRunner, F: Fs = crate::launch::wezterm::RealFs> {
    pub(super) shell: S,
    pub(super) relay: Arc<Relay>,
    pub(super) terms: Arc<TermService<R, F>>,
    pub(super) data_dir: std::path::PathBuf,
    pub(super) id: String,
    pub(super) who: String,
    pub(super) window: String,
    /// 被看的夥伴代號（後台那一筆記的；舊列沒有就是 None）：只給畫面認是哪位夥伴，不參與任何判斷
    pub(super) partner_id: Option<PartnerId>,
    pub(super) stop: Arc<std::sync::atomic::AtomicBool>,
    /// 送畫面的頻道（要回條）。丟掉它頻道就收掉；沒有即時頻道時是 None，一律送不出去
    pub(super) out: Option<tokio::sync::mpsc::Sender<bell::Outbound>>,
    /// 打字（0.2.10）：頻道收到的字先放這裡排好順序；看畫面時是 None
    pub(super) input: Option<Arc<std::sync::Mutex<view_input::TInput>>>,
    /// 這次一共交給窗格幾個字（只記數量，內容不記）
    pub(super) typed: u64,
    /// 看的那台是移動設備（後台登記的平台）：本機關掉「允許移動設備查看終端」時，進行中的也要結束
    pub(super) mobile: bool,
    /// 上一段一般的字交給窗格的時間：緊接著的 Enter 要隔 ENTER_GAP_MS 再交（#1512 B）
    pub(super) last_text_at: Option<u64>,
    /// 這次打字有幾批按鍵因為畫面需要人確認而被拿掉（跟著畫面幀告訴 D，#1512 B）
    pub(super) keys_dropped: u64,
    /// 上一個收到的是不是一段字：換帳號的選單上，緊跟在字後面的 Enter 不交（#2725）
    pub(super) after_text: bool,
}

impl<S: PortShell, R: Runner, F: Fs> LiveTPort<S, R, F> {
    pub fn new(shell: S, relay: Arc<Relay>, terms: Arc<TermService<R, F>>, data_dir: std::path::PathBuf, a: view_poll::PortArgs) -> Self {
        LiveTPort { shell, relay, terms, data_dir, id: a.id, who: a.who, window: a.window, partner_id: a.partner_id, stop: a.stop, out: a.out, input: a.input, typed: 0, mobile: a.mobile, last_text_at: None, keys_dropped: 0, after_text: false }
    }
}

impl<S: PortShell, R: Runner, F: Fs> view_stream::TPort for LiveTPort<S, R, F> {
    fn window_ok(&mut self) -> bool {
        self.terms.partner_term_id(&self.window).and_then(|id| self.terms.view_meta(&id)).is_ok()
    }
    fn notify(&mut self) -> Result<(), String> {
        let v = self.shell.block_on(self.relay.api("term_view_notice", Some(serde_json::json!({ "id": self.id }))))?;
        match v.get("notify").and_then(Value::as_str) {
            Some("sent") => Ok(()),
            _ => Err("通知沒有送出".into()),
        }
    }
    fn set_watching(&mut self, on: bool) {
        self.shell.set_watching(on, &self.id, (self.who.clone(), self.window.clone(), self.stop.clone(), self.input.is_some(), self.partner_id.clone()));
    }
    fn frame(&mut self) -> Result<view_stream::Frame, String> {
        let (text, m) = launch::term_port::read_screen(&*self.terms, &self.window, launch::term::REMOTE_META_MAX_AGE)?;
        Ok(view_stream::Frame { text, cursor_x: m.cursor_x, cursor_y: m.cursor_y, cols: m.cols, rows: m.rows, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<view_stream::Ctl, String> {
        let v = self.shell.block_on(self.relay.api("term_view_pending", Some(serde_json::json!({}))))?;
        let active = v.get("active").and_then(Value::as_array).ok_or("後台回的資料不對")?;
        Ok(view_stream::ctl_from_active(active, &self.id))
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        self.shell.block_on(bell::send_via(tx, "frame", serde_json::json!({ "w": wire })))
    }
    fn send_end(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        self.shell.block_on(bell::send_via(tx, view_frame::END_NOTICE_EVENT, serde_json::json!({ "w": wire })))
    }
    fn stop_requested(&mut self) -> bool {
        self.stop.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn allowed(&mut self) -> bool {
        // 本人在這台關掉「允許其他設備替這台開新視窗」，或（看的是移動設備時）關掉「允許移動設備查看終端」：進行中的觀看也要結束。
        // 打字的工作階段另外看「允許遠端在這台打字」（#1745）：關掉就結束，看畫面的不受影響
        let st = bridge::read_settings(&self.data_dir);
        st.view_allowed(self.mobile) && (self.input.is_none() || st.input_allowed())
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn log(&mut self, line: &str) {
        self.shell.log(line);
    }
    fn keys_dropped(&mut self) -> Option<u64> {
        (self.keys_dropped > 0).then_some(self.keys_dropped)
    }
    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {
        let Some(inp) = self.input.clone() else { return Ok(None) };
        let taken = inp.lock().unwrap_or_else(|e| e.into_inner()).take(now_ms);
        let keys = match taken {
            Ok(k) => k,
            Err(e) => {
                let line = format!("view {}: input end {} typed={}", self.id, e.label(), self.typed);
                view_stream::TPort::log(self, &line);
                return Err(e.end());
            }
        };
        if !keys.is_empty() {
            // 本人在這台關掉「允許其他設備替這台開新視窗」或「允許遠端在這台打字」：字不再交給窗格，馬上結束（不等下一次查控制面）
            let st = bridge::read_settings(&self.data_dir);
            if !st.view_allowed(self.mobile) || !st.input_allowed() {
                let line = format!("view {}: input end not_allowed typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::NotAllowed);
            }
            // 和本機看畫面打字同一個入口：按鍵規則、貼上清理、接手的窗格不給、資料夾要有授權
            let pane = self.terms.partner_term_id(&self.window).map_err(|_| view_stream::End::Failed)?;
            // #1254：交之前重讀畫面。停在外來訊息的確認框就結束（一個字都不交）；Claude 停在認不出的選單只交文字
            let guard = self.terms.remote_input_guard(&pane);
            if guard == launch::term::RemoteGuard::HeldPrompt {
                let line = format!("view {}: input end held_prompt typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::HeldPrompt);
            }
            // 每一顆交什麼由守門決定（只交文字、只交 ↑ ↓ Enter 等，#2725）；這裡照回傳的交
            let batch: Vec<(&str, bool)> = keys.iter().map(|k| (k.d.as_str(), k.p)).collect();
            let guarded = launch::term::guard_batch(guard, &batch, self.after_text);
            self.after_text = guarded.after_text;
            for (k, d) in keys.iter().zip(&guarded.send) {
                let Some(d) = d.as_deref() else { continue };
                // 手機遠端打字的貼上：結尾的換行拿掉（#1512 B）。放在貼上模式裡不會送出，只會留在輸入欄；要送出另外按 Enter。
                // 只動手機這條路（#1561 asn真 審查必修②）：電腦看別台、電腦本機看終端的貼上照原樣
                let tail_trimmed;
                let d = if k.p && self.mobile {
                    tail_trimmed = launch::term_view::trim_paste_tail(d);
                    if tail_trimmed.is_empty() {
                        continue;
                    }
                    tail_trimmed
                } else {
                    d
                };
                // 一段字和緊接著的 Enter 分開交：同一輪收進來的字會一口氣交出去，間隔由這頭補（#1512 B）
                if !k.p && launch::term_view::is_enter_key(d) {
                    let wait = launch::term_view::enter_wait_ms(self.last_text_at, auth::now_ms());
                    if wait > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(wait));
                    }
                }
                if self.terms.view_input(&pane, d, k.p).is_err() {
                    let line = format!("view {}: input refused typed={}", self.id, self.typed);
                    view_stream::TPort::log(self, &line);
                    return Err(view_stream::End::InputStopped);
                }
                self.typed += d.chars().count() as u64;
                if k.p || launch::term_view::is_text_key(d) {
                    self.last_text_at = Some(auth::now_ms());
                }
            }
            if guarded.stripped {
                self.keys_dropped += 1;
                let why = if guard == launch::term::RemoteGuard::MenuKeys { "menu_keys (另一個帳號的選單：只交 ↑ ↓ 和單獨按的 Enter)" } else { "text_only (認不出的選單：只交文字，不交 Enter 和方向鍵)" };
                let line = format!("view {}: input {why}", self.id);
                view_stream::TPort::log(self, &line);
            }
        }
        let applied = inp.lock().unwrap_or_else(|e| e.into_inner()).applied();
        Ok(Some(applied))
    }
}
