//! 多視窗：每個好友一扇對話、右下角提示視窗（置頂、不搶焦點、不進工作列、透明）、震動（真的移動視窗）、
//! 視窗按鈕（最小化／最大化／關閉）與 --shot 的螢幕擷取。
use crate::hex_lower::hex_of;
use crate::nowin::NoWindow;
use crate::{App, BROWSER_ARGS};
use crate::settings::ui_scale::{main_min, CHAT_MIN, FP_SHOW_MIN, PANEL_MIN};
use serde::Deserialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

const TOAST_W: f64 = 270.0;
const TOAST_H: f64 = 96.0;
const TOAST_GAP: f64 = 8.0;
const TOAST_MAX: usize = 3;
const TOAST_MS: u64 = 4000;
/// 安裝並登入的常駐進度小窗（#650 E1）
const PROG_W: f64 = 360.0;
const PROG_H: f64 = 208.0;
const PROG_LABEL: &str = "setup-progress";
/// 第幾輪：每次開小窗加一。結束後的自動關窗要帶著自己那一輪的編號，編號不同就不關（新的一輪已經接手）
static PROG_ROUND: AtomicU64 = AtomicU64::new(0);
/// 做完之後多久自己關（秒）
pub const PROG_DONE_SECS: u64 = 8;

/// 小窗的位置（物理像素）：貼工作區右下角，疊在 3 個提示視窗的位置之上，永遠不會跟任何一個提示重疊
pub fn progress_origin(wa_x: i32, wa_y: i32, wa_w: i32, wa_h: i32, sf: f64) -> (i32, i32) {
    let (pw, ph, th, gap) = ((PROG_W * sf) as i32, (PROG_H * sf) as i32, (TOAST_H * sf) as i32, (TOAST_GAP * sf) as i32);
    (wa_x + wa_w - pw - gap, wa_y + wa_h - (th + gap) * TOAST_MAX as i32 - ph - gap)
}

static PROG_LAST: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());
static PROG_JOB: Mutex<Option<Job>> = Mutex::new(None);

fn is_current_round(round: u64) -> bool {
    PROG_ROUND.load(Ordering::SeqCst) == round
}

/// 記下最新的進度事件：只留一個；結果（done）出來之後，晚到的進度不蓋掉結果
fn record_progress(ev: &serde_json::Value) {
    let mut last = PROG_LAST.lock().unwrap();
    if !last.first().is_some_and(|e| e["phase"] == "done") {
        last.clear();
        last.push(ev.clone());
    }
}

pub fn progress_emit(app: &AppHandle, ev: serde_json::Value) {
    record_progress(&ev);
    tell_progress(app, ev);
}

fn tell_progress(app: &AppHandle, ev: serde_json::Value) {
    let _ = app.emit("agent-setup", ev);
}

#[tauri::command]
pub fn setup_progress_snapshot() -> Vec<serde_json::Value> {
    let job = PROG_JOB.lock().unwrap().as_ref().map(|j| j.event("job"));
    job.into_iter().chain(PROG_LAST.lock().unwrap().iter().cloned()).collect()
}

pub fn open_setup_progress(app: &AppHandle, job: Job) -> Result<u64, String> {
    let round = PROG_ROUND.fetch_add(1, Ordering::SeqCst) + 1;
    let reset = job.event("reset");
    PROG_LAST.lock().unwrap().clear();
    *PROG_JOB.lock().unwrap() = Some(job);
    if let Some(w) = app.get_webview_window(PROG_LABEL) {
        tell_progress(app, reset);
        let _ = w.show();
        return Ok(round);
    }
    let origin = app.primary_monitor().ok().flatten().map(|m| {
        let wa = m.work_area();
        let sf = m.scale_factor();
        let (x, y) = progress_origin(wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32, sf);
        (x, y, sf)
    });
    let progress = WebviewWindowBuilder::new(app, PROG_LABEL, WebviewUrl::App("pages/setup-progress/setup-progress.html".into()));
    let mut builder = fixed(progress, (PROG_W, PROG_H))
        .title("ASN 安裝並登入")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(cfg!(windows))   // 見 show_toast：Windows 要在建窗當下顯示才不會搶焦點
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS);
    if let Some((x, y, sf)) = origin {
        builder = builder.position(x as f64 / sf, y as f64 / sf);
    }
    let w = builder.build().map_err(|e| e.to_string())?;
    if let Some((x, y, _)) = origin {
        let _ = w.set_position(PhysicalPosition::new(x, y));   // 建窗時的位置是邏輯座標；多螢幕縮放不同時這裡校正
    }
    if !cfg!(windows) {
        let _ = w.show();
    }
    tell_progress(app, reset);
    Ok(round)
}

