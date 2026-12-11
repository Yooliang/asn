//! 本機視窗名單：讀 `~/.claude/sessions/<pid>.json`（Claude Code 自己維護的 session 檔），不用呼叫 `claude agents`。
//! 對應 engines/claude.mjs 的 listWindows：只留互動式（kind=interactive）、entrypoint=cli、pid 還活著的視窗，
//! 排除收發室 worker 自己。回報格式照 bridge.mjs 的 roster：`{agents:[{name,status,cwd_label,engine}], launcher}`。
use crate::partner::id::{DisplayName, PartnerId};
use crate::text_clip::clip_chars;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

#[derive(Clone, Debug, PartialEq)]
pub struct Window {
    pub name: String,
    pub status: Option<String>,
    pub cwd: String,
    pub pid: u32,
    /// 最後活動時間（毫秒）
    pub updated_at: u64,
    /// Claude 的 session 編號（session 檔的 sessionId）；夥伴 ID 用它判斷「同一位夥伴換名或換 session」（#109）
    pub session_id: Option<String>,
    /// 這個視窗由哪個引擎轉交：claude（預設）／acp／codex
    pub engine: String,
    /// 名單上顯示的引擎名（例如 acp 工作者回報 gemini）；路由仍依 engine
    pub engine_label: Option<String>,
    /// 沒指定收件人又找不到預設視窗時，不拿它當代收者（背景工作者）
    pub no_fallback: bool,
    /// 名單上顯示的資料夾標籤（ACP 工作者用設定的 label，不用資料夾名）
    pub cwd_label_override: Option<String>,
    /// Claude Code 外掛狀態檔給的補充說明（背景工作 2 件／等你回答…，最多 80 字）；沒有外掛或檔案無效就是 None，名單不帶這個欄位
    pub detail: Option<String>,
    /// 外掛狀態檔 context.percent（上下文已用百分比，0～100 整數）；沒有或不合格就是 None，名單不帶這個欄位
    pub context_pct: Option<u8>,
    /// 這個視窗有載入 ASN 外掛（外掛狀態檔有效）；名單只在 true 時帶 mod_loaded
    pub mod_loaded: bool,
    /// 這個視窗背後實際用的模型（pi 視窗：「提供者/模型」，最多 60 字）；沒有就是 None，名單不帶這個欄位
    pub model: Option<String>,
    /// 這個 CLI 視窗的主控台視窗是否隱藏（Windows 才有）：只在確定找到那個程序自己的視窗時才有值；找不到、屬別人（Windows Terminal 分頁）、非 Windows、沒有視窗的引擎都是 None，名單不帶
    pub hidden: Option<bool>,
    /// 名單上的種類：只有本人接進收發室、只能自己收信的視窗是 Some("selfpull")（見 crate::self_windows）；其他都是 None，名單不帶
    pub kind: Option<String>,
    /// 這個視窗是用比 ASN 更高的權限（系統管理員）開的：收發室 worker 轉不進去（Windows）；讀不到層級、非 Windows 都是 false。名單帶 elevated:true 只在 true 時
    pub elevated: bool,
    /// 夥伴代號（#2479）：收發橋每輪名單交給夥伴目錄認人後填上；目錄存檔還沒讀成時是 None
    pub partner_id: Option<PartnerId>,
    /// 引擎自己的穩定鍵（#2479）：夥伴目錄靠它認沒有對話、程序、終端可認的視窗。Aegis 是成員代號、自動回信視窗是固定常數，
    /// 其他來源目前是 None。只在電腦端用，不上傳
    pub worker_id: Option<String>,
}

impl Window {
    /// 本人接進收發室的視窗（各家轉接層第 2 步）：可收信，但收發室不推，信留在信箱讓它自己用 asn-cli recv 拉
    pub fn self_pull(e: &crate::self_windows::Entry, now: u64) -> Window {
        Window {
            name: e.name.clone(),
            status: Some("idle".into()),
            cwd: String::new(),
            pid: e.pid,
            updated_at: now,
            session_id: None,
            engine: "agy".into(),
            engine_label: Some(e.engine.clone()),
            no_fallback: true,
            cwd_label_override: None,
            detail: Some(SELF_PULL_DETAIL.into()),
            context_pct: None,
            mod_loaded: false,
            model: None,
            hidden: None,
            kind: Some(crate::self_windows::KIND.into()),
            elevated: false,
            partner_id: None,
            worker_id: None,
        }
    }
    pub fn is_self_pull(&self) -> bool {
        self.kind.as_deref() == Some(crate::self_windows::KIND)
    }
    /// 名單上這個視窗的顯示名（#2479）：給畫面與訊息用。型別比不了、當不了鍵；找人、記帳一律用 [`Window::id`]
    pub fn display(&self) -> DisplayName {
        DisplayName::new(&self.name)
    }
    /// 夥伴代號（#2479）：收發橋每輪把名單交給夥伴目錄認完人才有。還沒認到（目錄存檔沒讀成、剛出現的視窗）是 `None`，
    /// 由呼叫端決定不處理或留信，不退回拿名字去找
    pub fn id(&self) -> Option<&PartnerId> {
        self.partner_id.as_ref()
    }
    /// 名單與夥伴同步回報的引擎名
    pub fn label(&self) -> &str {
        self.engine_label.as_deref().unwrap_or(&self.engine)
    }
    /// Claude 視窗（由 ~/.claude/sessions 讀出）
    pub fn claude(name: &str, status: Option<String>, cwd: &str, pid: u32, updated_at: u64, session_id: Option<String>) -> Window {
        Window { name: name.into(), status, cwd: cwd.into(), pid, updated_at, session_id, engine: "claude".into(), engine_label: None, no_fallback: false, cwd_label_override: None, detail: None, context_pct: None, mod_loaded: false, model: None, hidden: None, kind: None, elevated: false, partner_id: None, worker_id: None }
    }
    pub fn cwd_label(&self) -> String {
        if let Some(l) = &self.cwd_label_override {
            return l.clone();
        }
        self.cwd.split(['\\', '/']).filter(|s| !s.is_empty()).last().unwrap_or("").to_string()
    }
    pub fn is_busy(&self) -> bool {
        is_busy_status(self.status.as_deref())
    }
}

