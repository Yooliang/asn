use super::core::BridgeLog;
use super::result_outbox::ResultOutbox;
use crate::handed::{Got, Handed};
use crate::launch::awaiting::Unmatched;
use crate::launch::config::{check_launch, load_launch_config_from, Bootstrap, LaunchConfig, LaunchReq};
use crate::launch::profiles::{LaunchMode, Profile};
use super::engines::acp_config::WorkerKey;
use super::engines::partner_queue as pq;
use crate::relay::Relay;
use crate::vendor_adapter;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

const HOUR_MS: u64 = 3_600_000;
const MAX_CWD: usize = 50;
const BG_MODEL_GRACE_MS: u64 = 10_000;
const SELF_VERIFY_HEADLESS_SAME_NAME: &str = "[自驗 #3816] 先開一個停在確認畫面的夥伴再遠端開同名（應被擋） 過";

use crate::heartbeat::now_ms;

/// 視窗出現後交給核心處理的事件（刷新名單、送第一句話）
#[derive(Clone, Debug, PartialEq)]
pub struct Launched {
    pub id: String,
    pub requested_by: String,
    pub name: String,
    pub first_message: Option<String>,
    pub partner_id: Option<String>,
}

/// 設定與「開視窗」這兩件事抽成介面，測試可換成假的（假設定、假視窗程式）
pub trait LaunchEnv: Send + Sync {
    /// fresh＝要最新的（執行前的再驗一次）；false 可用快取（名單回報每分鐘一次）
    fn config(&self, fresh: bool) -> Result<LaunchConfig, String>;
    /// 開視窗：回外層視窗的 PID。config／profile／name／cwd 都已驗過；pi_args＝經 pi 的 --provider／--model（已驗過，沒帶就是空）；
    /// model＝遠端指定的 Claude 視窗型號（#2353，已驗過；沒指定就是 None，與 pi_args 不並存）
    fn start(&self, config: &LaunchConfig, profile: &str, name: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String>;
    /// 同 `start`，另外指定這個新視窗的對話編號（命令列帶 `--session-id <session>`，#2903 手機開新夥伴預留編號）。
    /// 預設沒有這個能力，退回 `start`（不帶對話編號）
    #[allow(clippy::too_many_arguments)]
    fn start_fresh(&self, config: &LaunchConfig, profile: &str, title: &str, cwd: &str, pi_args: &[String], model: Option<&str>, _session: &str) -> Result<u32, String> {
        self.start(config, profile, title, cwd, pi_args, model)
    }
    /// 這台電腦的 agy 現在列得出這個型號嗎（遠端開 Gemini 背景夥伴帶型號，#2353）：Ok(false)＝清單讀到了但沒有；
    /// Err＝讀不到清單（沒裝、沒登入、第一次還沒讀完）。預設讀不到＝拒絕，不放行沒核對過的型號
    fn agy_model_listed(&self, _model: &str) -> Result<bool, String> {
        Err(AGY_LIST_UNREADABLE.into())
    }
    fn muse_model_listed(&self, _model: &str) -> Result<bool, String> {
        Err(remote_model::muse_unreadable())
    }
    /// 這台電腦上有沒有同名而且還活著的夥伴視窗（#654）：名單快取之外再即時查一次（程序編號、啟動時間都核對），
    /// 擋住「名單還沒更新、視窗還沒上線」時遠端又開出第二個同名視窗。預設沒有（測試用的環境不用查）
    fn live_window(&self, _engine: &str, _name: &str) -> bool {
        false
    }
    fn claude_same_window(&self, _engine: &str, _window_title: &str) -> Option<String> {
        None
    }
    fn pi_listed(&self, _provider: &str, _model: &str) -> bool {
        false
    }
    /// 背景工作者：再驗一次（授權資料夾、名字、執行檔）後排進佇列，由引擎消化。work_dir＝橋的工作資料夾。
    /// model＝遠端指定的型號：跟著佇列項目走，工作者建立時優先採用（這裡不寫型號紀錄）
    fn enqueue_background(&self, _config: &LaunchConfig, _profile: &str, _name: &str, _cwd: &str, _model: Option<&str>, _work_dir: &Path) -> Result<(), String> {
        Err("這台電腦不能開背景夥伴".into())
    }
    /// 各家 CLI 的型號清單（#2353 摘要的 `models`）：JSON 陣列，已套回報上限、不含原因原文；不等探測。
    /// 預設 Null＝不回報（測試用的環境不能去跑真的 CLI）
    fn models(&self) -> Value {
        Value::Null
    }
    fn own_logins(&self) -> Vec<(String, &'static str)> { Vec::new() }
    fn remote_consent(&self) -> bool {
        false
    }
    /// 沒有視窗的建置（asn-bridge）：開不了 asn終端，也沒有設定頁（#2863 3c）。預設不是
    fn windowless(&self) -> bool {
        false
    }
    /// 沒有視窗版：這台現在能不能被看畫面（說明句要不要叫人去看）。預設不能
    fn screen_viewable(&self) -> bool {
        false
    }
    /// asn終端服務這次啟動有在使用嗎。預設沒有
    fn term_service_active(&self) -> bool {
        false
    }
    /// 讀畫面（背景工作）對這個名字的視窗目前判斷的畫面代號，只認 trust／bypass_warning；逾時訊息用它講清楚卡在哪。預設沒有
    fn screen_code(&self, _name: &str) -> Option<&'static str> {
        None
    }
    fn peek_screen(&self, _name: &str) -> Option<crate::launch::stuck_notice::WhereStuck> {
        None
    }
    fn late_window(&self, _session: &str) -> Option<bool> {
        None
    }
    /// 本機設定裡找得到這個 CLI（tool＝agy 或 grok）嗎：只看設定與檔案／PATH，不下載、不執行。預設找不到
    fn term_cli_found(&self, _config: &LaunchConfig, _tool: &str) -> bool {
        false
    }
    fn close_unmatched(&self, _session: &str, _paired: &dyn Fn(&str) -> bool) -> Unmatched { crate::launch::awaiting::no_service() }
    fn start_term(&self, _config: &LaunchConfig, _tool: &str, _name: &str, _cwd: &str) -> Result<(String, bool), String> {
        Err("這台電腦不能開 asn終端".into())
    }
}

pub fn remote_term_tool(id: &str) -> Option<&'static str> {
    vendor_adapter::by_asn_terminal_id(id).map(|v| v.program())
}