/// 關小窗；只有編號還是這一輪才關（新的一輪已經開始就不動它）
pub fn close_setup_progress(app: &AppHandle, round: u64) {
    if !is_current_round(round) {
        return;
    }
    if let Some(w) = app.get_webview_window(PROG_LABEL) {
        let _ = w.close();
    }
}

#[derive(Default)]
pub struct Slots(Mutex<[bool; TOAST_MAX]>);

/// 已經畫完（頁面回報過 `toast_painted`）的提示視窗 label；視窗關閉時清掉（#1953）
#[derive(Default)]
pub struct Painted(Mutex<HashSet<String>>);

impl Painted {
    fn mark(&self, label: &str) { self.0.lock().unwrap().insert(label.to_string()); }
    fn forget(&self, label: &str) { self.0.lock().unwrap().remove(label); }
    fn has(&self, label: &str) -> bool { self.0.lock().unwrap().contains(label) }
}

/// 提示頁掛載並等過兩個畫面更新後呼叫：回報「這扇已經畫出內容」。--shot 截圖前靠它判斷能不能拍
#[tauri::command]
pub fn toast_painted(window: Window, painted: State<'_, Painted>) {
    if window.label().starts_with("toast-") { painted.mark(window.label()); }
}

const PAINT_WAIT_MS: u64 = 10_000;
const PAINT_POLL_MS: u64 = 100;

/// 等 `open()` 列出的每一扇都 `painted(label)` 為真，最多等 `max`；回傳逾時時還沒畫好的 label（全好就是空的）。
/// 逾時不當錯誤：照常擷取，由測試門檻判定；沒畫好的是哪一扇寫進 log
async fn wait_all_painted(open: impl Fn() -> Vec<String>, painted: impl Fn(&str) -> bool, max: Duration, poll: Duration) -> Vec<String> {
    let t0 = std::time::Instant::now();
    loop {
        let waiting: Vec<String> = open().into_iter().filter(|l| !painted(l)).collect();
        if waiting.is_empty() { return waiting }
        if t0.elapsed() >= max {
            elog!("[shot] 等了 {}ms 仍沒畫好的提示視窗：{}", t0.elapsed().as_millis(), waiting.join("、"));
            return waiting;
        }
        tokio::time::sleep(poll).await;
    }
}

/// 視窗外框：false＝自訂（ASN 自己畫 Aero 風標題列與邊框，預設）、true＝Windows 原生。
/// 開機時讀資料夾裡 asn-me.json 的 frame 欄位（前端存的設定），之後由設定頁透過 set_frame 即時改。
#[derive(Default)]
pub struct Frame(pub AtomicBool);

/// 開機：照存檔設定主視窗的外框（視窗是由 tauri.conf 建的，預設無邊框）
pub fn init_frame(app: &AppHandle, native: bool) {
    app.state::<Frame>().0.store(native, Ordering::Relaxed);
    if native {
        if let Some(w) = app.get_webview_window("list") {
            let _ = w.set_decorations(true);
        }
    }
}

/// 目前是不是原生外框（每扇視窗載入時問一次，決定要不要藏自畫的標題列）
#[tauri::command]
pub fn frame_native(frame: State<'_, Frame>) -> bool {
    frame.0.load(Ordering::Relaxed)
}

pub fn decorations_for(label: &str, native: bool) -> bool {
    native && (label == "list" || label.starts_with("chat-") || is_panel_label(label))
}

/// 設定頁切換外框：名單、對話視窗立刻改，之後開的視窗也照這個；提示視窗永遠無邊框
#[tauri::command]
pub fn set_frame(app: AppHandle, frame: State<'_, Frame>, native: bool) {
    frame.0.store(native, Ordering::Relaxed);
    for (label, w) in app.webview_windows() {
        if decorations_for(&label, true) {
            let _ = w.set_decorations(native);
        }
    }
    let _ = app.emit("asn:frame", native);
}

/// 對話視窗標籤：好友 id 的 UTF-8 位元組轉十六進位（標籤只允許英數與 -/:_）
pub fn chat_label(id: &str) -> String {
    format!("chat-{}", hex_of(id.as_bytes()))
}

fn q(s: &str) -> String {
    crate::relay::encode_component(s)
}