/// 名單上「只能自己收信」視窗的說明
pub const SELF_PULL_DETAIL: &str = "只能自己收信";

/// 忙碌狀態（Node 橋預設 `^(busy|working|running)$`，不分大小寫）
pub fn is_busy_status(s: Option<&str>) -> bool {
    matches!(s.map(|x| x.to_lowercase()).as_deref(), Some("busy") | Some("working") | Some("running"))
}

/// 外掛狀態檔多久內算有效（毫秒）
pub const MOD_STATUS_MAX_AGE_MS: u64 = 30 * 60 * 1000;
/// 「忙碌類」狀態（busy／background／scheduled）的有效期：外掛每 5 分鐘至少重寫一次 at（心跳），
/// 超過 10 分鐘沒更新就是外掛停了或視窗卡死，不能一直顯示忙碌——不採用，回到 sessions/<pid>.json 給的狀態
pub const MOD_BUSY_MAX_AGE_MS: u64 = 10 * 60 * 1000;
const MOD_STATUS_MAX_BYTES: u64 = 16 * 1024;
const MOD_DETAIL_MAX_CHARS: usize = 80;
/// session 檔沒有 status 的 Claude 視窗：名單上寫這句，不能看起來像沒有卡住（內部欄位可能改版）
pub const UNKNOWN_STATUS_DETAIL: &str = "狀態不明";

/// 名單標出讀不到狀態的 Claude 視窗（外掛有回報的不算）
pub fn mark_unknown_status(windows: &mut [Window]) {
    for w in windows.iter_mut().filter(|w| w.engine == "claude" && w.status.is_none() && w.detail.is_none()) {
        w.detail = Some(UNKNOWN_STATUS_DETAIL.to_string());
    }
}

/// session 檔裡跟「在等人」有關的欄位（Claude 內部欄位，隔離環境實測 2.1.318）
#[derive(Debug, Clone, PartialEq)]
pub struct SessionWait {
    pub status: Option<String>,
    pub waiting_for: Option<String>,
    /// statusUpdatedAt；0＝沒有
    pub since: u64,
}

/// 讀各資料夾的 `<pid>.json`（兩邊都有取較新的）。檔案不在或壞掉回 None（視窗可能剛好結束）
pub fn read_session_wait(dirs: impl Into<crate::claude_dirs::Dirs>, pid: u32) -> Option<SessionWait> {
    let v: Value = crate::claude_dirs::record_of(&dirs.into(), pid, |_| true)?.value;
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    Some(SessionWait { status: text("status"), waiting_for: text("waitingFor"), since: v.get("statusUpdatedAt").and_then(Value::as_u64).unwrap_or(0) })
}

/// 外掛回報的工具名（跳權限框時），通知本人用。只收一般字元
pub fn read_mod_tool(dir: &Path, sid: &str) -> Option<String> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) {
        return None;
    }
    let t = v.get("waitingTool").and_then(Value::as_str)?;
    (!t.is_empty() && t.len() <= 80 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))).then(|| t.to_string())
}

/// 外掛回報的選擇框內容，通知本人用：「問題：…；選項：甲、乙」。只有這個 session 正在 waiting_user 才算；沒有就回 None
pub fn read_mod_question(dir: &Path, sid: &str) -> Option<String> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) || v.get("state").and_then(Value::as_str) != Some("waiting_user") {
        return None;
    }
    let p = v.get("prompt")?;
    let question = p.get("question").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    let options: Vec<&str> = p.get("options").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    Some(if options.is_empty() { format!("問題：{question}") } else { format!("問題：{question}；選項：{}", options.join("、")) })
}

/// 外掛在 session 結束時寫的說明（外掛刪不了檔，只能寫 idle＋這句）；看到它就不採用，名單照 sessions/<pid>.json
pub const MOD_ENDED_DETAIL: &str = "已結束";

pub fn valid_sid(sid: &str) -> bool {
    !sid.is_empty() && sid.len() <= 128 && sid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 狀態檔的 state → (名單狀態, 預設說明)。
/// busy→busy、idle→idle、waiting_user→waiting（等人回答，名單上是暫離）、background／scheduled→busy（還有事在跑／排程中）。
/// 投遞語意（is_busy 只有 busy／working／running 算忙碌）：background／scheduled 算忙碌，所以「沒回覆」提醒會先等；
/// waiting_user 不算忙碌：視窗停在等人，不會自己回覆，提醒照常在逾時後送回寄件者（提醒是送給寄件者，不是插進這個視窗，不會打擾提問）。
fn map_mod_state(state: &str) -> Option<(&'static str, Option<&'static str>)> {
    Some(match state {
        "busy" => ("busy", None),
        "idle" => ("idle", None),
        "waiting_user" => ("waiting", Some("等你回答")),
        "background" => ("busy", Some("背景工作中")),
        "scheduled" => ("busy", Some("排程等待中")),
        _ => return None,
    })
}

/// 讀 `<dir>/<sessionId>.json`（Claude Code 外掛寫的狀態檔），合進視窗的狀態與說明。
/// 檔案不存在、讀到半份、JSON 壞、過期、sessionId 不符、state 不認得：整個忽略，維持 sessions/<pid>.json 給的 status。永遠不回錯。
pub fn apply_mod_status(windows: &mut [Window], dir: &Path, now_ms: u64) {
    for w in windows.iter_mut() {
        if w.engine != "claude" {
            continue;
        }
        let Some(sid) = w.session_id.clone() else { continue };
        // sessionId 要當檔名用：只收一般字元，擋掉路徑分隔與 ..
        if !valid_sid(&sid) {
            continue;
        }
        if let Some((status, detail, ctx, _)) = read_mod_status(&dir.join(format!("{sid}.json")), &sid, now_ms) {
            w.status = Some(status);
            w.detail = detail;
            w.context_pct = ctx;
            w.mod_loaded = true;
        }
    }
    apply_screen_codes(windows, &dir.with_file_name(SCREEN_DIR), now_ms);
}

/// 讀畫面判斷的結果放在 status 資料夾旁邊（`launch::term` 的背景工作寫，預設關）
pub const SCREEN_DIR: &str = "screen";
const SCREEN_MAX_AGE_MS: u64 = 120_000;
const SCREEN_MAX_BYTES: u64 = 512;

/// 代號 → 名單顯示的字。名單別人也可能看到，所以只會是這幾句固定字；檔案裡的其他內容一律不顯示
fn screen_label(code: &str) -> Option<&'static str> {
    crate::launch::screen_catalog::label_of(code)
}