fn term_config_key(tool: &str) -> &'static str {
    vendor_adapter::for_asn_terminal(tool).map_or("", |v| v.launch_key())
}

pub fn remote_allowed(id: &str, p: &Profile) -> bool {
    if p.disabled {
        return false;
    }
    match p.mode {
        LaunchMode::Window => p.engine.is_empty() || p.engine == "claude" || p.engine == "pi",
        LaunchMode::Background => (own_login::is_own(id) || vendor_adapter::by_launch_key(id).is_some_and(|v| v.remote_background())) && p.engine == "acp",
    }
}

pub fn build_remote_config(launcher_file: &Path, bootstrap: Option<Bootstrap>, extra_allow: Vec<String>, consent: bool) -> Result<LaunchConfig, String> {
    if !consent && !launcher_file.is_file() {
        return Err(NO_CONFIG.into());
    }
    let mut cfg = load_launch_config_from(launcher_file, if consent { bootstrap } else { None })?;
    cfg.profiles.retain(|id, p| remote_allowed(id, p));
    if cfg.profiles.is_empty() {
        return Err(NO_REMOTE_PROFILE.into());
    }
    let mut all: Vec<PathBuf> = cfg.cwd_allow.clone();
    if consent {
        for s in extra_allow {
            all.push(PathBuf::from(s));
        }
    }
    // 全部正規化成同一種寫法（Windows 的長路徑前綴），去重、只留真的存在的資料夾
    let mut seen = HashSet::new();
    let mut out = vec![];
    for p in all {
        let Ok(c) = crate::launch::config::canonical_launch_cwd(&p.to_string_lossy()) else { continue };
        if !c.is_dir() || !seen.insert(c.clone()) {
            continue;
        }
        out.push(c);
        if out.len() >= MAX_CWD {
            break;
        }
    }
    if out.is_empty() {
        return Err(NO_CWD.into());
    }
    cfg.cwd_allow = out;
    Ok(cfg)
}

/// 設定組合失敗的錯誤字串 → 給使用者看的原因句；認不得的錯誤（launcher.json 壞掉等）回 None（前端會顯示泛用說法）
pub fn closed_reason_of(r: &Result<LaunchConfig, String>) -> Option<&'static str> {
    match r.as_ref().err().map(String::as_str) {
        Some(NO_CONFIG) => Some(CLOSED_NO_CONSENT),
        // 勾了開關但一個 CLI 都沒偵測到（config.rs 的 loader 出的錯）與「偵測到但沒有可遠端開的」同一類
        Some(NO_REMOTE_PROFILE) | Some(crate::launch::config::ERR_NO_SETUP) => Some(CLOSED_NO_PROFILE),
        // 白名單空：launcher.rs 自己合併後的空，或 config.rs loader 先擋下的空，都是同一類
        Some(NO_CWD) | Some(crate::launch::config::ERR_CWD_ALLOW_EMPTY) => Some(CLOSED_NO_CWD),
        _ => None,
    }
}

/// 見 [`Launcher::remote_pi_args`]；listed＝這台 pi 列不列得出這組
pub fn remote_pi_args(l: &Value, is_pi: bool, listed: &dyn Fn(&str, &str) -> bool) -> Result<Vec<String>, String> {
    let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let (p, m) = (s("pi_provider"), s("pi_model"));
    if p.is_empty() && m.is_empty() {
        return Ok(vec![]);
    }
    if !is_pi {
        return Err("只有經 pi 開的夥伴能指定提供者與模型".into());
    }
    let args = crate::launch::pi_models::model_args(&p, &m)?;
    if !listed(&p, &m) {
        return Err(format!("這台電腦的 pi 沒有「{p}/{m}」這個模型（可能沒登入那一家，或清單剛換過），請重新選一次"));
    }
    Ok(args)
}

/// 給仲介的摘要：不含指令內容。profile 排序固定（claude 在最前）
pub fn summary(cfg: &LaunchConfig) -> Value {
    let mut ids: Vec<&String> = cfg.profiles.keys().collect();
    ids.sort_by(|a, b| (a.as_str() != "claude").cmp(&(b.as_str() != "claude")).then(a.cmp(b)));
    // engine／mode 是附加資訊：舊版手機只讀 id 與 label，多出的欄位會被忽略
    let profiles: Vec<Value> = ids
        .into_iter()
        .map(|id| {
            let p = &cfg.profiles[id];
            json!({ "id": id, "label": p.label, "engine": if p.engine.is_empty() { "claude" } else { p.engine.as_str() }, "mode": if p.mode == LaunchMode::Background { "background" } else { "window" } })
        })
        .collect();
    let cwd: Vec<String> = cfg.cwd_allow.iter().map(|p| crate::launch::cwds::norm_path(&p.to_string_lossy()).unwrap_or_default()).filter(|s| !s.is_empty()).collect();
    json!({ "profiles": profiles, "cwd_allow": cwd, "max_per_hour": cfg.max_per_hour })
}