#[tauri::command]
pub async fn open_chat(app: AppHandle, frame: State<'_, Frame>, id: String, title: String) -> Result<(), String> {
    let label = chat_label(&id);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    // 有多扇對話時錯開位置，不要疊在一起
    let n = app.webview_windows().keys().filter(|k| k.starts_with("chat-")).count() as f64;
    let mut b = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(format!("pages/chat/chat.html?id={}", q(&id)).into()))
        .title(title)
        .inner_size(720.0, 600.0)
        .min_inner_size(CHAT_MIN.0, CHAT_MIN.1)
        .decorations(frame.0.load(Ordering::Relaxed))
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS);
    b = if n == 0.0 { b.center() } else { b.position(120.0 + 28.0 * n, 80.0 + 28.0 * n) };
    b.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// 用 panel.html 的獨立視窗：指引、設定（分離模式的聊天窗，每種各一扇，內容由名單視窗用事件換），
/// 以及手機核對指紋時自動跳出的 QR Code 視窗（fpshow，#1863；只由背景的領取迴圈開關）
const PANEL_KINDS: [&str; 3] = ["guide", "setting", "fpshow"];
/// 能在整合模式變成分頁、會記進分頁的只有指引與設定；fpshow 不是分頁，也不能由畫面叫開
const DOCKABLE_PANELS: [&str; 2] = ["guide", "setting"];
/// 手機核對指紋時跳出的 QR Code 視窗（#1863）
pub const FP_SHOW_LABEL: &str = "panel-fpshow";

/// 視窗的標籤；種類不認得就 None
pub fn panel_label(kind: &str) -> Option<String> {
    PANEL_KINDS.contains(&kind).then(|| format!("panel-{kind}"))
}

/// 視窗標籤是不是 panel.html 開的視窗（指引、設定、核對指紋的 QR Code）
pub fn is_panel_label(label: &str) -> bool {
    label.strip_prefix("panel-").is_some_and(|k| PANEL_KINDS.contains(&k)) || is_fp_show_label(label)
}

/// 核對指紋 QR Code 視窗的標籤：panel-fpshow 或 panel-fpshow-<第幾扇>。每開一扇新的就換一個編號，
/// 這樣正在關的舊窗不會被新請求拿來用，舊窗晚到的關閉事件也對不上新窗（#1863 一審）
pub fn is_fp_show_label(label: &str) -> bool {
    label == FP_SHOW_LABEL || label.strip_prefix("panel-fpshow-").is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
}

/// 目前開著的 QR Code 視窗標籤（關窗時就清掉，之後的新請求一定開新的一扇）
static FP_SHOW_CUR: Mutex<Option<String>> = Mutex::new(None);
static FP_SHOW_GEN: AtomicU64 = AtomicU64::new(0);

/// 開（或叫出）手機核對用的 QR Code 視窗（#1863）：已開著就把新的請求編號與到期時間交給它並叫到前面；沒開就置頂開在螢幕中央。
/// 網址只帶請求編號與到期時間（毫秒），QR 的內容由視窗自己向本機要（device_own_fingerprint_qr）
pub fn open_fp_show(app: &AppHandle, id: &str, until_ms: u64) -> Result<String, String> {
    let cur = FP_SHOW_CUR.lock().unwrap().clone();
    if let Some((label, win)) = cur.and_then(|l| app.get_webview_window(&l).map(|w| (l, w))) {
        let _ = app.emit_to(label.as_str(), "asn:fpshow", serde_json::json!({ "id": id, "until": until_ms }));
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(label);
    }
    let label = format!("{FP_SHOW_LABEL}-{}", FP_SHOW_GEN.fetch_add(1, Ordering::Relaxed) + 1);
    let native = app.try_state::<Frame>().map(|f| f.0.load(Ordering::Relaxed)).unwrap_or(false);
    WebviewWindowBuilder::new(app, &label, WebviewUrl::App(format!("pages/panel/panel.html?kind=fpshow&id={}&until={until_ms}", q(id)).into()))
        .title("核對這台電腦")
        .inner_size(480.0, 540.0)
        .min_inner_size(FP_SHOW_MIN.0, FP_SHOW_MIN.1)
        .decorations(native)
        .always_on_top(true)
        .focused(true)
        .center()
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS)
        .build()
        .map_err(|e| e.to_string())?;
    *FP_SHOW_CUR.lock().unwrap() = Some(label.clone());
    Ok(label)
}

/// 關掉手機核對用的 QR Code 視窗（沒開著就什麼都不做）。先把「目前視窗」清掉，晚一點才銷毀的舊窗之後不會再被拿來用
pub fn close_fp_show(app: &AppHandle) {
    let cur = FP_SHOW_CUR.lock().unwrap().take();
    if let Some(win) = cur.and_then(|l| app.get_webview_window(&l)) {
        let _ = win.close();
    }
}

/// 某扇 QR Code 視窗銷毀了：若它還是「目前視窗」（本人自己關的）就清掉
pub fn fp_show_destroyed(label: &str) {
    let mut cur = FP_SHOW_CUR.lock().unwrap();
    if cur.as_deref() == Some(label) {
        *cur = None;
    }
}