/// 畫面判斷只改說明，不改名單狀態：信件要不要轉、提醒什麼時候送都照舊
fn apply_screen_codes(windows: &mut [Window], dir: &Path, now_ms: u64) {
    for w in windows.iter_mut() {
        let Some(sid) = w.session_id.clone().filter(|s| w.engine == "claude" && valid_sid(s)) else { continue };
        let path = dir.join(format!("{sid}.json"));
        if std::fs::metadata(&path).map(|m| m.len() > SCREEN_MAX_BYTES).unwrap_or(true) {
            continue;
        }
        let Some(v) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
        let fresh = v.get("at").and_then(Value::as_u64).is_some_and(|at| now_ms.abs_diff(at) <= SCREEN_MAX_AGE_MS);
        if fresh && v.get("sessionId").and_then(Value::as_str) == Some(sid.as_str()) {
            if let Some(label) = v.get("code").and_then(Value::as_str).and_then(screen_label) {
                w.detail = Some(label.to_string());
            }
        }
    }
}

pub const TYPED_MAIL_MOD_MIN: [u64; 3] = [0, 3, 16];

pub const SUBMIT_MOD_MIN: [u64; 3] = [0, 3, 19];

pub fn mod_takes_typed_mail(dir: &Path, sid: &str, now_ms: u64) -> bool {
    mod_takes_mail_at(dir, sid, now_ms, &TYPED_MAIL_MOD_MIN)
}

pub fn mod_takes_submit(dir: &Path, sid: &str, now_ms: u64) -> bool {
    mod_takes_mail_at(dir, sid, now_ms, &SUBMIT_MOD_MIN)
}

pub fn mod_turn_state(dir: &Path, sid: &str) -> Option<(String, Option<String>)> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) || v.get("detail").and_then(Value::as_str).map(str::trim) == Some(MOD_ENDED_DETAIL) {
        return None;
    }
    let turn = v.get("turnId").and_then(Value::as_str).unwrap_or("").to_string();
    let control = v.get("control").and_then(|c| c.get("id")).and_then(Value::as_str).map(str::to_string);
    Some((turn, control))
}

fn mod_takes_mail_at(dir: &Path, sid: &str, now_ms: u64, min: &[u64; 3]) -> bool {
    if !valid_sid(sid) {
        return false;
    }
    let path = dir.join(format!("{sid}.json"));
    if read_mod_status(&path, sid, now_ms).is_none() {
        return false;
    }
    let Some(v) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return false };
    if v.get("state").and_then(Value::as_str) == Some("waiting_user") || v.get("waitingTool").is_some() {
        return false;
    }
    v.get("plugin")
        .and_then(Value::as_str)
        .and_then(|p| p.strip_prefix("asn@"))
        .and_then(|p| p.split('.').map(|n| n.parse::<u64>().ok()).collect::<Option<Vec<u64>>>())
        .is_some_and(|v| v.as_slice() >= min.as_slice())
}

/// 回（名單狀態, 說明, 上下文用量 %, 那個用量的讀取時間 `ctxAt`）。用量 %＝已用 token ÷ 這個視窗的壓縮窗（見 `context_pct`）
fn read_mod_status(path: &Path, sid: &str, now_ms: u64) -> Option<(String, Option<String>, Option<u8>, Option<u64>)> {
    if std::fs::metadata(path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) {
        return None;
    }
    let at = v.get("at").and_then(Value::as_u64)?;
    if now_ms.abs_diff(at) > MOD_STATUS_MAX_AGE_MS {
        return None; // 過期（或時間離譜地在未來）
    }
    if v.get("detail").and_then(Value::as_str).map(str::trim) == Some(MOD_ENDED_DETAIL) {
        return None; // session 已結束：不採用
    }
    let (status, default_detail) = map_mod_state(v.get("state").and_then(Value::as_str)?)?;
    if is_busy_status(Some(status)) && now_ms.abs_diff(at) > MOD_BUSY_MAX_AGE_MS {
        return None; // 忙碌太久沒心跳：不信
    }
    let raw: String = v.get("detail").and_then(Value::as_str).unwrap_or("").chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let raw = raw.trim();
    let detail = if raw.is_empty() { default_detail.map(String::from) } else { Some(raw.chars().take(MOD_DETAIL_MAX_CHARS).collect()) };
    // 讀取時間不能比檔案的寫入時間晚（外掛是先讀用量、再寫檔）：晚的是壞資料，當沒有，免得一個亂填的未來時間讓舊用量永遠算新
    let ctx_at = v.get("ctxAt").and_then(Value::as_u64).filter(|c| *c <= at);
    // 這個視窗的壓縮窗（含觀測校準，#2835 B）：名單、橫幅、巡檢叫交接都從這裡取，和詳情同一個出口
    let window = crate::compact_window::window_of(sid, v.get("model").and_then(Value::as_str));
    Some((status.to_string(), detail, context_pct(&v, window), ctx_at))
}