// ---- 真實環境 ------------------------------------------------------------------------------------------

pub struct SystemEnv {
    pub data_dir: PathBuf,
    pub(crate) file: Option<PathBuf>,
    cache: Mutex<Option<(std::time::Instant, bool, Result<LaunchConfig, String>)>>,
}

impl SystemEnv {
    pub fn new(data_dir: PathBuf) -> SystemEnv {
        SystemEnv { data_dir, file: None, cache: Mutex::new(None) }
    }
    pub(crate) fn config_here(&self) -> Result<LaunchConfig, String> {
        self.build(true)
    }
    fn build(&self, consent: bool) -> Result<LaunchConfig, String> {
        self.build_from(self.file.clone().unwrap_or_else(crate::launch::config::launcher_config_path), consent)
    }
    pub(crate) fn build_from(&self, file: PathBuf, consent: bool) -> Result<LaunchConfig, String> {
        self.build_at(file, consent, &crate::identity::home_dir())
    }
    pub(crate) fn build_at(&self, file: PathBuf, consent: bool, home: &Path) -> Result<LaunchConfig, String> {
        if self.windowless() && !consent {
            return Err(NO_CONFIG.into());
        }
        let extra = if consent {
            let base = crate::launch::config::load_launch_config_from(&file, None).map(|c| c.cwd_allow).unwrap_or_default();
            let mut v = crate::launch::cwds::candidates(home, &self.data_dir, &base);
            if let Ok(prefs) = crate::launch::prefs::launch_prefs_get_sync(&self.data_dir) {
                if let Some(a) = prefs.get("cwdAllow").and_then(Value::as_array) {
                    v.extend(a.iter().filter_map(|x| x.as_str().map(String::from)));
                }
            }
            v
        } else {
            vec![]
        };
        let mut cfg = build_remote_config(&file, if consent { crate::launch::profiles::bootstrap_config() } else { None }, extra, consent)?;
        let prefs = crate::launch::prefs::launch_prefs_get_sync(&self.data_dir).unwrap_or(Value::Null);
        cfg.max_per_hour = crate::launch::config::effective_max_per_hour(&prefs, Some(cfg.max_per_hour));
        crate::launch::remote_control::apply(&mut cfg, crate::launch::remote_control::pref_on(&self.data_dir));
        crate::launch::cwds::removed::drop_removed(&prefs, &mut cfg.cwd_allow);
        if cfg.cwd_allow.is_empty() {
            return Err(NO_CWD.into());
        }
        Ok(cfg)
    }
}

impl LaunchEnv for SystemEnv {
    fn config(&self, fresh: bool) -> Result<LaunchConfig, String> {
        let consent = super::remote_management_on(&self.data_dir);
        if !fresh {
            if let Some((t, c, r)) = self.cache.lock().unwrap().as_ref() {
                if *c == consent && t.elapsed() < std::time::Duration::from_secs(30) {
                    return r.clone();
                }
            }
        }
        let r = self.build(consent);
        *self.cache.lock().unwrap() = Some((std::time::Instant::now(), consent, r.clone()));
        r
    }
    fn agy_model_listed(&self, model: &str) -> Result<bool, String> {
        use crate::agent_tools::models::{snapshot, Vendor};
        // 讀快取、不等：使用者能選到這個型號，代表清單早就回報過；清單讀不到（沒裝、沒登入、還在第一次讀取）就拒絕，不放行沒核對過的
        let v = snapshot(Vendor::Gemini);
        agy_listed(v.status, v.models.iter().map(|m| m.id.as_str()), model)
    }
    fn muse_model_listed(&self, model: &str) -> Result<bool, String> {
        use crate::agent_tools::models::{snapshot, Vendor};
        remote_model::muse_listed(&snapshot(Vendor::Muse), model)
    }
    fn start(&self, config: &LaunchConfig, profile: &str, name: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
        self.open(config, profile, name, cwd, pi_args, model, None)
    }
    fn start_fresh(&self, config: &LaunchConfig, profile: &str, title: &str, cwd: &str, pi_args: &[String], model: Option<&str>, session: &str) -> Result<u32, String> {
        self.open(config, profile, title, cwd, pi_args, model, Some(session))
    }
    fn screen_viewable(&self) -> bool {
        crate::headless_view::screen_viewable(&self.data_dir)
    }
    fn live_window(&self, engine: &str, name: &str) -> bool {
        crate::launch::console::live_partner_pid(engine, name).is_some()
    }
    fn claude_same_window(&self, engine: &str, window_title: &str) -> Option<String> {
        crate::launch::resume_name::ensure_open_not_claude_same(engine, window_title).err()
    }
    fn pi_listed(&self, provider: &str, model: &str) -> bool {
        crate::launch::pi_models::models_real(false).iter().any(|m| m.provider == provider && m.model == model)
    }
    fn enqueue_background(&self, _config: &LaunchConfig, profile: &str, name: &str, cwd: &str, model: Option<&str>, work_dir: &Path) -> Result<(), String> {
        // 遠端同意過的資料夾（開著的視窗、最近用過…）要讓消化端也認得：和本機開新夥伴一樣記進啟動偏好的白名單（消化端會再驗一次）
        let known = crate::launch::config::canonical_launch_cwd(cwd).ok().is_some_and(|c| crate::launch::config::load_launch_config().is_ok_and(|l| l.cwd_allow.contains(&c)));
        if !known {
            // 加不進去（例如路徑太長）就把原因回給下令的那一台，不要等消化端回一句「不在授權資料夾」
            crate::launch::cwds::add_to_prefs_allow(&self.data_dir, cwd).inspect_err(|e| elog!("[launch] 加入工作資料夾沒有成功：{cwd}：{e}"))?;
        }
        queue_background(&pq::SystemQueueEnv { data_dir: Some(self.data_dir.clone()) }, profile, name, cwd, model, work_dir)
    }
    fn models(&self) -> Value {
        crate::agent_tools::models::report_value()
    }
    fn own_logins(&self) -> Vec<(String, &'static str)> {
        own_login::of_this_computer()
    }
    fn remote_consent(&self) -> bool {
        super::remote_management_on(&self.data_dir)
    }
    fn windowless(&self) -> bool {
        cfg!(not(feature = "gui"))
    }
    fn term_service_active(&self) -> bool {
        crate::launch::win_term::term_server_active()
    }
    fn screen_code(&self, name: &str) -> Option<&'static str> {
        crate::launch::stuck_notice::current_code_by_title(&crate::partner::id::DisplayName::new(name))
    }
    fn peek_screen(&self, title: &str) -> Option<crate::launch::stuck_notice::WhereStuck> {
        stuck::system_peek(title)
    }
    fn late_window(&self, session: &str) -> Option<bool> {
        late::system_late_window(session)
    }
    fn term_cli_found(&self, config: &LaunchConfig, tool: &str) -> bool {
        crate::launch::term::cli_detectable(config, tool)
    }
    fn close_unmatched(&self, session: &str, paired: &dyn Fn(&str) -> bool) -> Unmatched { crate::launch::awaiting::close_unmatched_here(session, paired) }
    fn start_term(&self, config: &LaunchConfig, tool: &str, name: &str, cwd: &str) -> Result<(String, bool), String> {
        #[cfg(term_host)]
        {
            let terms = crate::launch::term::global().ok_or_else(|| "終端服務還沒準備好".to_string())?;
            crate::launch::term::start_remote(&terms, tool, name, cwd, config)
        }
        #[cfg(not(term_host))]
        {
            let _ = (config, tool, name, cwd);
            Err("這個版本沒有 asn終端".into())
        }
    }
}