/// 開（或叫出）指引／設定視窗：已開著就只換標題並叫到前面，內容由前端用 asn:panel 事件換；沒開就照記住的大小開新的
#[tauri::command]
pub async fn open_panel(app: AppHandle, frame: State<'_, Frame>, kind: String, title: String, w: f64, h: f64) -> Result<(), String> {
    let label = panel_label(&kind).filter(|_| DOCKABLE_PANELS.contains(&kind.as_str())).ok_or("不認得的視窗種類")?;
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.set_title(&title);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let (w, h) = (w.clamp(360.0, 8000.0), h.clamp(320.0, 8000.0));
    let mut b = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(format!("pages/panel/panel.html?kind={kind}").into()))
        .title(title)
        .inner_size(w, h)
        .min_inner_size(PANEL_MIN.0, PANEL_MIN.1)
        .decorations(frame.0.load(Ordering::Relaxed))
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS);
    b = if kind == "guide" { b.position(140.0, 100.0) } else { b.position(200.0, 130.0) };
    let win = b.build().map_err(|e| e.to_string())?;
    fit_screen::place_on_screen(&win, (w, h), false);
    Ok(())
}

/// 關掉指引、設定視窗（kind 給了只關那一種），回傳原本開著的種類（整合模式切換時前端把它們變成分頁）
#[tauri::command]
pub fn close_panels(app: AppHandle, kind: Option<String>) -> Vec<String> {
    let mut kinds = vec![];
    for (label, w) in app.webview_windows() {
        let Some(k) = label.strip_prefix("panel-").filter(|k| DOCKABLE_PANELS.contains(k)) else { continue };
        if kind.as_deref().is_some_and(|only| only != k) {
            continue;
        }
        kinds.push(k.to_string());
        let _ = w.close();
    }
    kinds.sort();
    kinds
}

/// 該好友的對話視窗是否開著且沒最小化（來信時決定要不要未讀＋提示）
#[tauri::command]
pub fn chat_visible(app: AppHandle, id: String) -> bool {
    app.get_webview_window(&chat_label(&id)).map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true)).unwrap_or(false)
}

/// 對話視窗標籤 → 好友 id（chat_label 的反向；不合格式就 None）
pub fn chat_id_of(label: &str) -> Option<String> {
    let hex = label.strip_prefix("chat-")?;
    if hex.is_empty() || hex.len() % 2 != 0 || !hex.is_ascii() {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok()).collect();
    String::from_utf8(bytes?).ok()
}

/// 整合模式用：關掉所有對話視窗，回傳它們原本是哪些好友（前端把它們變成分頁）
#[tauri::command]
pub fn close_chats(app: AppHandle) -> Vec<String> {
    let mut ids = vec![];
    for (label, w) in app.webview_windows() {
        if let Some(id) = chat_id_of(&label) {
            ids.push(id);
            let _ = w.close();
        }
    }
    ids.sort();
    ids
}

/// 從視窗標籤清單挑出開著的對話視窗（好友 id）與指引、設定視窗（種類），各自排序（記住分頁用）
pub fn open_window_sets<'a>(labels: impl Iterator<Item = &'a str>) -> (Vec<String>, Vec<String>) {
    let (mut chats, mut panels) = (vec![], vec![]);
    for label in labels {
        if let Some(id) = chat_id_of(label) {
            chats.push(id);
        } else if let Some(k) = label.strip_prefix("panel-").filter(|k| DOCKABLE_PANELS.contains(k)) {
            panels.push(k.to_string());
        }
    }
    chats.sort();
    panels.sort();
    (chats, panels)
}

/// 目前開著的對話視窗與指引、設定視窗（不關掉）；前端存「重啟後要開回哪些視窗」
#[tauri::command]
pub fn open_windows(app: AppHandle) -> (Vec<String>, Vec<String>) {
    let wins = app.webview_windows();
    open_window_sets(wins.keys().map(|k| k.as_str()))
}

/// 主視窗（名單／整合模式的唯一視窗）是否開著且沒最小化
#[tauri::command]
pub fn main_visible(app: AppHandle) -> bool {
    app.get_webview_window("list").map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true)).unwrap_or(false)
}

#[tauri::command]
pub fn window_watched(app: AppHandle, id: Option<String>) -> bool {
    let label = id.map_or_else(|| "list".to_string(), |id| chat_label(&id));
    app.get_webview_window(&label).is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true) && crate::window_front::window_in_front(&w))
}