/// 狀態檔的上下文用量（%）與「那個用量是什麼時候讀的」（毫秒，`ctxAt`）：壓縮自動交接用（`bridge/compact.rs`），
/// 拿讀取時間對最近一筆壓縮標記判斷讀數是不是壓縮之後才讀的。
/// 效期與名單用的是同一份判斷（`read_mod_status`）：沒有狀態檔、過期、已結束、沒有用量欄位都是 None。
/// 沒有 `ctxAt` 的是舊版外掛：它的心跳只換 `at`、用量照舊，`at` 新不等於用量是新讀的，所以不信（回 None，當讀不到用量）；
/// 新版外掛每次寫檔與心跳（忙碌時 30 秒）都重讀用量並記下 `ctxAt`。
/// 用量超過 100 夾成 100（見 `context_pct`）
pub fn read_mod_context(dir: &Path, sid: &str, now_ms: u64) -> Option<(u8, u64)> {
    if !valid_sid(sid) {
        return None;
    }
    let (_, _, ctx, ctx_at) = read_mod_status(&dir.join(format!("{sid}.json")), sid, now_ms)?;
    Some((ctx?, ctx_at?))
}

/// 狀態檔 `context.used`（已用 token）÷ 壓縮窗 → 0～100 整數（小數四捨五入），名單顯示、紅色提醒、交接觸發共用這一個（#2835）。
/// 分母是 `window`（這個視窗的壓縮窗，見 `compact_window`），不是狀態檔的 `context.limit`（那是模型的完整視窗，100 萬）：
/// Claude 在壓縮窗附近就自動壓縮了，拿完整視窗算會等到 90 萬才叫交接。模型本身的視窗比壓縮窗小時（`limit`）以模型的為準。
/// 超過 100 夾成 100，不當成壞資料：用量比壓縮窗大是正常的（還沒吃到新設定的舊視窗），這種視窗最該叫它交接，
/// 當成讀不到會退回「壓縮完才叫」、等到下一次壓縮才動。沒有 `used`、不是數字、負數、NaN 一律當沒有
pub fn context_pct(v: &Value, window: u64) -> Option<u8> {
    let c = v.get("context")?;
    let used = c.get("used")?.as_f64().filter(|u| u.is_finite() && *u >= 0.0)?;
    let w = crate::compact_window::effective_window(window, c.get("limit").and_then(Value::as_f64));
    Some(crate::compact_window::percent_of(used, w).min(100.0).round() as u8)
}

/// 順手清掉 `<dir>` 底下過時的狀態檔：只刪檔名是合法 sessionId 的 .json、內容是完整 JSON 且 sessionId 與檔名相符、
/// 而且 `at` 已超過有效期，再加上（已結束，或這個 session 已不在現行視窗名單）。讀不了、半份、壞檔一律不動。
/// live_sids＝這一輪 sessions/<pid>.json 讀到的 sessionId；呼叫端讀 sessions 失敗時不要呼叫。回傳刪掉幾個。
pub fn cleanup_mod_status(dir: &Path, live_sids: &[String], now_ms: u64) -> usize {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".json") else { continue };
        if !valid_sid(stem) {
            continue;
        }
        let path = e.path();
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if !meta.is_file() || meta.len() > MOD_STATUS_MAX_BYTES {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        if v.get("sessionId").and_then(Value::as_str) != Some(stem) {
            continue;
        }
        let Some(at) = v.get("at").and_then(Value::as_u64) else { continue };
        if now_ms < at || now_ms - at <= MOD_STATUS_MAX_AGE_MS {
            continue;
        }
        let ended = v.get("detail").and_then(Value::as_str).map(str::trim) == Some(MOD_ENDED_DETAIL);
        if (ended || !live_sids.iter().any(|s| s == stem)) && std::fs::remove_file(&path).is_ok() {
            n += 1;
        }
    }
    n
}