impl SystemEnv {
    #[allow(clippy::too_many_arguments)]
    fn open(&self, config: &LaunchConfig, profile: &str, title: &str, cwd: &str, pi_args: &[String], model: Option<&str>, session: Option<&str>) -> Result<u32, String> {
        let bg = crate::launch::win_term::relaunch_hidden(crate::launch::win_term::term_server_active()).0;
        remember::remember_opened(&self.data_dir, cwd, crate::launch::local::start_remote_window(config, profile, title, cwd, crate::launch::local::RemoteShow::real(bg), pi_args, model, session), &|m| elog!("{m}"))
    }
}

/// agy 型號清單核對（吃快照的純函式，讓清單沒有或讀不到的情況可以直接測）：
/// 狀態不是 Ok＝讀不到清單，回錯誤；清單裡沒有這個型號回 false
pub(crate) fn agy_listed<'a>(status: crate::agent_tools::models::Status, ids: impl IntoIterator<Item = &'a str>, model: &str) -> Result<bool, String> {
    if status != crate::agent_tools::models::Status::Ok {
        return Err(AGY_LIST_UNREADABLE.into());
    }
    Ok(ids.into_iter().any(|id| id == model))
}

/// 排進佇列前用消化端同一套規則先驗一次（授權資料夾、名字、執行檔），不通過就當場回中文原因；通過才附加一行
pub fn queue_background(env: &dyn pq::QueueEnv, profile: &str, name: &str, cwd: &str, model: Option<&str>, work_dir: &Path) -> Result<(), String> {
    let req = pq::Req { profile: profile.into(), name: name.into(), cwd: cwd.into(), model: model.map(String::from) };
    pq::build_cfg(env, &req, work_dir)?;
    crate::launch::local::enqueue_background(work_dir, profile, name, cwd, model)
}

// ---- 流程 ------------------------------------------------------------------------------------------------

pub struct Launcher {
    relay: Arc<Relay>,
    log: Arc<BridgeLog>,
    work_dir: PathBuf,
    env: Arc<dyn LaunchEnv>,
    names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync>,
    tx: mpsc::UnboundedSender<Launched>,
    handed: Handed,
    resumed: Mutex<crate::key_tables::RequestIdSet>,
    inflight: Mutex<HashSet<String>>,
    reopen: self_verify::Reopen,
    warned: Mutex<String>,
    inherit: Mutex<Option<fresh::InheritHook>>,
    cancel: cancel::Cancels,
    results: Arc<ResultOutbox>,
    confirm_ms: u64,
    late_ms: u64,
    poll_ms: u64,
    bg_model_grace_ms: u64,
}

impl Launcher {
    pub fn new(relay: Arc<Relay>, log: Arc<BridgeLog>, work_dir: PathBuf, env: Arc<dyn LaunchEnv>, names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync>) -> (Arc<Launcher>, mpsc::UnboundedReceiver<Launched>) {
        Launcher::new_with(relay, log, work_dir, env, names, (WINDOW_CONFIRM_MS, 180_000, 2_000))
    }

    pub fn new_with(relay: Arc<Relay>, log: Arc<BridgeLog>, work_dir: PathBuf, env: Arc<dyn LaunchEnv>, names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync>, timing: (u64, u64, u64)) -> (Arc<Launcher>, mpsc::UnboundedReceiver<Launched>) {
        Launcher::new_with_grace(relay, log, work_dir, env, names, timing, timing.1.min(BG_MODEL_GRACE_MS))
    }

