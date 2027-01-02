pub mod acp;
pub mod service;
pub mod acp_admin;
pub mod acp_agy;
pub mod acp_aside;
pub mod acp_approvals;
pub mod acp_client;
pub mod acp_config;
pub mod acp_doing;
#[path = "../../vendors/gemini/agy_quiet.rs"]
pub mod agy_quiet;
pub mod acp_effort;
pub mod acp_missed;
pub mod acp_models;
pub mod acp_policy;
pub mod acp_renames;
pub mod acp_sensitive;
pub mod acp_worker;
pub mod codex;
#[allow(dead_code)]
#[path = "../../vendors/codex/codex_ops.rs"]
pub mod codex_ops;
#[path = "../../vendors/codex/codex_state.rs"]
pub mod codex_state;
#[path = "../../vendors/codex/codex_lock.rs"]
pub mod codex_lock;
#[path = "../../vendors/codex/codex_shared.rs"]
pub mod codex_shared;
#[path = "../../vendors/grok/grok_adopt.rs"]
pub mod grok_adopt;
#[path = "../../vendors/grok/grok_args.rs"]
pub mod grok_args;
#[path = "../../vendors/grok/grok_busy.rs"]
pub mod grok_busy;
pub mod minimax_adopt;
pub mod mail_notes;
pub mod partner_queue;
pub mod pi;
#[path = "../../vendors/pi/pi_fail.rs"]
pub(crate) mod pi_fail;
#[path = "../../vendors/pi/pi_hold.rs"]
pub mod pi_hold;
#[path = "../../vendors/pi/pi_letters.rs"]
pub mod pi_letters;
#[allow(dead_code)]
#[path = "../../vendors/pi/pi_control.rs"]
pub mod pi_control;
#[allow(dead_code)]
#[path = "../../vendors/pi/pi_adopt.rs"]
pub mod pi_adopt;
#[path = "../../vendors/pi/pi_args.rs"]
pub mod pi_args;
#[path = "../../vendors/pi/pi_session.rs"]
pub mod pi_session;
pub mod rpc;
#[cfg(all(test, desktop))]
pub mod term_typed;
#[cfg(test)]
mod golden;
#[cfg(test)]
#[path = "../../vendors/claude/claude_state_4487_tests.rs"] mod claude_state_4487_tests;

use super::attach_ready::{AttachReady, Lines, Turn};
use super::roster::Window;
use crate::hex_lower::hex_of;
use crate::partner::id::PartnerId;
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub const CLAUDE_PLUGIN_SOURCE: &str = "claude-plugin";
pub const CLAUDE_SESSION_SOURCE: &str = "claude-session";

pub fn state_source_of(w: &Window) -> Option<&'static str> {
    match w.engine.as_str() {
        codex::ENGINE_ID => Some(codex::STATE_SOURCE),
        pi::ENGINE_ID => Some(pi::STATE_SOURCE),
        acp::ENGINE_ID => Some(acp::STATE_SOURCE),
        "claude" if w.pid != 0 => Some(if w.mod_loaded { CLAUDE_PLUGIN_SOURCE } else { CLAUDE_SESSION_SOURCE }),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    Paused,
    Closed,
}