fn parse_session(v: &Value) -> Option<Window> {
    let pid = v.get("pid")?.as_u64()? as u32;
    if v.get("entrypoint").and_then(Value::as_str) != Some("cli") {
        return None;
    }
    if let Some(k) = v.get("kind").and_then(Value::as_str) {
        if k != "interactive" {
            return None;
        }
    }
    let name = v.get("name").and_then(Value::as_str)?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    Some(Window::claude(
        &name,
        v.get("status").and_then(Value::as_str).map(String::from),
        v.get("cwd").and_then(Value::as_str).unwrap_or(""),
        pid,
        v.get("updatedAt").and_then(Value::as_u64).unwrap_or(0),
        v.get("sessionId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from),
    ))
}

/// session 檔的 startedAt（毫秒）早於這個值就不是毫秒時間戳（缺欄位、秒、亂值）：不拿來判斷程序身分
const MIN_EPOCH_MS: u64 = 100_000_000_000;
/// 程序建立時間可以比 session 檔的 startedAt 晚多少仍算同一個程序（時鐘與寫檔順序的誤差）
pub const SAME_PROC_TOLERANCE_MS: u64 = 60_000;

/// pid 對到的程序是不是 session 檔當初記錄的那個：程序是在 session 開始之後才建立的，就是 pid 被別的程序重用了。
/// 只在「確定不是」時回 false；查不到建立時間、startedAt 不可信一律當同一個（寧可多列一個，也不誤砍活著的視窗）。
/// 注意：正式程式已不用它判活（名單、夥伴操作、命令列呼叫者都改用 live_process::live_claude_pid）；
/// 目前只剩它自己的單元測試與讀名單的測試引用，保留作為舊規則的對照。
pub fn same_process(started_at_ms: u64, created_ms: Option<u64>) -> bool {
    match created_ms {
        Some(c) if started_at_ms >= MIN_EPOCH_MS => c <= started_at_ms.saturating_add(SAME_PROC_TOLERANCE_MS),
        _ => true,
    }
}

/// 什麼都讀不到（資料夾存在卻讀不了、也沒有舊內容）回 None，呼叫端沿用舊名單；資料夾不存在＝沒有任何視窗。
/// 只有部分資料夾讀不開時照常回名單（見 `claude_dirs::records`）
pub fn read_sessions(dir: impl Into<crate::claude_dirs::Dirs>, alive: impl Fn(u32) -> bool, exclude_pid: u32, exclude_name: &str) -> Option<Vec<Window>> {
    read_sessions_with(dir, |p, _| alive(p), exclude_pid, exclude_name)
}

/// 同 read_sessions，但 alive 多收 session 檔的 startedAt（毫秒，沒有就是 0），讓呼叫端能分辨「同一個程序」與「pid 被重用」。
/// 幾個資料夾一起讀、同一個程序編號只出一列（`claude_dirs::records`）
pub fn read_sessions_with(dirs: impl Into<crate::claude_dirs::Dirs>, alive: impl Fn(u32, u64) -> bool, exclude_pid: u32, exclude_name: &str) -> Option<Vec<Window>> {
    let (records, coverage) = crate::claude_dirs::records(&dirs.into());
    if coverage == crate::claude_dirs::Coverage::Nothing {
        return None;
    }
    let mut out: Vec<Window> = vec![];
    for r in records {
        let Some(file_pid) = r.path.file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse::<u32>().ok()) else { continue };
        let Some(w) = parse_session(&r.value) else { continue };
        let started = r.value.get("startedAt").and_then(Value::as_u64).unwrap_or(0);
        // 檔名的 pid 要和內容一致（identity.mjs 的 readSession 同），而且程序還活著、還是當初那個程序
        if w.pid != file_pid || !alive(w.pid, started) || is_excluded(&w, exclude_pid, exclude_name) {
            continue;
        }
        out.push(w);
    }
    out.sort_by(|a, b| a.name.cmp(&b.name).then(a.pid.cmp(&b.pid)));
    Some(out)
}

/// 是不是要排除的那個視窗（收發室）：程序編號或名字任一對上
fn is_excluded(w: &Window, exclude_pid: u32, exclude_name: &str) -> bool {
    w.pid == exclude_pid || w.name == exclude_name
}

/// 從「不排除任何視窗」讀到的清單裡拿掉收發室，回新的一份；結果和讀的時候就帶排除條件相同（#2498 H4c）
pub fn without_excluded(list: &[Window], exclude_pid: u32, exclude_name: &str) -> Vec<Window> {
    list.iter().filter(|w| !is_excluded(w, exclude_pid, exclude_name)).cloned().collect()
}

/// 名單「有意義的變化」指紋：名字、狀態、說明三項（上下文百分比、at 心跳、pid 不算）。
/// 外掛每 5 分鐘只更新 at 的心跳不會改變指紋，所以不會觸發額外回報。
pub fn local_fingerprint(windows: &[Window]) -> String {
    let mut v: Vec<String> = windows.iter().map(|w| format!("{}\u{1}{}\u{1}{}", w.name, w.status.as_deref().unwrap_or(""), w.detail.as_deref().unwrap_or(""))).collect();
    v.sort();
    v.join("\u{2}")
}

/// 本機兩個開關要回報的值（看畫面, 打字）。別台要看或打字，本機「允許其他設備替這台開新視窗」都要開著；打字另外看「允許遠端在這台打字」。
/// **「看畫面」這個值不含移動設備的開關**（「允許移動設備查看終端」`mobile_view_off`）：那個開關只對手機這類移動設備的檢視要求生效，
/// 所以手機能不能看這台，要另外判斷（被看的那台領請求時依本機設定決定），不能只靠這個值。
/// 只是給後台與網頁的提示，握手時本機會自己再檢查一次，不以這裡為準
pub fn remote_flags(s: &super::BridgeSettings) -> (bool, bool) {
    (s.allow_remote_launch, s.allow_remote_launch && s.input_allowed())
}

/// 開關和上次成功回報的不同，要不要馬上補報（沒回報過、或讀不到設定都不算：頭一次回報跟著一般名單送）
pub fn flags_due(now: Option<(bool, bool)>, sent: Option<(bool, bool)>) -> bool {
    matches!((now, sent), (Some(n), Some(s)) if n != s)
}

/// 開關補報失敗後的退避：第一次失敗等 10 秒、之後每次加倍，上限 30 秒（只管「開關改了而補報」這條路，一般名單回報的節奏不動）
pub const FLAGS_RETRY_BASE_MS: u64 = 10_000;
pub const FLAGS_RETRY_MAX_MS: u64 = 30_000;

/// 連續失敗 fails 次之後要等多久才能再補報（0 次＝不用等）
pub fn flags_backoff_ms(fails: u32) -> u64 {
    if fails == 0 {
        return 0;
    }
    FLAGS_RETRY_BASE_MS.saturating_mul(1u64 << (fails - 1).min(10)).min(FLAGS_RETRY_MAX_MS)
}

/// 補報失敗之後，現在可不可以再試：沒失敗過（0 次）隨時可以；失敗過要過了退避時間（距最後一次失敗）才行
pub fn flags_retry_due(now_ms: u64, last_fail_ms: u64, fails: u32) -> bool {
    fails == 0 || now_ms.saturating_sub(last_fail_ms) >= flags_backoff_ms(fails)
}