    pub fn new_with_grace(relay: Arc<Relay>, log: Arc<BridgeLog>, work_dir: PathBuf, env: Arc<dyn LaunchEnv>, names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync>, timing: (u64, u64, u64), bg_model_grace_ms: u64) -> (Arc<Launcher>, mpsc::UnboundedReceiver<Launched>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let results = ResultOutbox::new(relay.clone(), log.clone(), Some(work_dir.join("unsent-launch-results.json")));
        let l = Launcher {
            results,
            handed: Handed::of(Some(&work_dir)), resumed: Mutex::default(), relay, log, work_dir, env, names, tx, inflight: Mutex::new(HashSet::new()), reopen: Default::default(), warned: Mutex::new(String::new()), inherit: Mutex::new(None), cancel: Default::default(),
            confirm_ms: timing.0, late_ms: timing.1, poll_ms: timing.2, bg_model_grace_ms,
        };
        (Arc::new(l), rx)
    }

    pub(crate) fn busy(&self) -> bool { !self.inflight.lock().unwrap_or_else(|e| e.into_inner()).is_empty() }

    pub fn closed_reason(&self) -> Option<&'static str> {
        closed_reason_of(&self.env.config(false)).map(|r| if self.env.windowless() { headless_closed_reason(r) } else { r })
    }

    /// 名單回報附的摘要；沒有可用設定回 null（仲介會清掉，別台就不顯示「開新夥伴」）
    pub fn summary(&self) -> Value {
        match self.env.config(false) {
            Ok(c) => {
                *self.warned.lock().unwrap() = String::new();
                let mut s = summary(&c);
                own_login::put(&mut s["profiles"], &self.env.own_logins());
                s["launch_model"] = json!(true);
                s["launch_model_vendors"] = json!(remote_model_vendors());
                if c.profiles.values().any(|p| p.engine == "pi") {
                    let models = crate::launch::pi_models::summary_models();
                    if !models.is_empty() {
                        s["pi_models"] = Value::Array(models);
                    }
                }
                // 各家型號清單（#2353）：環境回陣列才帶（舊版後台會丟掉這個欄位）。與 pi_models 並行一版
                let models = self.env.models();
                if models.is_array() {
                    s["models"] = models;
                }
                for v in vendor_adapter::ADAPTERS.into_iter().filter(|v| v.in_asn_terminal()) {
                    if self.term_gate(&c, v.program()).is_ok() {
                        if let Some(a) = s["profiles"].as_array_mut() {
                            a.push(json!({ "id": vendor_adapter::asn_terminal_id(v), "label": format!("{}（asn終端）", v.label()), "engine": v.program(), "mode": "term" }));
                        }
                    }
                }
                s
            }
            Err(e) => {
                let mut w = self.warned.lock().unwrap();
                if *w != e {
                    self.log.line(&format!("launcher: {e}"));
                    *w = e;
                }
                Value::Null
            }
        }
    }

    fn history_file(&self) -> PathBuf {
        self.work_dir.join("launch-history.json")
    }
    fn read_history(&self) -> Vec<u64> {
        std::fs::read_to_string(self.history_file()).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()).map(|v| v.iter().filter_map(Value::as_u64).collect()).unwrap_or_default()
    }
    fn write_history(&self, h: &[u64]) {
        let now = now_ms();
        let keep: Vec<u64> = h.iter().copied().filter(|t| super::clock_step::in_last(now, *t, HOUR_MS)).collect();
        let _ = crate::settings::atomic::write(&self.history_file(), serde_json::to_string(&keep).unwrap_or_default().as_bytes(), crate::settings::atomic::STATE);
    }
    fn record(&self, l: &Value, status: &str, detail: &str) {
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        // 日誌只記型號代號（通過統一規則的才記），不記完整請求
        let model = remote_model_field(l).ok().flatten();
        let mut line = json!({ "at": now_ms(), "id": s("id"), "by": s("requested_by"), "profile": s("profile"), "name": s("name"), "cwd": s("cwd"), "status": status, "detail": detail });
        if let Some(m) = &model {
            line["model"] = json!(m);
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.work_dir.join("launch.log")) {
            use std::io::Write;
            let _ = writeln!(f, "{line}");
        }
        self.log.line(&format!("launch {} name={} profile={}{} -> {status}{}", s("id"), s("name"), s("profile"), model.map(|m| format!(" model={m}")).unwrap_or_default(), if detail.is_empty() { String::new() } else { format!(" ({detail})") }));
    }
    async fn report(&self, l: &Value, status: &str, detail: &str) {
        self.report_used(l, status, detail, None).await
    }
    /// 回報結果；used＝實際採用的型號（Claude 是實際傳進 CLI 的 --model= 值、pi 是實際組成參數的 提供者/模型、背景夥伴是工作者啟動成功後記下的值；
    /// 沒指定型號或拿不到實際值就是 None，不猜預設型號、不拿請求值頂替）。
    /// 沒有就不帶 `model_used` 這個鍵，跟以前送出的內容完全相同；舊後台不認得這個鍵會忽略
    async fn report_used(&self, l: &Value, status: &str, detail: &str, used: Option<&str>) {
        self.report_with(l, status, detail, used, None).await
    }

    fn verify(&self, cfg: &LaunchConfig, l: &Value, names: &[String], key: Option<&str>) -> Result<String, String> {
        self.verify_with(cfg, l, names, key, &|name| crate::launch::awaiting::real_holds_name(name, true))
    }

    fn verify_with(&self, cfg: &LaunchConfig, l: &Value, names: &[String], key: Option<&str>, awaiting_holds: &dyn Fn(&str) -> bool) -> Result<String, String> {
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("");
        let (profile, name) = (key.unwrap_or(s("profile")), s("name"));
        let mut req = LaunchReq { profile, name, cwd: s("cwd").to_string() };
        let now = now_ms();
        check_launch(cfg, &mut req, &[], now)?;
        let lower = name.to_lowercase();
        if names.iter().any(|n| n.to_lowercase() == lower) || self.inflight.lock().unwrap().contains(&lower) {
            return Err(format!("已經有叫「{name}」的視窗"));
        }
        if awaiting_holds(name) {
            if self.env.windowless() {
                self.log.line(SELF_VERIFY_HEADLESS_SAME_NAME);
                self.reopen.blocked(l);
            }
            return Err(format!("已經有叫「{name}」的視窗"));
        }
        let recent = self.read_history();
        if recent.iter().filter(|t| super::clock_step::in_last(now, **t, HOUR_MS)).count() >= cfg.max_per_hour as usize {
            return Err(format!("這個小時已經開了 {} 個視窗，超過上限", cfg.max_per_hour));
        }
        Ok(req.cwd)
    }

    /// 遠端開 pi 帶的提供者與模型（D2 #422）→ pi 的參數。沒帶（舊版手機）＝空，用 pi 自己的預設。
    /// 帶了就要：是 pi 的啟動設定、格式對、而且在這台 pi 列得出來的模型裡；不合就拒絕並說明，不退回預設模型
    fn remote_pi_args(&self, l: &Value, is_pi: bool) -> Result<Vec<String>, String> {
        remote_pi_args(l, is_pi, &|p, m| self.env.pi_listed(p, m))
    }

    /// asn終端的三個條件（摘要與執行前都用這一個）：同意遠端開視窗、終端服務在用、本機偵測得到 CLI
    fn term_gate(&self, cfg: &LaunchConfig, tool: &str) -> Result<(), String> {
        if !self.env.remote_consent() {
            return Err(TERM_NO_CONSENT.into());
        }
        if self.env.windowless() && !self.env.term_service_active() {
            return Err(HEADLESS_NO_TERM.into());
        }
        if !self.env.term_service_active() {
            return Err(TERM_NO_SERVICE.into());
        }
        if !self.env.term_cli_found(cfg, tool) {
            return Err(format!("這台電腦找不到 {tool}"));
        }
        Ok(())
    }

    pub async fn pull(self: &Arc<Self>) -> bool {
        let (asked, unsent) = (crate::handed::asking(), self.results.unsent());
        let v = match self.relay.api("launch_pending", Some(json!({ "again": true }))).await {
            Ok(v) => v,
            Err(e) => {
                if !e.contains("HTTP 404") {
                    self.log.line(&format!("launch_pending failed: {e}"));
                }
                return false;
            }
        };
        self.results.resend();
        for l in v.get("launches").and_then(Value::as_array).cloned().unwrap_or_default() {
            match self.handed.got(&l, asked, &unsent) {
                Got::Had => {}
                _ if self.is_resumed(&l) => self.report_still_waiting(&l).await,
                Got::Do => self.begin(l).await,
                Got::Refuse(why) => self.report(&l, "failed", why).await,
            }
        }
        self.cancel_all(&v).await;
        crate::link_asks::none_in(&v, "launches") && crate::link_asks::no_extra(&v, "cancels")
    }

    async fn begin(self: &Arc<Self>, l: Value) {
        let id = l.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let Some(names) = (self.names)() else {
            return self.report(&l, "failed", "讀不到本機的視窗清單").await;
        };
        let env0 = self.env.clone();
        let cfg = match tokio::task::spawn_blocking(move || env0.config(true)).await.map_err(|e| format!("背景工作失敗：{e}")).and_then(|r| r) {
            Ok(c) => c,
            Err(e) => return self.report(&l, "failed", &setup_error(self.env.windowless(), &e)).await,
        };
        if let Some(tool) = remote_term_tool(l.get("profile").and_then(Value::as_str).unwrap_or("")) {
            return self.begin_term(l, tool, cfg, names).await;
        }
        let cwd = match self.verify(&cfg, &l, &names, None) {
            Ok(c) => c,
            Err(why) => return self.report(&l, "failed", &why).await,
        };
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let (profile, name) = (s("profile"), s("name"));
        let (engine, bg) = cfg.profiles.get(&profile).map(|p| (if p.engine.is_empty() { "claude".to_string() } else { p.engine.clone() }, p.mode == LaunchMode::Background)).unwrap_or(("claude".to_string(), false));
        if !bg {
            let (env1, name1, engine1) = (self.env.clone(), name.clone(), engine.clone());
            if tokio::task::spawn_blocking(move || env1.live_window(&engine1, &name1)).await.unwrap_or(false) {
                return self.report(&l, "failed", &format!("已經有叫「{name}」的視窗在跑")).await;
            }
            let (env2, engine2, name2) = (self.env.clone(), engine.clone(), name.clone());
            if let Some(why) = tokio::task::spawn_blocking(move || env2.claude_same_window(&engine2, &name2)).await.unwrap_or(None) {
                return self.report(&l, "failed", &why).await;
            }
        }
        let (is_bg, is_pi) = cfg.profiles.get(&profile).map(|p| (p.mode == LaunchMode::Background, p.engine == "pi")).unwrap_or((false, false));
        let claude_window = cfg.profiles.get(&profile).is_some_and(|p| p.mode == LaunchMode::Window && (p.engine.is_empty() || p.engine == "claude"));
        // 遠端指定的型號（#2353）：先驗再用；用不上就明確回錯，不退回預設型號。agy 清單在快取裡讀，仍放背景執行緒
        let (me1, l1, prof1, pid1) = (self.clone(), l.clone(), cfg.profiles.get(&profile).cloned(), profile.clone());
        let model_plan = match tokio::task::spawn_blocking(move || match &prof1 {
            Some(p) => remote_model_plan(&l1, &pid1, p, &|m| remote_model::bg_model_listed(me1.env.as_ref(), &pid1, m)),
            None => Err("沒有這個啟動設定".to_string()),
        })
        .await
        .map_err(|e| format!("背景工作失敗：{e}"))
        .and_then(|r| r)
        {
            Ok(p) => p,
            Err(why) => return self.report(&l, "failed", &why).await,
        };
        // 查這台 pi 的模型清單會開外部程序（有快取），放背景執行緒
        let me0 = self.clone();
        let l0 = l.clone();
        let pi_args = match tokio::task::spawn_blocking(move || me0.remote_pi_args(&l0, is_pi)).await.map_err(|e| format!("背景工作失敗：{e}")).and_then(|r| r) {
            Ok(a) => a,
            Err(why) => return self.report(&l, "failed", &why).await,
        };
        // 開好之後回報的實際型號：Claude 是實際傳進 CLI 的 --model= 值；pi 是實際組成參數的 提供者/模型（不合統一規則就不帶）；
        // 背景夥伴（agy）要等工作者啟動成功後回報，這裡先不帶（見 wait_for_background）；沒指定就不帶
        let used: Option<String> = match &model_plan {
            RemoteModel::Arg(m) => Some(m.clone()),
            RemoteModel::Record(_) => None,
            RemoteModel::None => (pi_args.len() == 4).then(|| format!("{}/{}", pi_args[1], pi_args[3])).filter(|u| crate::model_id::valid_model_id(u)),
        };
        let model_arg = if let RemoteModel::Arg(m) = &model_plan { Some(m.clone()) } else { None };
        let bg_model = if let RemoteModel::Record(m) = &model_plan { Some(m.clone()) } else { None };
        let mut h = self.read_history();
        h.push(now_ms());
        self.write_history(&h);
        let lower = name.to_lowercase();
        self.inflight.lock().unwrap().insert(lower.clone());
        let env = self.env.clone();
        let (cfg2, p2, n2, c2) = (cfg.clone(), profile.clone(), name.clone(), cwd.clone());
        if is_bg {
            let since = now_ms();
            let wd = self.work_dir.clone();
            let m2 = bg_model.clone();
            let queued = tokio::task::spawn_blocking(move || env.enqueue_background(&cfg2, &p2, &n2, &c2, m2.as_deref(), &wd)).await.map_err(|e| format!("背景工作失敗：{e}")).and_then(|r| r);
            if let Err(e) = queued {
                self.inflight.lock().unwrap().remove(&lower);
                return self.report(&l, "failed", &format!("開不起來：{e}")).await;
            }
            self.record(&l, "queued", "");
            self.note_opened(&l, None);
            let me = self.clone();
            tokio::spawn(async move {
                me.wait_for_background(l, since, bg_model).await;
                me.inflight.lock().unwrap().remove(&lower);
            });
            return;
        }
        // #2903：後台預留了編號（指令帶 partner_id）而且開的是 Claude 視窗：先產新對話編號並登記，再開窗（順序不能顛倒），命令列帶 --session-id
        let fresh = self.plan_fresh_session(&l, !is_pi && claude_window);
        self.note_opened(&l, fresh.clone());
        let late_sid = fresh.clone();
        let started = tokio::task::spawn_blocking(move || match &fresh {
            Some(sid) => env.start_fresh(&cfg2, &p2, &n2, &c2, &pi_args, model_arg.as_deref(), sid),
            None => env.start(&cfg2, &p2, &n2, &c2, &pi_args, model_arg.as_deref()),
        })
        .await
        .map_err(|e| format!("背景工作失敗：{e}"))
        .and_then(|r| r);
        let pid = match started {
            Ok(p) => p,
            Err(e) => {
                self.inflight.lock().unwrap().remove(&lower);
                return self.report(&l, "failed", &format!("開不起來：{e}")).await;
            }
        };
        self.record(&l, "spawned", &format!("pid={pid}"));
        self.reopen.spawned(&l);
        if claude_window { crate::launch::window_launch::bind(&name, &id); }
        let me = self.clone();
        tokio::spawn(async move {
            let hint = if is_pi { PI_HINT } else { TRUST_HINT.as_str() };
            let hint = if me.env.windowless() { headless_hint(hint, me.env.screen_viewable()) } else { hint };
            let late = me.wait_for_window(l, hint, used, late_sid).await;
            me.inflight.lock().unwrap().remove(&lower);
            if let Some(t) = late {
                me.watch_late(t).await;
            }
        });
    }

    /// asn終端（gemini-term／grok-term）：不信任摘要，執行前重驗三個條件，再走和視窗同一套的名字／重名／白名單／每小時上限驗證。
    /// 遠端只能給 profile、名稱、資料夾；帶了模型或第一句話就拒絕。開成功就回 ok（終端不會登記成收發室視窗，沒有東西可等）
    async fn begin_term(self: &Arc<Self>, l: Value, tool: &'static str, cfg: LaunchConfig, names: Vec<String>) {
        let present = |k: &str| l.get(k).is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|x| !x.trim().is_empty()));
        if present("pi_provider") || present("pi_model") || present("first_message") {
            return self.report(&l, "failed", TERM_EXTRA).await;
        }
        // 指定型號：asn終端沒有型號入口，一律拒絕（不管格式合不合格、也不管是不是空字串）
        if l.get("model").is_some_and(|v| !v.is_null()) {
            return self.report(&l, "failed", MODEL_TERM).await;
        }
        let (me0, cfg0) = (self.clone(), cfg.clone());
        if let Err(why) = tokio::task::spawn_blocking(move || me0.term_gate(&cfg0, tool)).await.map_err(|e| format!("背景工作失敗：{e}")).and_then(|r| r) {
            return self.report(&l, "failed", &why).await;
        }
        let cwd = match self.verify(&cfg, &l, &names, Some(term_config_key(tool))) {
            Ok(c) => c,
            Err(why) => return self.report(&l, "failed", &why).await,
        };
        let name = l.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let mut h = self.read_history();
        h.push(now_ms());
        self.write_history(&h);
        let lower = name.to_lowercase();
        self.inflight.lock().unwrap().insert(lower.clone());
        let (env, n2) = (self.env.clone(), name.clone());
        let started = tokio::task::spawn_blocking(move || env.start_term(&cfg, tool, &n2, &cwd)).await.map_err(|e| format!("背景工作失敗：{e}")).and_then(|r| r);
        self.inflight.lock().unwrap().remove(&lower);
        match started {
            Ok((id, named)) => {
                self.record(&l, "spawned", &format!("term={id}"));
                let note = if named { String::new() } else { crate::i18n::text("zh-Hant", "launch.term_unnamed_note", &[]) };
                self.report(&l, "ok", &(crate::i18n::text("zh-Hant", "launch.term_opened", &[("name", &name)]) + &note)).await;
            }
            Err(e) => self.report(&l, "failed", &format!("開不起來：{e}")).await,
        }
    }

    /// 背景夥伴：等引擎消化佇列。記進名冊＝開出來了（回 ok、通知核心刷新名單與送第一句話）；引擎記了失敗＝回中文原因
    /// model＝請求指定的型號：開好後不直接拿請求值回報，而是等工作者啟動成功照它的固定編號鍵記下的值（見 [`confirmed_bg_model`]），
    /// 寬限時間內等不到就照常回報 ok、不帶 model_used。失敗不寫型號紀錄（工作者沒啟動成功就沒寫過）
    async fn wait_for_background(&self, l: Value, since: u64, model: Option<String>) {
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let name = s("name");
        let t0 = std::time::Instant::now();
        let mut unconfirmed = false;
        while t0.elapsed().as_millis() < self.late_ms as u128 {
            tokio::time::sleep(std::time::Duration::from_millis(self.poll_ms)).await;
            match pq::find_outcome(&self.work_dir, &name, since) {
                Some(Ok(key)) => {
                    let used = match model.as_deref().zip(key.as_ref()) {
                        Some((m, k)) => self.await_bg_model(&name, k, m).await,
                        None => None,
                    };
                    self.report_used(&l, "ok", &format!("{name} 已開啟"), used.as_deref()).await;
                    let first = l.get("first_message").and_then(Value::as_str).map(str::trim).filter(|m| !m.is_empty()).map(String::from);
                    let _ = self.tx.send(Launched { id: s("id"), requested_by: s("requested_by"), name, first_message: first, partner_id: None });
                    return;
                }
                Some(Err(e)) => return self.report(&l, "failed", &format!("開不起來：{e}")).await,
                None => {}
            }
            if !unconfirmed && t0.elapsed().as_millis() >= self.confirm_ms.min(BG_CONFIRM_MS) as u128 {
                unconfirmed = true;
                self.report(&l, "unconfirmed", BG_HINT).await;
            }
        }
        self.record(&l, "gave-up", &format!("{} 分鐘內背景夥伴都沒開出來", self.late_ms / 60_000));
    }

    async fn await_bg_model(&self, name: &str, key: &WorkerKey, model: &str) -> Option<String> {
        let t0 = std::time::Instant::now();
        let grace = self.bg_model_grace_ms as u128;
        loop {
            if let Some(m) = confirmed_bg_model(&self.work_dir, key, model) {
                return Some(m);
            }
            if t0.elapsed().as_millis() >= grace {
                self.log.line(&format!("launcher: 背景夥伴 {name} 沒在時限內記下型號 {model}，回報不帶 model_used"));
                return None;
            }
            tokio::time::sleep(std::time::Duration::from_millis(self.poll_ms)).await;
        }
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod here_7443;
#[cfg(test)]
mod report_again_8493_tests;
pub(crate) mod cancel;
mod fresh;
mod open_titles; pub use open_titles::open_titles;
mod late;
mod late_keep;
mod own_login;
mod self_verify;
mod remember;
mod hints;
mod remote_model;
mod report;
mod stuck;
#[allow(unused_imports)]
pub use self::hints::{headless_closed_reason, headless_hint, setup_error, HEADLESS_NO_CONFIG, AGY_LIST_UNREADABLE, HEADLESS_CLOSED_NO_CONSENT, HEADLESS_CLOSED_NO_CWD, CLOSED_INBOX_MODE, CLOSED_RESPOND_MODE, HEADLESS_NO_TERM, BG_HINT, CLOSED_NO_CONSENT, CLOSED_NO_CWD, CLOSED_NO_PROFILE, MODEL_BG_FORMAT, MODEL_BG_UNSUPPORTED, MODEL_TERM, MODEL_WITH_PI, NO_CONFIG, NO_CWD, NO_REMOTE_PROFILE, PI_HINT, TERM_EXTRA, TERM_NO_CONSENT, TERM_NO_SERVICE, TRUST_HINT, BG_CONFIRM_MS, WINDOW_CONFIRM_MS};
#[allow(unused_imports)]
use self::remote_model::{bg_model_valid, remote_model_vendors};
#[allow(unused_imports)]
pub use self::remote_model::{RemoteModel, confirmed_bg_model, remote_model_field, remote_model_plan};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
use super::engines;