#[tauri::command]
pub fn show_main(app: AppHandle) {
    if let Some(w) = app.get_webview_window("list") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
pub fn main_layout(app: AppHandle, scale: State<'_, ui_scale_cmds::UiScale>, merged: bool, w: f64, h: f64, recenter: bool) {
    let Some(win) = app.get_webview_window("list") else { return };
    let (mw, mh) = main_min(merged, scale.0.load(Ordering::Relaxed));
    let (w, h) = (w.clamp(mw, 8000.0), h.clamp(mh, 8000.0));
    let _ = win.set_min_size(Some(LogicalSize::new(mw, mh)));
    fit_screen::place_on_screen(&win, (w, h), recenter);
}

#[tauri::command]
pub fn shake(app: AppHandle, id: String, main: Option<bool>) {
    let label = if main == Some(true) { "list".to_string() } else { chat_label(&id) };
    let Some(w) = app.get_webview_window(&label) else { return };
    if !movable(w.is_minimized().unwrap_or(true), w.is_maximized().unwrap_or(true), w.is_fullscreen().unwrap_or(true)) {
        return;
    }
    if !SHAKING.begin(&label) {
        return;
    }
    let Ok(origin) = w.outer_position() else { return SHAKING.end(&label) };
    std::thread::spawn(move || {
        let offs: [(i32, i32); 10] = [(-9, 4), (8, -5), (-7, -3), (7, 5), (-6, 2), (5, -4), (-4, 3), (3, -2), (-2, 1), (0, 0)];
        for (dx, dy) in offs {
            let _ = w.set_position(PhysicalPosition::new(origin.x + dx, origin.y + dy));
            std::thread::sleep(Duration::from_millis(55));
        }
        let _ = w.set_position(origin);
        SHAKING.end(&label);
    });
}

#[derive(Deserialize)]
pub struct Toast {
    cid: String,
    title: String,
    line: String,
    status: String,
    hue: f64,
    dp: String,
    /// 提示上的大頭貼：設備上傳的圖（data URL）；沒有就由提示視窗用好友 id 自己畫自動產生的那張
    av: Option<String>,
}

fn clip(s: &str, n: usize) -> String {
    let t: String = s.chars().take(n).collect();
    if s.chars().count() > n { format!("{t}…") } else { t }
}

/// 提示視窗的網址；大頭貼（av）只有通過格式與大小檢查才帶，否則不帶（提示視窗會改用自動產生的）
fn toast_url(toast: &Toast, status: &str) -> String {
    let mut url = format!(
        "pages/toast/toast.html?cid={}&title={}&line={}&status={}&hue={}&dp={}",
        q(&toast.cid), q(&clip(&toast.title, 40)), q(&clip(&toast.line, 60)), status, toast.hue as i64, q(&clip(&toast.dp, 2))
    );
    if let Some(av) = toast.av.as_deref().filter(|a| crate::avatar::validate(a).is_ok()) {
        url.push_str(&format!("&av={}", q(av)));
    }
    url
}

/// 提示視窗幾毫秒後自己關；--shot 模式回 None（不自動關，等截圖拍完由 `close_shot_toasts` 關）。
/// #1953：Windows runner 上擷取很慢，提示視窗 5.5 秒就自關，重截還沒輪到它就消失了，留下畫到一半的小圖
fn toast_auto_close_ms(shot_mode: bool) -> Option<u64> {
    if shot_mode { None } else { Some(TOAST_MS) }
}

/// --shot：截圖（含重截）全部結束後，關掉還開著的提示視窗並放掉位置
fn close_shot_toasts(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if !label.starts_with("toast-") { continue }
        let _ = w.close();   // 視窗可能剛好已被點掉；關不掉不影響截圖結果
        if let Some(slot) = label.strip_prefix("toast-").and_then(|r| r.split('-').next()).and_then(|n| n.parse::<usize>().ok()) {
            if slot < TOAST_MAX { release(app, slot); }
        }
    }
}

fn release(app: &AppHandle, slot: usize) {
    app.state::<Slots>().0.lock().unwrap()[slot] = false;
}