/// 本機視窗狀態變了要不要立刻回報名單：指紋和上次回報時不同，而且距上次回報已過防抖間隔（頭一次變化馬上報，
/// 連續快速變化合併成每 gap 毫秒最多一次，最後一次變化一定會在間隔過後補報）
pub fn push_due(fp: &str, last_fp: Option<&str>, now_ms: u64, last_at: u64, gap_ms: u64) -> bool {
    last_fp.map(|l| l != fp).unwrap_or(false) && now_ms.saturating_sub(last_at) >= gap_ms
}

/// 只讀本機：sessions ＋ 外掛狀態檔組出視窗清單（給即時監看與前端直接讀本機狀態用，不寫檔、不碰後台）
pub fn read_local(sessions_dir: impl Into<crate::claude_dirs::Dirs>, status_dir: &Path, alive: impl Fn(u32) -> bool, exclude_pid: u32, exclude_name: &str, now_ms: u64) -> Option<Vec<Window>> {
    read_local_with(sessions_dir, status_dir, |p, _| alive(p), exclude_pid, exclude_name, now_ms)
}

/// 同 read_local，alive 多收 startedAt（見 read_sessions_with）
pub fn read_local_with(sessions_dir: impl Into<crate::claude_dirs::Dirs>, status_dir: &Path, alive: impl Fn(u32, u64) -> bool, exclude_pid: u32, exclude_name: &str, now_ms: u64) -> Option<Vec<Window>> {
    let mut l = read_sessions_with(sessions_dir, alive, exclude_pid, exclude_name)?;
    apply_mod_status(&mut l, status_dir, now_ms);
    Some(l)
}

/// 本機視窗清單（`local_windows` 回給畫面的那份，橋的快照也是它）：不排除任何視窗、帶外掛狀態與系統管理員標記。
/// 橋的監看與名單回報每一輪只讀這一次：快照用整份，名單與對照表用同一份經 [`without_excluded`] 拿掉收發室（#2498 H4c）
pub fn read_local_all(sessions_dir: impl Into<crate::claude_dirs::Dirs>, status_dir: &Path, alive: impl Fn(u32, u64) -> bool, elevated: &dyn Fn(u32) -> bool, now_ms: u64) -> Option<Vec<Window>> {
    let mut l = read_local_with(sessions_dir, status_dir, alive, 0, "", now_ms)?;
    apply_elevated(&mut l, elevated);
    Some(l)
}

/// 這個視窗的主控台視窗是否隱藏：沿用「背景／前台切換」找視窗的同一個函式 `console_resolve::find_for`
/// （候選鏈＝自己加往上的包裝殼，例如 ASN 開窗時包著 claude 的 powershell；Windows Terminal 只有單一分頁才算專屬）。
/// 只有確定找到才有值（`!visible`）；找不到、共用的 Windows Terminal 分頁、沒有程序編號（ACP、Codex）一律 None，不猜。
pub(crate) fn hidden_of(os: &dyn crate::launch::console_resolve::ConsoleOs, pid: u32) -> Option<bool> {
    if pid == 0 {
        return None;
    }
    crate::launch::console_resolve::find_for(pid, os).ok().map(|(_, w)| !w.visible)
}

/// 夥伴的 hidden：開在共用終端服務（mux）裡的沒有自己的主控台視窗，「藏起來」＝看畫面的 GUI 沒開（#2307），先看這個；
/// 不在 mux 裡才照主控台視窗判斷。以前只有後者，mux 裡的夥伴永遠是 None，重開機接回就當成前台，全部跳出視窗
pub(crate) fn hidden_of_named(os: &dyn crate::launch::console_resolve::ConsoleOs, name: &str, pid: u32) -> Option<bool> {
    match os.mux_visible(name) {
        Some(visible) => Some(!visible),
        None => hidden_of(os, pid),
    }
}

/// 給有程序編號的視窗（Claude、pi）填上 hidden；ACP 工作者與 Codex 沒有程序編號（pid 0）、也沒有視窗，維持 None
pub(crate) fn apply_hidden(windows: &mut [Window], os: &dyn crate::launch::console_resolve::ConsoleOs) {
    for w in windows.iter_mut() {
        w.hidden = if w.engine == "claude" || w.engine == "pi" { hidden_of_named(os, &w.name, w.pid) } else { None };
    }
}

/// 標出「比 ASN 自己高權限」的 Claude 視窗（有 pid 的才查；讀不到層級就不標）
pub fn apply_elevated(windows: &mut [Window], elevated: &dyn Fn(u32) -> bool) {
    for w in windows.iter_mut().filter(|w| w.engine == "claude" && w.pid != 0) {
        w.elevated = elevated(w.pid);
    }
}

/// 後台 `asn_relay_roster` 逐筆檢查的上限（supabase/migrations 的最新定義；守門測試 `roster-limits-2498.test.mjs` 讀 migration 比對，兩邊要一起改）。
/// 長度都是字元數（Postgres char_length），不是位元組
pub const ROSTER_NAME_MAX: usize = 60;
pub const ROSTER_STATUS_MAX: usize = 20;
pub const ROSTER_CWD_LABEL_MAX: usize = 80;

/// 上傳時被截斷的欄位（哪一列, 欄位名）：status 超過 20 字、cwd_label 超過 80 字
pub fn clipped_fields(windows: &[Window]) -> Vec<(&Window, &'static str)> {
    let mut out = Vec::new();
    for w in windows {
        if w.status.as_deref().is_some_and(|s| s.chars().count() > ROSTER_STATUS_MAX) {
            out.push((w, "status"));
        }
        if w.cwd_label().chars().count() > ROSTER_CWD_LABEL_MAX {
            out.push((w, "cwd_label"));
        }
    }
    out
}