impl Hold {
    pub fn why(self) -> &'static str {
        match self {
            Hold::Paused => "它的視窗被按過中斷，要有人在那個視窗送出一句話，才會接著處理。",
            Hold::Closed => "它的視窗關掉了，下次打開時才會接著處理。",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum EngineEvent {
    Sent(String),
    Fail(String, String),
    UpstreamFail { id: String, reason: String, retryable: bool },
    TurnOk { worker: String, id: String },
    Reply { from: String, text: String, mail_id: Option<String> },
    Later { from: String, id: String, text: String },
    Timer { task: String, asked_by: Option<String> },
    Background { id: String, on: bool },
    RosterChanged(&'static str),
    RosterRefreshed,
    Replied(String),
    Held(String, Hold),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LetterSeen {
    Queued,
    Entered { ran: bool },
    Over,
    Cut,
}
pub type EventTx = mpsc::UnboundedSender<EngineEvent>;

#[derive(Clone, Debug)]
pub struct Notice {
    pub to_node: String,
    pub to_agent: Option<String>,
    pub body: String,
    pub from_agent: String,
    pub lost: Arc<tokio::sync::Notify>,
}
pub type Notifier = Arc<dyn Fn(Notice) + Send + Sync>;

/// 缺固定編號鍵、沒載入的舊筆名字（#2479）。一筆一個名字（兩份名冊各有一筆同名的就列兩次）
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
pub struct KeylessList {
    /// 記在名冊裡、可以整批移除的
    pub removable: Vec<String>,
    /// 寫在手寫設定檔裡、要本人改檔的
    pub config: Vec<String>,
    pub same_name: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OpenWindow {
    pub pid: u32,
    pub name: String,
    pub cwd: String,
    pub session_id: String,
}

fn partner_gone() -> String {
    crate::i18n::text("zh-Hant", "mail.partner_gone", &[])
}

const FILL_UNSUPPORTED: &str = "這類夥伴不能補設定";

pub trait Engine: Send + Sync {
    fn id(&self) -> &'static str;
    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>>;
    fn deliver(&self, id: &str, to: &str, text: &str) -> Result<(), String>;
    fn deliver_at(&self, _at: &PartnerId, id: &str, to: &str, text: &str) -> Result<(), String> {
        self.deliver(id, to, text)
    }
    fn fixed_id_of(&self, _to: &str) -> Option<String> {
        None
    }
    fn deliver_by_id(&self, _fixed_id: &str, _id: &str, _to: &str, _text: &str) -> Result<(), String> {
        Err(partner_gone())
    }
    fn deliver_followed(&self, _id: &str, _to: &str, _text: &str) -> Option<Result<(String, u32), String>> {
        None
    }
    fn letter_seen(&self, _sid: &str, _id: &str) -> Option<LetterSeen> {
        None
    }
    fn holding(&self, _id: &str) -> bool {
        false
    }
    fn reads_frame(&self, _sid: &str) -> bool {
        true
    }
    fn failed_provider(&self, _sid: &str) -> Option<String> {
        None
    }
    fn start(&self);
    fn stop(&self);
    fn poll(&self) {}
    fn keyless(&self) -> KeylessList {
        KeylessList::default()
    }
    /// 把名冊裡缺固定編號鍵的舊筆整批移除；手寫的設定檔不動
    fn remove_keyless(&self) -> Result<(), String> {
        Ok(())
    }
    /// 使用者確認後，替寫在設定檔、缺固定編號的夥伴補編號並讓它們回到名單（#2702）；回補了幾位。預設：不支援（[`FILL_UNSUPPORTED`]）
    fn fill_keyless(&self) -> Result<usize, String> {
        Err(FILL_UNSUPPORTED.into())
    }
    /// 遠端管理這個引擎的工作者（只有 ACP 有）
    fn acp_admin(&self) -> Option<Arc<dyn acp_admin::AcpAdmin>> {
        None
    }
    /// true＝轉交（Sent）時核心不 ack，等引擎報 [`EngineEvent::Replied`] 且回覆都寄成功才 ack；也不對它送「還沒回覆」的提醒（Aegis 引擎）。其他引擎維持原行為
    fn ack_after_reply(&self) -> bool {
        false
    }
    /// true＝寄件人說不需回覆也照問、照回（Aegis）。其他引擎照寄件人說的
    fn always_replies(&self) -> bool {
        false
    }
    /// 信上的收件名（例如成員代號）換成名單上的名字；不認得回 None
    fn canonical_name(&self, _name: &str) -> Option<String> {
        None
    }
    /// 沒指定收件人的信的預設視窗名（使用者沒另外指定時才用）
    fn default_window(&self) -> Option<String> {
        None
    }
    fn open_windows(&self) -> Vec<OpenWindow> {
        vec![]
    }
    fn service_pids(&self) -> Vec<u32> {
        vec![]
    }
    fn unreachable_reply(&self, _name: &str) -> Option<String> {
        None
    }
    fn down_windows(&self) -> Vec<Window> {
        Vec::new()
    }
    fn down_reply(&self, _asked: &str) -> Option<String> {
        None
    }
    fn unaddressed_reply(&self) -> Option<String> {
        None
    }
}

// ---- 記下自己開的子程序 PID ----------------------------------------------------------------------

/// engine.pids：引擎開的子程序（一行一個 pid）。ASN 被硬砍後，下次啟動只關這些、而且父程序還是上一個橋的
pub struct PidBook {
    file: PathBuf,
    pids: Mutex<Vec<u32>>,
}
impl PidBook {
    pub fn new(work_dir: &Path) -> Arc<PidBook> {
        Arc::new(PidBook { file: work_dir.join("engine.pids"), pids: Mutex::new(vec![]) })
    }
    fn save(&self, v: &[u32]) {
        // 引擎開的子程序 pid 清單（ASN 被硬砍後下次啟動才用），掉了只是少關一次：純狀態
        let body: String = v.iter().map(|p| format!("{p}\n")).collect();
        let _ = crate::settings::atomic::write(&self.file, body.as_bytes(), crate::settings::atomic::STATE);
    }
    pub fn add(&self, pid: u32) {
        if pid == 0 {
            return;
        }
        let mut g = self.pids.lock().unwrap();
        if !g.contains(&pid) {
            g.push(pid);
        }
        self.save(&g);
    }
    pub fn remove(&self, pid: u32) {
        let mut g = self.pids.lock().unwrap();
        g.retain(|p| *p != pid);
        self.save(&g);
    }
    #[cfg(test)]
    pub fn current(&self) -> Vec<u32> {
        self.pids.lock().unwrap().clone()
    }
}

/// 啟動時清上一個橋留下的引擎子程序：只關 engine.pids 記的、仍活著、而且父程序是上一個橋（已不在）的。回傳 log 行
pub fn cleanup_orphans(work_dir: &Path, self_pid: u32, table: &HashMap<u32, u32>, kill: impl Fn(u32) -> bool) -> Vec<String> {
    let file = work_dir.join("engine.pids");
    let listed: Vec<u32> = std::fs::read_to_string(&file).unwrap_or_default().lines().filter_map(|l| l.trim().parse().ok()).collect();
    let last = std::fs::read_to_string(super::orphans::last_file(work_dir)).ok().and_then(|t| t.trim().parse::<u32>().ok()).unwrap_or(0);
    let mut logs = vec![];
    if !listed.is_empty() {
        let victims = super::orphans::orphans_of(table, last, self_pid);
        for pid in listed.iter().filter(|p| victims.contains(p)) {
            logs.push(format!("killed engine orphan pid={pid} left by previous bridge pid={last}: {}", if kill(*pid) { "ok" } else { "failed" }));
        }
    }
    let _ = std::fs::remove_file(&file);
    logs
}

// ---- 內建通道夥伴的固定編號鍵 --------------------------------------------------------------------

/// 新建內建通道夥伴時給的固定編號鍵（#2479）：20 個十六進位字元亂數，不由名字推導。只在新建那一刻呼叫（開新夥伴、接手）
fn new_worker_id() -> String {
    let mut b = [0u8; 10];
    getrandom::fill(&mut b).expect("系統亂數不可用");
    hex_of(&b)
}

// ---- 子程序環境 ---------------------------------------------------------------------------------

/// ACP agent 的子程序環境：白名單，不繼承任何金鑰（*_API_KEY、*_TOKEN、*SECRET* 一律不帶）。
/// 登入狀態讀的是各 CLI 自己在 HOME 底下的憑證檔，不靠環境變數。extra＝工作者設定 env_pass 列的變數
pub fn acp_clean_env(vars: &[(String, String)], extra: &[String]) -> Vec<(String, String)> {
    const KEEP: [&str; 27] = [
        "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "TEMP", "TMP", "USERNAME",
        "COMPUTERNAME", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "LANG", "LC_ALL", "TERM",
        "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    ];
    vars.iter().filter(|(k, _)| KEEP.contains(&k.to_uppercase().as_str()) || extra.iter().any(|n| n == k)).cloned().collect()
}

/// Codex 子程序（app-server、codex queue、--version）的環境：
/// 清掉 OPENAI_API_KEY／CODEX_API_KEY（帳務要走使用者自己的 ChatGPT 登入額度）、繼承來的視窗識別（CODEX_THREAD_ID 等）、
/// NO_COLOR、CLAUDE*、仲介金鑰；保留 CODEX_HOME 與其他
pub fn codex_child_env(vars: &[(String, String)]) -> Vec<(String, String)> {
    const DROP: [&str; 10] = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_CI", "NO_COLOR", "ASN_RELAY_KEY", "ASN_RELAY_ANON_KEY", "IRORI_RELAY_KEY", "IRORI_RELAY_ANON_KEY"];
    let kept: Vec<(String, String)> = vars
        .iter()
        .filter(|(k, _)| {
            let u = k.to_uppercase();
            !(DROP.contains(&u.as_str()) || u.starts_with("CLAUDE") || u.starts_with("CODEX_SANDBOX") || u.starts_with("CODEX_MANAGED"))
        })
        .cloned()
        .collect();
    // 登記過的非金鑰變數新舊名都帶（沒更新的舊程式照樣讀得到）
    crate::envc::mirror_vec(kept)
}

/// 讀環境快照。名字登記在 [`crate::envc::PAIRS`] 的，新名（ASN_）優先、沒有才讀舊名（IRORI_）；其他名字照舊精確比對
/// 這份快照是本程序的環境（`engine_env`），退回舊名時記進 `envc::USED`（名單回報的 used_legacy_env）
pub fn env_get(vars: &[(String, String)], k: &str) -> Option<String> {
    if crate::envc::legacy(k).is_some() {
        return crate::envc::pick_from_noting(vars, k);
    }
    vars.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|(_, v)| v.clone())
}

// ---- 引擎集合 -----------------------------------------------------------------------------------

/// 建引擎需要的東西
#[derive(Clone)]
pub struct EngineCtx {
    pub log: rpc::Log,
    pub work_dir: PathBuf,
    /// 使用者家目錄（~/.codex 等的位置；測試指到暫存資料夾）
    pub home: PathBuf,
    pub agents_file: PathBuf,
    /// 子程序環境的來源（啟動時的環境變數快照；測試換成假的）
    pub env: Arc<Vec<(String, String)>>,
    pub events: EventTx,
    pub notify: Notifier,
    pub pids: Arc<PidBook>,
    /// ASN 資料夾（launch-prefs.json 在這裡；開新夥伴佇列驗證工作資料夾授權用）；測試與沒有資料夾的情況是 None
    pub data_dir: Option<PathBuf>,
    /// 往來記錄資料夾（換班接手、換新對話時把名下的往來記錄當前情帶進新對話）；測試與沒有的情況是 None
    pub handoff_dir: Option<PathBuf>,
}

impl EngineCtx {
    pub fn log(&self, m: impl Into<String>) {
        (self.log)(m.into())
    }
}

pub struct EngineSet {
    engines: Vec<Arc<dyn Engine>>,
    cache: Mutex<HashMap<&'static str, Vec<Window>>>,
    events: EventTx,
    files: Mutex<Option<AttachReady>>,
    lines: Lines,
}

fn signature(ws: &[Window]) -> Vec<(String, String, Option<String>, String)> {
    ws.iter().map(|w| (w.name.clone(), w.label().to_string(), w.status.clone(), w.engine.clone())).collect()
}

impl EngineSet {
    pub fn new(engines: Vec<Arc<dyn Engine>>, events: EventTx) -> Arc<EngineSet> {
        Arc::new(EngineSet { engines, cache: Mutex::new(HashMap::new()), events, files: Mutex::new(None), lines: Lines::default() })
    }
    pub fn has(&self, id: &str) -> bool {
        self.engines.iter().any(|e| e.id() == id)
    }
    pub fn start(&self) {
        for e in &self.engines {
            e.start();
        }
    }
    pub fn stop(&self) {
        for e in &self.engines {
            e.stop();
        }
    }
    async fn refresh_engine(&self, e: &Arc<dyn Engine>) -> bool {
        if let Some(ws) = e.list().await {
            let mut g = self.cache.lock().unwrap();
            let changed = g.get(e.id()).map(|old| signature(old)) != Some(signature(&ws));
            g.insert(e.id(), ws);
            return changed;
        }
        false
    }
    pub async fn refresh_one(&self, id: &str) -> bool {
        match self.engines.iter().find(|e| e.id() == id) {
            Some(e) => self.refresh_engine(e).await,
            None => false,
        }
    }
    pub async fn refresh_all(&self) -> bool {
        let mut changed = false;
        for e in &self.engines {
            if self.refresh_engine(e).await {
                changed = true;
            }
        }
        changed
    }
    pub fn reads_frame(&self, engine: &str, sid: &str) -> bool {
        self.engines.iter().find(|e| e.id() == engine).is_none_or(|e| e.reads_frame(sid))
    }
    pub fn failed_provider(&self, engine: &str, sid: &str) -> Option<String> {
        self.engines.iter().find(|e| e.id() == engine).and_then(|e| e.failed_provider(sid))
    }
    pub fn poll(&self) {
        for e in &self.engines {
            e.poll();
        }
    }
    /// 這個引擎代號的信是不是「寄回成功才 ack」
    pub fn ack_after_reply(&self, engine: &str) -> bool {
        self.engines.iter().any(|e| e.id() == engine && e.ack_after_reply())
    }
    pub fn holding(&self, id: &str) -> bool {
        self.engines.iter().any(|e| e.holding(id))
    }
    pub fn open_windows(&self) -> Vec<OpenWindow> {
        self.engines.iter().flat_map(|e| e.open_windows()).collect()
    }
    pub fn window_pids(&self) -> Vec<u32> {
        self.open_windows().iter().map(|w| w.pid).collect()
    }
    pub fn service_pids(&self) -> Vec<u32> {
        self.engines.iter().flat_map(|e| e.service_pids()).collect()
    }
    pub fn always_replies(&self, engine: &str) -> bool {
        self.engines.iter().any(|e| e.id() == engine && e.always_replies())
    }
    pub fn canonical_name(&self, name: &str) -> String {
        self.engines.iter().find_map(|e| e.canonical_name(name)).unwrap_or_else(|| name.to_string())
    }
    pub fn default_window(&self) -> Option<String> {
        self.engines.iter().find_map(|e| e.default_window())
    }
    pub fn unreachable_reply(&self, name: &str) -> Option<String> {
        self.engines.iter().find_map(|e| e.unreachable_reply(name))
    }
    pub fn down_reply(&self, asked: &str) -> Option<String> {
        self.engines.iter().find_map(|e| e.down_reply(asked))
    }
    pub fn unaddressed_reply(&self) -> Option<String> {
        self.engines.iter().find_map(|e| e.unaddressed_reply())
    }
    /// 各引擎缺固定編號鍵的舊筆（現讀）
    pub fn keyless(&self) -> KeylessList {
        let mut all = KeylessList::default();
        for e in &self.engines {
            let one = e.keyless();
            all.removable.extend(one.removable);
            all.config.extend(one.config);
            all.same_name.extend(one.same_name);
        }
        all
    }
    /// 各引擎各自移除；有一個沒成功就回錯（其他的照做）
    pub fn remove_keyless(&self) -> Result<(), String> {
        let errors: Vec<String> = self.engines.iter().filter_map(|e| e.remove_keyless().err()).collect();
        if errors.is_empty() { Ok(()) } else { Err(errors.join("；")) }
    }
    /// 各引擎各自補編號（不支援的略過）；回補了幾位，有失敗就回第一個白話原因
    pub fn fill_keyless(&self) -> Result<usize, String> {
        let mut total = 0;
        for e in &self.engines {
            match e.fill_keyless() {
                Ok(n) => total += n,
                Err(m) if m == FILL_UNSUPPORTED => {}
                Err(m) => return Err(m),
            }
        }
        Ok(total)
    }
    /// ACP 工作者的遠端管理入口（沒載入 ACP 引擎回 None）
    pub fn acp_admin(&self) -> Option<Arc<dyn acp_admin::AcpAdmin>> {
        self.engines.iter().find_map(|e| e.acp_admin())
    }
    /// 至少有一個引擎成功列過名單
    pub fn has_result(&self) -> bool {
        !self.cache.lock().unwrap().is_empty()
    }
    pub fn windows(&self) -> Vec<Window> {
        let mut list: Vec<Window> = {
            let g = self.cache.lock().unwrap();
            self.engines.iter().flat_map(|e| g.get(e.id()).cloned().unwrap_or_default()).collect()
        };
        super::own_windows::keep_windows(&mut list);
        list
    }
    pub fn down_windows(&self) -> Vec<Window> {
        let mut list: Vec<Window> = self.engines.iter().flat_map(|e| e.down_windows()).collect();
        super::own_windows::keep_windows(&mut list);
        list
    }
    pub fn deliver(&self, engine: &str, at: &PartnerId, id: &str, to: &str, text: &str) -> Result<(), String> {
        match self.engines.iter().find(|e| e.id() == engine) {
            Some(e) => {
                let Some((files, mut turn)) = self.files_for(engine, at, text) else { return e.deliver_at(at, id, to, text) };
                let (e, events, fixed_id, id, to, text) = (e.clone(), self.events.clone(), e.fixed_id_of(to), id.to_string(), to.to_string(), text.to_string());
                crate::rt::spawn(async move {
                    let text = files.fill(text).await;
                    turn.come().await;
                    let handed = match fixed_id {
                        Some(who) => e.deliver_by_id(&who, &id, &to, &text),
                        None => e.deliver(&id, &to, &text),
                    };
                    if let Err(why) = handed {
                        if events.send(EngineEvent::Fail(id, why)).is_err() {
                            (files.log)("附件下載好了，但收發室已經停止，這封等下次啟動再送".into());
                        }
                    }
                });
                Ok(())
            }
            None => Err(format!("沒有載入「{engine}」引擎")),
        }
    }
    pub fn set_files(&self, f: AttachReady) {
        *self.files.lock().unwrap() = Some(f);
    }
    fn files_for(&self, engine: &str, at: &PartnerId, text: &str) -> Option<(AttachReady, Turn)> {
        let files = matches!(engine, "codex" | "acp").then(|| self.files.lock().unwrap().clone())??;
        let turn = self.lines.join(at, files.wanted(text))?;
        Some((files, turn))
    }
    pub fn deliver_followed(&self, engine: &str, at: &PartnerId, id: &str, to: &str, text: &str) -> Result<Option<(String, u32)>, String> {
        match self.engines.iter().find(|e| e.id() == engine).and_then(|e| e.deliver_followed(id, to, text)) {
            Some(followed) => followed.map(Some),
            None => self.deliver(engine, at, id, to, text).map(|()| None),
        }
    }
    pub fn letter_seen(&self, sid: &str, id: &str) -> Option<LetterSeen> {
        self.engines.iter().find_map(|e| e.letter_seen(sid, id))
    }
    pub fn spawn_refresher(self: &Arc<Self>, every_ms: u64) -> crate::rt::JoinHandle<()> {
        let me = self.clone();
        crate::rt::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(every_ms.max(50))).await;
                if me.refresh_all().await {
                    let _ = me.events.send(EngineEvent::RosterRefreshed);
                }
            }
        })
    }
}

pub fn selected(spec: Option<&str>, agents_file: &Path) -> (bool, bool) {
    match spec.map(|s| s.split(',').map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).collect::<Vec<_>>()) {
        Some(list) => (list.iter().any(|x| x == "acp"), list.iter().any(|x| x == "codex")),
        None => (agents_file.is_file(), true),
    }
}