#[tauri::command]
pub async fn show_toast(app: AppHandle, slots: State<'_, Slots>, state: State<'_, App>, toast: Toast) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if desk_note::in_use() {
        let icon = app.default_window_icon().map(|i| desk_note::Icon { rgba: i.rgba(), width: i.width(), height: i.height() });
        return desk_note::show(&toast.cid, &clip(&toast.title, 40), &clip(&toast.line, 60), icon, TOAST_MS as i32);
    }
    let slot = {
        let mut s = slots.0.lock().unwrap();
        match s.iter().position(|u| !*u) {
            Some(i) => { s[i] = true; i }
            None => return Ok(()),   // 同時最多三則
        }
    };
    static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let label = format!("toast-{}-{}", slot, SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let status = if ["online", "busy", "away", "offline"].contains(&toast.status.as_str()) { toast.status.as_str() } else { "online" };
    let url = toast_url(&toast, status);
    // 貼工作區右下角（扣掉工作列），第 slot 則往上疊
    let origin = app.primary_monitor().ok().flatten().map(|m| {
        let sf = m.scale_factor();
        let wa = m.work_area();
        let (tw, th, gap) = ((TOAST_W * sf) as i32, (TOAST_H * sf) as i32, (TOAST_GAP * sf) as i32);
        let x = wa.position.x + wa.size.width as i32 - tw - gap;
        let y = wa.position.y + wa.size.height as i32 - (th + gap) * (slot as i32 + 1);
        (x, y, sf)
    });
    let mut builder = fixed(WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into())), (TOAST_W, TOAST_H))
        .title("ASN 提示")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        // 建窗當下就顯示：tao 只在建窗時用 SW_SHOWNOACTIVATE，建完就清掉不搶焦點的記號；之後才 show() 會走 SW_SHOW，
        // ASN 在前景時前景與輸入焦點都被這扇窗拿走，WS_EX_NOACTIVATE 也擋不住。直接呼叫 Win32 顯示則會少刷新外框，多出原生標題列。
        // 其他平台維持原本的先設位置再顯示
        .visible(cfg!(windows))
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS);
    if let Some((x, y, sf)) = origin {
        builder = builder.position(x as f64 / sf, y as f64 / sf);
    }
    // 視窗不論怎麼關（自動關、點掉、截圖後統一關）都清掉「已畫完」記錄
    let w = match builder.build() {
        Ok(w) => w,
        Err(e) => { release(&app, slot); return Err(e.to_string()); }
    };
    let (a_ev, l_ev) = (app.clone(), label.clone());
    w.on_window_event(move |ev| {
        if let WindowEvent::Destroyed = ev { a_ev.state::<Painted>().forget(&l_ev); }
    });
    if let Some((x, y, _)) = origin {
        let _ = w.set_position(PhysicalPosition::new(x, y));   // 建窗時的位置是邏輯座標；多螢幕縮放不同時這裡校正
    }
    if !cfg!(windows) {
        let _ = w.show();
    }
    // --shot 模式不自動關：截圖流程（含重截）要拍得到它，由 take_shot 拍完統一關（#1953）
    if let Some(ms) = toast_auto_close_ms(state.shot.is_some()) {
        let (a2, l2) = (app.clone(), label.clone());
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            if let Some(w) = a2.get_webview_window(&l2) { let _ = w.close(); }
            release(&a2, slot);
        });
    }
    Ok(())
}

fn ask_open(app: &AppHandle, cid: String) {
    if let Err(e) = app.emit("asn:open", serde_json::json!({ "cid": cid })) {
        elog!("從提示打開對話沒有成功：{e}");
    }
}

#[cfg(target_os = "linux")]
pub fn init_notes(app: &AppHandle) {
    let app = app.clone();
    desk_note::init(move |cid| ask_open(&app, cid));
}

#[tauri::command]
pub fn toast_click(app: AppHandle, window: Window, cid: String) {
    ask_open(&app, cid);
    let _ = window.close();
}

/// 自訂標題列的按鈕
#[tauri::command]
pub fn win_ctl(window: Window, op: String) {
    match op.as_str() {
        "min" => { let _ = window.minimize(); }
        "max" => { if window.is_maximized().unwrap_or(false) { let _ = window.unmaximize(); } else { let _ = window.maximize(); } }
        "close" => { let _ = window.close(); }
        _ => {}
    }
}