/// roster 動作的請求內容。asn_window＝ASN 自己的視窗名（也列進名單，別台看得到這台的 ASN；engine 標 asn）。
/// launcher＝遠端開視窗的摘要（profile 名與標籤、cwd 白名單、上限；不含指令），沒有可用設定送 null，仲介就清掉。
pub fn roster_body(windows: &[Window], asn_window: Option<&str>, launcher: Value) -> Value {
    roster_body_with_procs(windows, asn_window, launcher, &[])
}

/// 同 roster_body，另附本機掃到的執行中代理（僅顯示：`kind:"process"`、`receivable:false`）；名字與既有條目相同的略過，不干擾視窗
pub fn roster_body_with_procs(windows: &[Window], asn_window: Option<&str>, launcher: Value, procs: &[super::procscan::ProcAgent]) -> Value {
    // #2498：名字不在這裡濾，全部照傳——後台逐筆只丟不合規的那一筆並回 dropped；電腦端先濾掉的話後台不知道有東西被丟，會誤做自動離開。
    // status、cwd_label 是 ASN 自己產的：超過後台上限就截斷到上限再傳，不因此丟掉夥伴
    let mut agents: Vec<Value> = windows
        .iter()
        .map(|w| {
            let status = w.status.as_deref().map(|s| clip_chars(s, ROSTER_STATUS_MAX));
            let mut o = json!({ "name": w.name, "status": status, "cwd_label": clip_chars(&w.cwd_label(), ROSTER_CWD_LABEL_MAX), "engine": w.label() });
            if let Some(d) = &w.detail {
                o["detail"] = json!(d); // 可選欄位：舊後台會丟掉，舊用戶端看不到也不壞
            }
            if let Some(p) = w.context_pct {
                o["context_pct"] = json!(p); // 可選欄位：舊後台會丟掉，舊用戶端略過
            }
            if w.mod_loaded {
                o["mod_loaded"] = json!(true); // 可選欄位：這個視窗有載入外掛；舊後台會丟掉，舊用戶端略過
            }
            if let Some(m) = &w.model {
                o["model"] = json!(m); // 可選欄位：背後的模型；後台名單本來就收 model，舊用戶端略過
            }
            if let Some(h) = w.hidden {
                o["hidden"] = json!(h); // 可選欄位：主控台視窗是否隱藏；舊後台會丟掉，舊用戶端略過
            }
            if w.elevated {
                o["elevated"] = json!(true); // 可選欄位：視窗是系統管理員身分開的、收發室轉不進去；舊後台會丟掉，舊用戶端略過
            }
            if let Some(k) = &w.kind {
                o["kind"] = json!(k); // 只能自己收信的視窗（selfpull）；後台收任意小寫種類，仍是可收信的條目
            }
            o
        })
        .collect();
    if let Some(n) = asn_window {
        if !windows.iter().any(|w| w.name == n) {
            agents.push(json!({ "name": n, "status": "idle", "cwd_label": "", "engine": "asn" }));
        }
    }
    for p in procs {
        let name = p.name();
        if !agents.iter().any(|a| a["name"] == json!(name)) {
            agents.push(p.to_json());
        }
    }
    json!({ "agents": agents, "launcher": launcher })
}

/// 0.2 E2／E4（#397）：各夥伴的最後活動時間（毫秒）。prev＝上一輪（含收到信的時間）；這一輪忙碌的視窗記成 now_ms；
/// 名單上已經沒有的不保留。回新的表，不改 prev
pub fn active_marks(prev: &HashMap<PartnerId, u64>, windows: &[Window], now_ms: u64) -> HashMap<PartnerId, u64> {
    windows
        .iter()
        .filter_map(|w| {
            let id = w.partner_id.as_ref()?;
            let busy = w.is_busy().then_some(now_ms);
            prev.get(id).copied().max(busy).map(|t| (id.clone(), t))
        })
        .collect()
}

/// 名單請求內容裡有記錄的條目加上 active_at（毫秒）。可選欄位：舊後台會丟掉，舊用戶端略過；後台照 10 秒節流寫進夥伴的最後活動時間
/// 名單回報頂層的 `used_legacy_env`（F4 PR-2，issue #423）：這個程序靠舊環境變數名才拿到設定的舊名清單
/// （只有名字、排序去重，見 `envc::used_legacy`）；沒用到送空陣列，新版一律帶。
/// 放頂層不放每位代理：每位代理的欄位會被後台白名單丟掉。
pub fn with_legacy_env(mut body: Value, names: Vec<String>) -> Value {
    body["used_legacy_env"] = json!(names);
    body
}

/// `windows` 要和組 `body` 時給的是同一份：名單條目前段照它的順序排，後面才是 ASN 自己與僅顯示條目
pub fn with_active(mut body: Value, windows: &[Window], marks: &HashMap<PartnerId, u64>) -> Value {
    if let Some(agents) = body.get_mut("agents").and_then(Value::as_array_mut) {
        for (a, w) in agents.iter_mut().zip(windows) {
            if let Some(t) = w.partner_id.as_ref().and_then(|id| marks.get(id)) {
                a["active_at"] = json!(t);
            }
        }
    }
    body
}

/// 外掛狀態回報的間隔：沒變化時最久每 30 分鐘補報一次（後台有存，補報只是保險，不高頻）
pub const MOD_REPORT_REFRESH_MS: u64 = 30 * 60 * 1000;

/// 這一輪名單回報要不要附上這台電腦的外掛狀態（`mod` 欄位）。
/// report＝目前狀態（None＝沒在檢查，例如截圖模式，不報）；last＝上次成功回報的（內容, 時間）。
/// 內容有變、或距上次超過 MOD_REPORT_REFRESH_MS 才報，否則回 None（名單照舊不帶這個欄位）。
pub fn mod_report_due(report: Option<Value>, last: Option<&(String, u64)>, now_ms: u64) -> Option<Value> {
    let r = report?;
    let text = r.to_string();
    match last {
        Some((t, at)) if *t == text && now_ms.saturating_sub(*at) < MOD_REPORT_REFRESH_MS => None,
        _ => Some(r),
    }
}