/// 是否載入 pi 引擎：沒設 ASN_ENGINES 就載入；有設就看有沒有列 pi
pub fn want_pi(spec: Option<&str>) -> bool {
    spec.map(|s| s.split(',').any(|x| x.trim().eq_ignore_ascii_case("pi"))).unwrap_or(true)
}

/// 實際要用的引擎清單（#467）
#[derive(Clone, Debug, PartialEq, Default)]
pub struct EngineSpec {
    pub spec: Option<String>,
    /// 清單來自舊名、裡面沒列 pi，所以自動補上 pi（啟動時記一行 log）
    pub pi_added: bool,
}

/// ASN_ENGINES 與舊名（IRORI_ENGINES）的原值 → 實際清單。
/// 舊名是以前機器橋留下的清單，那時還沒有 pi：只有舊名時 pi 一律載入。新名跟舊名一樣也當作舊名
/// （ASN 給子程序的環境兩個名字都帶，見 envc::mirror，從那裡開的 ASN 會兩個都看到）。新名明確設了就照它。
pub fn engine_spec(new: Option<&str>, old: Option<&str>) -> EngineSpec {
    let clean = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let (n, o) = (clean(new), clean(old));
    match (n, o) {
        (Some(n), o) if o.as_deref() != Some(n.as_str()) => EngineSpec { spec: Some(n), pi_added: false },
        (_, Some(o)) if !want_pi(Some(&o)) => EngineSpec { spec: Some(format!("{o},pi")), pi_added: true },
        (_, o) => EngineSpec { spec: o, pi_added: false },
    }
}