/// --shot：把名單、對話、提示三類視窗各用螢幕擷取存成 PNG（沒有 capturePage，所以用 PowerShell CopyFromScreen 抓視窗範圍）
#[tauri::command]
pub async fn take_shot(app: AppHandle, state: State<'_, App>, tab: Option<String>) -> Result<(), String> {
    let dir = state.shot.clone().ok_or("不在 --shot 模式")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let wins = app.webview_windows();
    // 名單放左、對話放右，避免互相遮住
    // 暫時置頂，才不會被使用者桌面上別的視窗蓋住而拍到別人的畫面
    if let Some(l) = wins.get("list") { let _ = l.set_position(PhysicalPosition::new(40, 40)); let _ = l.set_always_on_top(true); }
    if let Some((_, c)) = wins.iter().find(|(k, _)| k.starts_with("chat-")) { let _ = c.set_position(PhysicalPosition::new(420, 40)); let _ = c.set_always_on_top(true); }
    for (label, p) in &wins { if is_panel_label(label) { let _ = p.set_position(PhysicalPosition::new(420, 40)); let _ = p.set_always_on_top(true); } }
    tokio::time::sleep(Duration::from_millis(900)).await;
    // 先等開著的提示視窗都回報畫完（上限約 10 秒）；逾時只記 log，照常擷取，由測試門檻判定
    {
        let a = app.clone();
        wait_all_painted(
            || a.webview_windows().into_keys().filter(|l| l.starts_with("toast-")).collect(),
            |l| a.state::<Painted>().has(l),
            Duration::from_millis(PAINT_WAIT_MS),
            Duration::from_millis(PAINT_POLL_MS),
        ).await;
    }
    // 提示視窗只在這次截的是「完整一輪」（沒帶 tab）時才關：之後帶 tab 的逐頁截圖不拍提示視窗，也不需要它
    let close = tab.is_none();
    capture_then_cleanup(
        capture_until_drawn(&dir, SHOT_MIN_BYTES, shot_retry_max(shot_toast_lenient()), Duration::from_millis(SHOT_RETRY_MS), |only| {
            let (app, dir, tab) = (app.clone(), dir.clone(), tab.clone());
            async move { take_shot_capture(&app, &dir, tab, only).await }
        }),
        || if close { close_shot_toasts(&app) },
    )
    .await
}

/// 先等截圖做完，不論成敗再收尾（關提示視窗）；收尾一定排在截圖之後
async fn capture_then_cleanup<Fut, C>(capture: Fut, cleanup: C) -> Result<(), String>
where
    Fut: std::future::Future<Output = Result<(), String>>,
    C: FnOnce(),
{
    let r = capture.await;
    cleanup();
    r
}

/// 截圖檔小於這個大小，視為視窗還沒畫完（慢的機器上提示視窗常見，#1953）；只用來決定要不要重截，不是測試門檻
const SHOT_MIN_BYTES: u64 = 3000;
const SHOT_RETRY_MAX: u32 = 40;
const SHOT_RETRY_MS: u64 = 150;
/// 發版機放寬模式（#2033）的重截上限：提示視窗截圖疑似空白只警告，不值得把 e2e 的時間花在重截上
/// （Windows 每次重截約 1.2 秒，40 次約 48 秒，會把 e2e 拖到逾時）
const SHOT_RETRY_MAX_LENIENT: u32 = 8;

/// 發版 workflow 設 `ASN_SHOT_TOAST_LENIENT=1` 時，提示視窗截圖疑似空白只警告（判斷在 test/shot-png.mjs 的 checkShot）
fn shot_toast_lenient() -> bool {
    crate::flags::test_var("ASN_SHOT_TOAST_LENIENT").is_some_and(|v| v == "1")
}

fn shot_retry_max(lenient: bool) -> u32 {
    if lenient { SHOT_RETRY_MAX_LENIENT } else { SHOT_RETRY_MAX }
}