/// partner_sync 的請求內容（#109、#2479）：每個視窗的名字、代號（目錄還沒認出就不送）、session 編號（沒有就不送）、引擎。
/// 節點由後端依金鑰決定，這裡不送。ASN 自己的視窗也列進去（引擎 asn、沒有 session），和 roster 一樣與同名的 Claude 視窗不重複。
/// `asn_window`＝（視窗名, 代號）
#[cfg_attr(not(test), allow(dead_code))] // 正式碼改走 partner_body_with_usage；舊簽名留給既有測試
pub fn partner_body(windows: &[Window], asn_window: Option<(&str, Option<&PartnerId>)>) -> Value {
    partner_body_with_usage(windows, asn_window, &[])
}

/// 同 `partner_body`，另外帶 `usage`（#2708）：每個視窗一列用量（session_id、new_tokens、output_tokens、cache_read_tokens、sub_tokens、compact、age_s）。
/// 沒有列就不放這個欄位（請求和舊版一模一樣）；舊後台只會多收到一個不認得的欄位。
/// 這份用量**不進** `local_fingerprint`，用量變了不會觸發立即回報
pub fn partner_body_with_usage(windows: &[Window], asn_window: Option<(&str, Option<&PartnerId>)>, usage: &[Value]) -> Value {
    let with_id = |mut o: Value, id: Option<&PartnerId>| {
        if let Some(id) = id {
            o["partner_id"] = json!(id);
        }
        o
    };
    let mut ws: Vec<Value> = windows
        .iter()
        .map(|w| {
            let mut o = with_id(json!({ "name": w.name, "engine": w.label() }), w.partner_id.as_ref());
            if let Some(s) = &w.session_id {
                o["session_id"] = json!(s);
            }
            o
        })
        .collect();
    if let Some((n, id)) = asn_window {
        if !windows.iter().any(|w| w.name == n) {
            ws.push(with_id(json!({ "name": n, "engine": "asn" }), id));
        }
    }
    let mut body = json!({ "windows": ws });
    if !usage.is_empty() {
        body["usage"] = Value::Array(usage.to_vec());
    }
    body
}

/// 會讓後台整批跳過 partner_sync 的重複：同名，或同一段對話（session_id 格式和後端的檢查一樣）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncDup {
    /// 去重用的鍵（只含視窗名，不含 session 編號）
    pub key: String,
    /// 給人看的說明（只有視窗名）
    pub what: String,
}

/// 找出這批視窗裡會讓 partner_sync 整批被跳過的重複，依視窗名排序；沒有重複回空
pub fn partner_sync_dups(windows: &[Window]) -> Vec<SyncDup> {
    let quote = |names: &[String]| names.iter().map(|n| format!("「{n}」")).collect::<String>();
    let mut out: Vec<SyncDup> = Vec::new();
    let mut by_sid: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for w in windows {
        if let Some(s) = w.session_id.as_deref().filter(|s| valid_session_id(s)) {
            by_sid.entry(s).or_default().push(w.name.clone());
        }
    }
    for names in by_sid.values().filter(|v| v.len() > 1) {
        let mut distinct = names.clone();
        distinct.sort();
        distinct.dedup();
        let what = if distinct.len() > 1 { format!("視窗{}用的是同一段對話", quote(&distinct)) } else { format!("有 {} 個視窗「{}」用的是同一段對話", names.len(), distinct[0]) };
        out.push(SyncDup { key: format!("sid:{}", distinct.join("|")), what });
    }
    let mut by_name: BTreeMap<&str, usize> = BTreeMap::new();
    for w in windows {
        *by_name.entry(w.name.as_str()).or_default() += 1;
    }
    for (n, c) in by_name.into_iter().filter(|(_, c)| *c > 1) {
        out.push(SyncDup { key: format!("name:{n}"), what: format!("有 {c} 個視窗都叫「{n}」") });
    }
    out.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// 對話編號的格式（與後端的檢查一樣）：8～80 字，英數、`-`、`_`
pub fn valid_session_id(s: &str) -> bool {
    (8..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub use crate::relay::valid_partner_id;

/// partner_sync 回應裡的 `dropped`（後台沒收下的視窗名，字串陣列）；沒有或格式不對＝空，非字串略過（#2505）
pub fn parse_dropped(resp: &Value) -> Vec<String> {
    resp.get("dropped").and_then(Value::as_array).into_iter().flatten().filter_map(|d| d.as_str().map(str::to_string)).collect()
}

/// partner_sync 回應裡和代號有關的部分
#[derive(Debug, Default, PartialEq, Eq)]
pub struct PartnerAnswer {
    /// 後台收下的代號
    pub accepted: Vec<PartnerId>,
    /// 併掉的：（原本送去的, 要改用的）
    pub replaced: Vec<(PartnerId, PartnerId)>,
    /// 不收的（屬於別台）
    pub refused: Vec<PartnerId>,
}

/// 解析 `{ok, partners:[{partner_id, replaced?}], refused?:[代號]}`；格式不對的項目略過
pub fn parse_partner_answer(resp: &Value) -> PartnerAnswer {
    let id = |v: &Value| v.as_str()?.parse::<PartnerId>().ok();
    let mut answer = PartnerAnswer::default();
    for p in resp.get("partners").and_then(Value::as_array).into_iter().flatten() {
        let Some(got) = p.get("partner_id").and_then(id) else { continue };
        if let Some(old) = p.get("replaced").and_then(id) {
            answer.replaced.push((old, got.clone()));
        }
        answer.accepted.push(got);
    }
    answer.refused = resp.get("refused").and_then(Value::as_array).into_iter().flatten().filter_map(id).collect();
    answer
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod tests_ctx;

#[cfg(test)]
mod tests_usage;