/// 名單上「看得到 pi 程序、但沒登記成可收信視窗」的原因（#467）：pi 那段沒載入＝被設定關掉；有載入＝擴充沒裝或不相容
pub fn pi_unregistered_detail(pi_loaded: bool) -> &'static str {
    if pi_loaded {
        PI_NOT_REGISTERED
    } else {
        PI_DISABLED
    }
}
// 畫面上的字不寫變數名（留在 log）：pi 那段沒載入＝ASN_ENGINES 沒列 pi
pub const PI_DISABLED: &str = "這台的設定把 pi 關掉了，收不到信、不能改名";
pub const PI_NOT_REGISTERED: &str = "這個 pi 沒有接上 ASN：沒裝 ASN 的 pi 擴充，或 pi 版本和擴充不相容";

pub fn build(ctx: &EngineCtx, spec: Option<&str>) -> Option<Arc<EngineSet>> {
    let (want_acp, want_codex) = selected(spec, &ctx.agents_file);
    let mut v: Vec<Arc<dyn Engine>> = vec![];
    for cfg in service::configured(&ctx.env, spec) {
        v.push(Arc::new(service::ServiceEngine::new(ctx.clone(), cfg)));
    }
    if want_acp || spec.is_none() {
        v.push(Arc::new(acp::AcpEngine::new(ctx.clone(), None)));
    }
    if want_codex {
        v.push(Arc::new(codex::CodexEngine::new(ctx.clone())));
    }
    // pi 視窗（裝了 ASN 擴充的互動 pi）：沒設 ASN_ENGINES 就自動載入（只讀一個資料夾，沒有子程序）；有設就要明寫 pi
    if want_pi(spec) {
        v.push(Arc::new(pi::PiEngine::new(ctx.clone())));
    }
    if v.is_empty() {
        return None;
    }
    Some(EngineSet::new(v, ctx.events.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kv(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn _2479_c2_新的固定編號是二十個十六進位字元_兩次不同() {
        let (a, b) = (new_worker_id(), new_worker_id());
        assert!([&a, &b].iter().all(|x| x.len() == 20 && x.chars().all(|c| c.is_ascii_hexdigit())), "{a} {b}");
        assert_ne!(a, b);
    }

    #[test]
    fn acp_子程序環境是白名單_金鑰不外洩_env_pass_才帶() {
        let vars = kv(&[("PATH", "p"), ("Home", "h"), ("GEMINI_API_KEY", "k"), ("OPENAI_API_KEY", "k2"), ("IRORI_RELAY_KEY", "k3"), ("ASN_RELAY_KEY", "k4"), ("FAKE_X", "1"), ("USERPROFILE", "u")]);
        let out = acp_clean_env(&vars, &[]);
        let names: Vec<&str> = out.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(names, vec!["PATH", "Home", "USERPROFILE"]);
        let out = acp_clean_env(&vars, &["FAKE_X".to_string()]);
        assert!(out.iter().any(|(k, _)| k == "FAKE_X"));
        assert!(!out.iter().any(|(k, _)| k.contains("KEY")));
    }

    #[test]
    fn codex_子程序環境_清金鑰與視窗識別_留_codex_home() {
        let vars = kv(&[("PATH", "p"), ("OPENAI_API_KEY", "k"), ("codex_api_key", "k"), ("CODEX_THREAD_ID", "t"), ("CODEX_SANDBOX_NETWORK_DISABLED", "1"), ("CLAUDECODE", "1"), ("NO_COLOR", "1"), ("IRORI_RELAY_KEY", "x"), ("CODEX_HOME", "D:/c"), ("OTHER", "o")]);
        let names: Vec<String> = codex_child_env(&vars).into_iter().map(|(k, _)| k).collect();
        assert_eq!(names, vec!["PATH", "CODEX_HOME", "OTHER"]);
    }

    #[test]
    fn codex_子程序環境_金鑰新舊名都擋_非金鑰的改名變數新舊名都帶() {
        let vars = kv(&[("PATH", "p"), ("ASN_RELAY_KEY", "k1"), ("ASN_RELAY_ANON_KEY", "a1"), ("IRORI_RELAY_KEY", "k2"), ("IRORI_RELAY_ANON_KEY", "a2"), ("IRORI_RELAY_ID", "N")]);
        let out = codex_child_env(&vars);
        let get = |k: &str| out.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        for secret in ["ASN_RELAY_KEY", "ASN_RELAY_ANON_KEY", "IRORI_RELAY_KEY", "IRORI_RELAY_ANON_KEY"] {
            assert_eq!(get(secret), None, "{secret} 不該帶進子程序");
        }
        assert_eq!(get("IRORI_RELAY_ID"), Some("N"));
        assert_eq!(get("ASN_RELAY_ID"), Some("N"));
    }

    #[test]
    fn env_get_只設舊名_只設新名_兩個都設以新名為準() {
        assert_eq!(env_get(&kv(&[("IRORI_CODEX_BIN", "/o")]), "ASN_CODEX_BIN").as_deref(), Some("/o"));
        assert_eq!(env_get(&kv(&[("ASN_CODEX_BIN", "/n")]), "ASN_CODEX_BIN").as_deref(), Some("/n"));
        assert_eq!(env_get(&kv(&[("ASN_CODEX_BIN", "/n"), ("IRORI_CODEX_BIN", "/o")]), "ASN_CODEX_BIN").as_deref(), Some("/n"));
        assert_eq!(env_get(&kv(&[("OTHER", "x")]), "other").as_deref(), Some("x"), "沒登記的名字照舊大小寫不分比對");
    }

    #[test]
    fn pi_引擎_沒設自動載入_有設要明寫() {
        assert!(want_pi(None));
        assert!(want_pi(Some("claude, PI")));
        assert!(!want_pi(Some("claude,acp")));
        assert!(!want_pi(Some("")));
    }

    #[test]
    fn 引擎清單_只有舊名時一律補上_pi_新名明確設了就照它() {
        let s = |spec: &str, pi_added| EngineSpec { spec: Some(spec.into()), pi_added };
        assert_eq!(engine_spec(None, Some("claude,acp,codex")), s("claude,acp,codex,pi", true), "工作機的情況：舊名沒列 pi");
        assert_eq!(engine_spec(Some(" "), Some("claude,acp,codex")), s("claude,acp,codex,pi", true), "新名空白＝沒設");
        assert_eq!(engine_spec(Some("claude,acp,codex"), Some("claude,acp,codex")), s("claude,acp,codex,pi", true), "兩個一樣＝ASN 帶給子程序的，當舊名");
        assert_eq!(engine_spec(None, Some("claude,pi")), s("claude,pi", false), "舊名已列 pi：不用補");
        assert_eq!(engine_spec(Some("claude,acp"), None), s("claude,acp", false), "新名明確設了：照它，不補 pi");
        assert_eq!(engine_spec(Some("claude"), Some("claude,acp,codex")), s("claude", false), "新名和舊名不同：照新名");
        assert_eq!(engine_spec(None, None), EngineSpec::default());
        assert!(want_pi(engine_spec(None, Some("claude,acp,codex")).spec.as_deref()));
        assert_eq!(pi_unregistered_detail(false), PI_DISABLED);
        assert_eq!(pi_unregistered_detail(true), PI_NOT_REGISTERED);
    }

    #[test]
    fn 選引擎_有設就照它_沒設就自動() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        assert_eq!(selected(None, &f), (false, true), "還沒裝 Codex 也載入：之後裝好才接得上");
        std::fs::write(&f, "{}").unwrap();
        assert_eq!(selected(None, &f), (true, true));
        assert_eq!(selected(Some("claude"), &f), (false, false), "ASN_ENGINES=claude 關掉其他引擎");
        assert_eq!(selected(Some("claude, ACP"), &f), (true, false));
        assert_eq!(selected(Some("codex"), &f), (false, true));
    }

    #[test]
    fn 守門_引擎的每個子程序都先清環境_acp_用白名單_codex_用過濾清單() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("bridge").join("engines");
        let needle = ["Command", "::new("].concat();
        let (mut seen, mut bad) = (0, vec![]);
        for e in std::fs::read_dir(&dir).unwrap().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.ends_with(".rs") || name == "mod.rs" {
                continue;
            }
            let src = std::fs::read_to_string(e.path()).unwrap();
            let mut from = 0;
            while let Some(i) = src[from..].find(&needle) {
                let at = from + i + needle.len();
                seen += 1;
                let mut end = (at + 700).min(src.len());
                while !src.is_char_boundary(end) {
                    end -= 1;
                }
                let tail = &src[at..end];
                let tail = tail.find(&needle).map(|n| &tail[..n]).unwrap_or(tail);
                if !tail.contains(".env_clear()") {
                    bad.push(format!("{name}（第 {} 行）", src[..at].matches('\n').count() + 1));
                }
                from = at;
            }
        }
        assert!(seen >= 2, "掃描器壞了：只掃到 {seen} 處");
        assert!(bad.is_empty(), "這些子程序沒有先 env_clear，會繼承呼叫端的環境：{bad:?}");
        // 傳進去的環境一定先過濾：ACP 兩種驅動用白名單、Codex 用過濾清單
        for (file, src, f) in [("acp.rs", include_str!("acp.rs"), "acp_clean_env(&"), ("acp_agy.rs", include_str!("acp_agy.rs"), "acp_clean_env(&"), ("codex.rs", include_str!("codex.rs"), "codex_child_env(&")] {
            assert!(src.contains(f), "{file} 的子程序環境沒有經過 {f}");
        }
        assert!(!include_str!("acp_client.rs").contains("std::env::vars"), "ACP 用戶端不能直接用目前的環境");
    }

    #[test]
    fn pid_帳本_只關記下的_而且父程序是上一個橋() {
        let d = tempfile::tempdir().unwrap();
        let book = PidBook::new(d.path());
        book.add(11);
        book.add(12);
        book.add(11);
        book.remove(12);
        assert_eq!(book.current(), vec![11]);
        book.add(13);
        std::fs::write(super::super::orphans::last_file(d.path()), "5").unwrap();
        // 11 是上一個橋(5)的孩子、已不在表裡的 13 不碰、14 沒記在帳本上不碰
        let table: HashMap<u32, u32> = [(11, 5), (14, 5), (20, 1)].into_iter().collect();
        let killed = Mutex::new(vec![]);
        let logs = cleanup_orphans(d.path(), 99, &table, |p| {
            killed.lock().unwrap().push(p);
            true
        });
        assert_eq!(*killed.lock().unwrap(), vec![11]);
        assert_eq!(logs.len(), 1);
        assert!(!d.path().join("engine.pids").exists(), "清完帳本");
        // 上一個橋還活著（在表裡）：什麼都不碰
        book.add(11);
        let alive: HashMap<u32, u32> = [(5, 1), (11, 5)].into_iter().collect();
        assert!(cleanup_orphans(d.path(), 99, &alive, |_| panic!("不該殺")).is_empty());
    }
}