/// 截完檢查每張圖，太小的（還沒畫完）隔一小段時間只重截那幾扇，最多重試 `max_retry` 次；仍太小就照現狀交出，由測試判定
async fn capture_until_drawn<F, Fut>(dir: &Path, min_bytes: u64, max_retry: u32, gap: Duration, mut capture: F) -> Result<(), String>
where
    F: FnMut(Option<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<String>, String>>,
{
    let t0 = std::time::Instant::now();
    let mut names = capture(None).await?;
    for n in 1..=max_retry {
        names.retain(|n| std::fs::metadata(dir.join(format!("{n}.png"))).map(|m| m.len() < min_bytes).unwrap_or(true));
        if names.is_empty() { break }
        tokio::time::sleep(gap).await;
        // 重截失敗（擷取程序偶發錯誤、視窗剛好被收掉）不該讓已截到的結果作廢：停止重試，照現狀交出
        names = match capture(Some(names)).await {
            Ok(done) => done,
            Err(e) => { elog!("[shot] 重截失敗，保留已截到的圖：{e}"); break }
        };
        // 每次重截都留一行：哪幾扇、現在多大、距離第一次截多久（排查「畫不出來」還是「時間不夠」用）
        let sizes: Vec<String> = names.iter().map(|x| format!("{x}={}", std::fs::metadata(dir.join(format!("{x}.png"))).map(|m| m.len().to_string()).unwrap_or_else(|_| "無檔".into()))).collect();
        elog!("[shot] 重截 {n}：{} 耗時 {}ms", sizes.join(" "), t0.elapsed().as_millis());
    }
    Ok(())
}

#[cfg(windows)]
async fn take_shot_capture(app: &AppHandle, dir: &Path, tab: Option<String>, only: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let mut specs = vec![];
    let mut names = vec![];
    for (label, w) in app.webview_windows() {
        // 帶 tab：只拍名單視窗，檔名 tabs-<tab>（逐頁籤截圖用）；分離模式開著的指引、設定視窗另拍，檔名就是 panel-guide、panel-setting
        if tab.is_some() && label != "list" && !is_panel_label(&label) { continue }
        let name = if is_panel_label(&label) { label.clone() } else if label == "list" { tab.as_ref().map(|t| format!("tabs-{}", t.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>())).unwrap_or_else(|| "list".to_string()) } else if label.starts_with("chat-") { "chat".to_string() } else if label.starts_with("toast-") { label.clone() } else { continue };
        if only.as_ref().is_some_and(|o| !o.contains(&name)) { continue }
        if let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) {
            names.push(name.clone());
            if only.is_some() { elog!("[shot] 重截目標 {name}：visible={:?} 位置=({},{}) 大小={}x{}", w.is_visible(), p.x, p.y, s.width, s.height); }
            specs.push(format!("{name}|{}|{}|{}|{}", p.x, p.y, s.width, s.height));
        }
    }
    let script = r#"
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[Dpi]::SetProcessDPIAware() | Out-Null
foreach ($s in ($env:ASN_SPECS -split ';')) {
  if (-not $s) { continue }
  $p = $s -split '\|'
  $bmp = New-Object System.Drawing.Bitmap ([int]$p[3]), ([int]$p[4])
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen([int]$p[1], [int]$p[2], 0, 0, $bmp.Size)
  $bmp.Save((Join-Path $env:ASN_DIR ($p[0] + '.png')), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
"#;
    let status = tokio::process::Command::new("powershell").no_window()
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("ASN_SPECS", specs.join(";"))
        .env("ASN_DIR", dir)
        .status()
        .await
        .map_err(|e| e.to_string())?;
    if status.success() { Ok(names) } else { Err(format!("擷取失敗：{status}")) }
}

/// Linux：用 scrot 依視窗外框擷取（需 X11／Xvfb）；沒有 scrot 就略過 PNG，流程仍跑完。
#[cfg(not(windows))]
async fn take_shot_capture(app: &AppHandle, dir: &Path, tab: Option<String>, only: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let scrot = which_scrot();
    let Some(scrot) = scrot else { return Ok(vec![]) };
    let mut names = vec![];
    for (label, w) in app.webview_windows() {
        if tab.is_some() && label != "list" && !is_panel_label(&label) {
            continue;
        }
        let name = if is_panel_label(&label) {
            label.clone()
        } else if label == "list" {
            tab.as_ref()
                .map(|t| format!("tabs-{}", t.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>()))
                .unwrap_or_else(|| "list".to_string())
        } else if label.starts_with("chat-") {
            "chat".to_string()
        } else if label.starts_with("toast-") {
            label.clone()
        } else {
            continue;
        };
        if only.as_ref().is_some_and(|o| !o.contains(&name)) {
            continue;
        }
        let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) else { continue };
        if s.width == 0 || s.height == 0 {
            continue;
        }
        if only.is_some() { elog!("[shot] 重截目標 {name}：visible={:?} 位置=({},{}) 大小={}x{}", w.is_visible(), p.x, p.y, s.width, s.height); }
        let out = dir.join(format!("{name}.png"));
        let area = format!("{},{},{},{}", p.x, p.y, s.width, s.height);
        let status = tokio::process::Command::new(&scrot).no_window()
            .args(["-o", "-a", &area, out.to_string_lossy().as_ref()])
            .status()
            .await
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("scrot 擷取失敗：{status}"));
        }
        names.push(name);
    }
    Ok(names)
}

#[cfg(not(windows))]
fn which_scrot() -> Option<String> {
    std::env::var_os("PATH").and_then(|path| {
        for dir in path.to_string_lossy().split(':').filter(|d| !d.is_empty()) {
            let p = std::path::PathBuf::from(dir).join("scrot");
            if p.is_file() {
                return Some(p.display().to_string());
            }
        }
        None
    })
}

#[path = "wins/fit_screen.rs"]
mod fit_screen;

#[path = "wins/shake_guard.rs"]
mod shake_guard;
use shake_guard::{movable, SHAKING};

#[path = "wins/fixed.rs"]
mod fixed_size;
pub use fixed_size::fixed;

#[path = "wins/setup_job.rs"]
mod setup_job;
pub use setup_job::Job;

#[path = "wins/ui_scale_cmds.rs"]
pub mod ui_scale_cmds;

#[cfg(target_os = "linux")]
#[path = "wins/desk_note.rs"]
mod desk_note;

#[path = "wins/tests.rs"]
#[cfg(test)]
mod tests;
