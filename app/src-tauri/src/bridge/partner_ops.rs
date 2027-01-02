use super::core::BridgeLog;
use super::corrlog::{CorrLog, Dir, Entry};
use crate::partner::id::{DisplayName, PartnerId, RawName};
use crate::partner::record::{Partner, ProcRef};
use super::engines::acp_admin::AcpAdmin;
use super::engines::acp_config::WorkerKey;
use super::engines::pi_session::PI_PROC_STEMS;
use super::roster;
use crate::bridge::name_gate::{is_compliant, same_name};
use crate::launch::config::{canonical_launch_cwd, check_launch, LaunchConfig, LaunchReq};
use crate::launch::console;
use crate::launch::switch::{self, Os, Plan, Proc, SwitchRunReq, Timing};
use crate::names::{partner_name_max, PARTNER_NAME_MAX};
use crate::relay::Relay;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const INTERRUPT: &str = "interrupt";
const NEW_CHAT: &str = "new_chat";
const KNOWN_OPS: [&str; 10] = ["info", "rename", "model", "close", "handover", "resume", "restart", "remove", "interrupt", "new_chat"];
pub(crate) const DETAIL_MAX: usize = 500;
const NEW_NAME_HINT: &str = concat!("新名字只能用英數、連字號、中文，1～", partner_name_max!(), " 字，不能以連字號開頭");
pub(crate) const RESULT_MAX_BYTES: usize = 4096;
pub(crate) const CONSENT_OFF: &str = super::launcher::TERM_NO_CONSENT;
pub(crate) const HANDOFF_SUBDIR: &str = "交接";
pub(crate) const HANDOFF_WAIT_MS: u64 = 3 * 60 * 60 * 1000;
pub(crate) const UNSUPPORTED: &str = "這類夥伴不支援這個操作";
const PROTECTED: &str = "ASN 通知與 ASN 自己的視窗不能操作";
const NO_PARTNER_ID: &str = "找不到這個操作要對哪一位夥伴做，沒辦法執行。請回到夥伴頁，從那位夥伴身上重新操作一次。";
const NO_PARTNER_WINDOW: &str = "找不到這位夥伴的視窗，可能已經關閉了。如果它還在，稍後再操作一次。";
const MANY_PARTNER_WINDOWS: &str = "這位夥伴對到不只一個視窗，無法確定是哪一個，請先在電腦上處理";
const HANDOVER_SAME_NAME: &str = "有不只一個同名的視窗，沒辦法確定交接請求會送到這一個，請先改名再換班";
const PI_WINDOW_GONE: &str = "找不到這個 pi 視窗（可能已經關了）";
const NO_WORKER: &str = "找不到這個背景夥伴";
const CHAIN_MAX: usize = 12;
pub(crate) const TORN_READ_GRACE_MS: u64 = 2_000;

pub(crate) fn handover_prompt(shown: &DisplayName, note: &str, transcript: Option<&Path>, handoff: &Path, complete: bool) -> String {
    let mut s = match transcript {
        Some(t) => format!("你是『{shown}』的下一任，前任的上下文用完了。先讀前任最後一段對話紀錄 {}（從最後往前看）和交接檔 {}，接著把手上的工作做下去。", t.display(), handoff.display()),
        None => format!("你是『{shown}』的下一任，前任的上下文用完了（找不到前任的對話紀錄檔）。先讀交接檔 {}，接著把手上的工作做下去。", handoff.display()),
    };
    if !complete {
        s.push_str("\n注意：前任沒有寫完交接，上面的交接檔可能不存在或不完整，請以對話紀錄為主。");
    }
    s.push_str("\n交接檔裡若列有只存在前任視窗裡的排程（CronCreate 這類），第一件事先把它們排回去，再做別的。");
    s.push_str(&left_word(note));
    s
}

pub(crate) fn told_prompt(shown: &DisplayName, note: &str, handoff: &str) -> String {
    let note = left_word(note);
    crate::i18n::text("zh-Hant", "handoff.next_words", &[("name", &shown.to_string()), ("note", &note), ("handoff", &super::mail::escape_body(handoff))])
}

fn left_word(note: &str) -> String {
    match note.trim() {
        "" => String::new(),
        note => format!("\n前任交代：{}", note.chars().take(1000).collect::<String>()),
    }
}

pub(crate) fn is_protected(name: &str, pid: u32, mailbox: &str, asn_window: &str, worker_pid: u32) -> bool {
    name == mailbox || name == asn_window || (pid != 0 && pid == worker_pid)
}

fn safe_key(s: &str) -> String {
    let k: String = s.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(60).collect();
    if k.trim_matches('_').is_empty() { "partner".to_string() } else { k }
}

/// 交接檔位置：`<handoff>/交接/<夥伴ID或視窗名>/<yyyyMMdd-HHmmss>.md`。算出來的路徑一定在那個資料夾內，否則回 None
pub(crate) fn handoff_path(base: &Path, key: &str, now_ms: u64) -> Option<PathBuf> {
    let root = base.join(HANDOFF_SUBDIR);
    let p = root.join(safe_key(key)).join(format!("{}.md", super::corrlog::stamp_compact(now_ms)));
    let inside = p.starts_with(&root) && p.components().all(|c| !matches!(c, std::path::Component::ParentDir));
    inside.then_some(p)
}

pub(crate) trait OpsEnv: Send + Sync {
    fn os(&self) -> &dyn Os;
    fn allow_remote(&self) -> bool;
    fn launch(&self, plan: &Plan) -> Result<(), String>;
    fn launched_native(&self) -> Option<&'static str> {
        None
    }
    /// 剛才在這個執行緒開窗回了 Err，但那是「開窗格逾時、窗格已記成暫時接不回、背景會自動接回」（#2358）：不是失敗，呼叫端要照常等新視窗出現。
    /// 其餘的失敗（還沒啟動、已啟動之後才壞、一開就結束、分不出哪個窗格）一律 false。讀了就清掉
    fn launch_parked(&self) -> bool {
        false
    }
    /// 終端對照表（暫時接不回的和已接上的）已經沒有帶這段對話編號的列（#3065：逾時的窗格確定沒開成的依據之一）。
    /// 預設 false：沒有終端服務就無從確認，當作列還在
    fn parked_spawn_dropped(&self, _session: &str) -> bool {
        false
    }
    fn relaunch_blocked(&self) -> Option<String> {
        None
    }
    fn headless_viewable(&self) -> Option<bool> {
        None
    }
    /// 工作資料夾不在允許清單時，接在原因後面的「怎麼辦」
    fn allow_folder_hint(&self) -> &'static str {
        "要先在電腦的設定加入，或到電腦前自己開"
    }
    fn now_ms(&self) -> u64;
    fn timing(&self) -> Timing;
    /// 等外掛回報的最長時間（外掛會排隊到視窗閒置才執行，預設 10 分鐘）
    fn mod_wait_ms(&self) -> u64;
    /// 狀態檔已過期的視窗：控制檔寫出後，外掛若完全沒有動靜（沒回報、狀態檔也沒更新），最多等這麼久就當外掛不在
    fn mod_probe_ms(&self) -> u64;
    /// 開視窗前登記「正在開」（見 launch/opening.rs）：別條路（開機接回、終端服務中斷接回、本人喚醒）剛登記過同一位就回 false。
    /// 「這是誰」用夥伴代號（`Opener::Partner`），同名的別位各登記各的、不會互相擋。
    /// 預設用全程序共用的登記，測試換成自己的
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool {
        crate::launch::opening::claim(session, who)
    }
    /// 開失敗或一直沒上線：解除登記，本人之後手動喚醒才不會被擋
    fn release_opening(&self, session: &str, who: &PartnerId) {
        crate::launch::opening::release(session, who)
    }
    fn claude_remote_control(&self) -> crate::launch::remote_control::Reopen {
        crate::launch::remote_control::Reopen::Strip
    }
    fn launch_config(&self) -> Result<LaunchConfig, String>;
    fn launch_config_here(&self) -> Result<LaunchConfig, String> {
        self.launch_config()
    }
    fn known_names(&self) -> Option<crate::bridge::known::Known> {
        None
    }
    /// 把一段話當成信送進某個視窗（換班接手時請前任寫交接）。`to` 是寄信位址（收件人那一串字，現在是視窗現名）；失敗回原因
    fn tell(&self, to: &str, text: &str) -> Result<(), String>;
    /// 中途回報階段（只更新後台那筆的 detail，狀態仍是處理中）。失敗回原因：呼叫端只寫 log、操作照做（舊後台沒有這個動作）
    fn progress(&self, op_id: &str, detail: &str) -> Result<(), String>;
    /// 記「進行中的遠端換班」的檔（#2284）；None＝不記（本機發起的交接後台沒有那筆）
    fn handover_record(&self) -> Option<PathBuf> {
        None
    }
    /// 放換班接到一半紀錄（`bridge::handover_next`，#3070）的資料夾，開機接回讀同一個；本機發起的交接也要記
    fn handover_next_dir(&self) -> Option<PathBuf> {
        None
    }
    /// 等前任寫完交接檔的最長時間與輪詢間隔
    fn handoff_wait_ms(&self) -> u64;
    fn handoff_poll_ms(&self) -> u64;
    /// 單調時鐘（毫秒，只能拿來算經過多久）：等交接的逾時與通知間隔都用它，測試換成假時鐘、不真的睡
    fn mono_ms(&self) -> u64 {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
    }
    /// 等前任太久：通知擁有者（後台 waiting_notice，kind=handoff_wait）。`agents`＝還在跑的子代理件數（不知道就 None）、`minutes`＝已等分鐘。
    /// 回 Ok(說明) 或 Err(原因)，都只寫 log；舊後台不認得（400／404）算 Ok
    fn handoff_wait_notice(&self, _shown: &DisplayName, _agents: Option<usize>, _minutes: u64) -> Result<String, String> {
        Ok(String::new())
    }
    /// pi 視窗的登記檔與控制檔所在的使用者家目錄（測試換成暫存資料夾）
    fn pi_home(&self) -> PathBuf {
        crate::identity::home_dir()
    }
    /// 等 pi 擴充回報「切換模型」結果的最長時間（pi 忙碌時擴充不處理，不要硬等太久）與等待一次
    fn pi_wait_ms(&self) -> u64 {
        15_000
    }
    fn pi_sleep(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn pi_agent_dir(&self) -> PathBuf {
        super::engines::pi_session::agent_dir()
    }
    fn launch_pi_session(&self, config: &LaunchConfig, name: &str, cwd: &str, session_file: &str) -> Result<u32, String> {
        crate::launch::local::start_pi_session(config, name, cwd, session_file, false)
    }
    fn mcode_talks(&self, folder: &str) -> Result<Vec<super::engines::minimax_adopt::Talk>, String> {
        super::engines::minimax_adopt::read_talks(&crate::agent_tools::mcode_talks(folder)?)
    }
    fn mcode_home(&self) -> PathBuf {
        crate::identity::home_dir()
    }
    fn grok_term_ready(&self, _config: &LaunchConfig) -> Result<(), String> {
        Err(crate::i18n::text("zh-Hant", "partner.adopt_no_term", &[]))
    }
    fn resume_grok(&self, _config: &LaunchConfig, _cwd: &str, _session_id: &str, _mode: Option<&'static str>, _titles: &[String]) -> Result<String, String> {
        Err(crate::i18n::text("zh-Hant", "partner.adopt_no_term", &[]))
    }
    fn launch_pi_fresh(&self, config: &LaunchConfig, name: &crate::partner::id::DisplayName, cwd: &str, session_id: &str, first_words: &str) -> Result<u32, String> {
        crate::launch::local::start_pi_fresh(config, name, cwd, session_id, first_words)
    }
    fn pi_can_join(&self) -> Result<(), String> {
        match crate::launch::pi::resolve_ext_state() {
            crate::launch::pi::ExtState::Missing => Err(crate::launch::pi::NO_EXTENSION_MSG.into()),
            _ => Ok(()),
        }
    }
    fn session_partners(&self, _session: &str) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        Vec::new()
    }
    fn partner_panes(&self) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        Vec::new()
    }
    fn other_panes(&self) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        Vec::new()
    }
    fn stop_other_pane(&self, id: &str) -> Result<(), String> {
        Err(format!("no terminal service for {id}"))
    }
    fn stop_pane(&self, id: &str) -> Result<(), String> {
        Err(format!("no terminal service for {id}"))
    }
    fn screen_code(&self, _partner: &PartnerId) -> Option<&'static str> {
        None
    }
    fn codex_manage(&self) -> bool {
        crate::launch::codex_open::desk::manage_on()
    }
    fn codex_desk(&self) -> &dyn crate::launch::codex_open::desk::Desk {
        &crate::launch::codex_open::desk::RealDesk
    }
    fn minimax_quota(&self, _now_ms: i64) -> Vec<Value> {
        Vec::new()
    }
    fn deepseek_usable(&self, _now_ms: i64) -> Option<bool> {
        None
    }
    fn relabel_terminal(&self, _old: &str, _new: &str) {}
    fn relabel_pi_terminal(&self, _old: &str, _new: &str) {}
}

pub(crate) struct SystemOpsEnv {
    pub data_dir: PathBuf,
    pub relay: Arc<Relay>,
    pub local_mail: Arc<super::local_mail::LocalMail>,
}

impl OpsEnv for SystemOpsEnv {
    fn minimax_quota(&self, now_ms: i64) -> Vec<Value> {
        crate::quota_readers::rows_of("minimax", now_ms)
    }
    fn deepseek_usable(&self, now_ms: i64) -> Option<bool> {
        #[cfg(all(desktop, feature = "gui"))]
        return crate::deepseek_balance::cmds::usable(now_ms);
        #[cfg(not(all(desktop, feature = "gui")))]
        {
            let _ = now_ms;
            None
        }
    }
    fn os(&self) -> &dyn Os {
        &switch::RealOs
    }
    fn claude_remote_control(&self) -> crate::launch::remote_control::Reopen {
        crate::launch::remote_control::reopen_mode(&self.data_dir)
    }
    fn allow_remote(&self) -> bool {
        super::remote_management_on(&self.data_dir)
    }
    fn launch(&self, plan: &Plan) -> Result<(), String> {
        switch::real_launch(plan)
    }
    fn relaunch_blocked(&self) -> Option<String> {
        crate::launch::local::relaunch_blocked()
    }
    #[cfg(headless_term)]
    fn headless_viewable(&self) -> Option<bool> {
        Some(crate::headless_view::screen_viewable(&self.data_dir))
    }
    #[cfg(headless_term)]
    fn allow_folder_hint(&self) -> &'static str {
        "到那台進這個資料夾執行一次 claude 並按信任，再試一次"
    }
    fn launched_native(&self) -> Option<&'static str> {
        crate::launch::win_term::take_native_why()
    }
    fn launch_parked(&self) -> bool {
        crate::launch::win_term::take_parked()
    }
    fn parked_spawn_dropped(&self, session: &str) -> bool {
        #[cfg(desktop)]
        {
            crate::launch::term::session_row_gone(session)
        }
        #[cfg(not(desktop))]
        {
            let _ = session;
            false
        }
    }
    fn now_ms(&self) -> u64 {
        crate::heartbeat::now_ms()
    }
    fn timing(&self) -> Timing {
        Timing::real()
    }
    fn mod_wait_ms(&self) -> u64 {
        // 視窗忙碌時外掛會排隊等閒置：預設最多等 10 分鐘；環境變數 ASN_MOD_WAIT_MS（毫秒，1 秒到 1 小時）可調
        // 預設值與範圍（600000、1000～3600000）寫在登記表（flags/table.rs），這裡只讀
        crate::flags::ms("ASN_MOD_WAIT_MS")
    }
    fn mod_probe_ms(&self) -> u64 {
        15_000
    }
    fn known_names(&self) -> Option<crate::bridge::known::Known> {
        crate::bridge::known::Known::load_at(crate::launch::term::known_file().map(|f| f.as_path()))
    }
    fn launch_config(&self) -> Result<LaunchConfig, String> {
        use super::launcher::LaunchEnv;
        super::launcher::SystemEnv::new(self.data_dir.clone()).config(true)
    }
    fn launch_config_here(&self) -> Result<LaunchConfig, String> {
        super::launcher::SystemEnv::new(self.data_dir.clone()).config_here()
    }
    #[cfg(term_host)]
    fn grok_term_ready(&self, config: &LaunchConfig) -> Result<(), String> {
        crate::launch::term::grok_ready(config)
    }
    #[cfg(term_host)]
    fn resume_grok(&self, config: &LaunchConfig, cwd: &str, session_id: &str, mode: Option<&'static str>, titles: &[String]) -> Result<String, String> {
        crate::launch::term::resume_grok(cwd, session_id, mode, titles, config)
    }
    fn session_partners(&self, session: &str) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        #[cfg(desktop)]
        {
            crate::launch::term::partner_by_session(session).into_iter().collect()
        }
        #[cfg(not(desktop))]
        {
            let _ = session;
            Vec::new()
        }
    }
    #[cfg(desktop)]
    fn partner_panes(&self) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        crate::launch::term::partner_rows().into_iter().filter(|p| p.mux).collect()
    }
    #[cfg(desktop)]
    fn other_panes(&self) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        crate::launch::term::other_ai_rows()
    }
    #[cfg(desktop)]
    fn stop_other_pane(&self, id: &str) -> Result<(), String> {
        crate::launch::term::stop_other_ai(id)
    }
    #[cfg(desktop)]
    fn stop_pane(&self, id: &str) -> Result<(), String> {
        crate::launch::term::stop_mux_partner(id)
    }
    fn screen_code(&self, partner: &PartnerId) -> Option<&'static str> {
        crate::launch::stuck_notice::current_code(partner)
    }
    fn relabel_pi_terminal(&self, old: &str, new: &str) {
        #[cfg(desktop)]
        {
            crate::launch::term::relabel_pi(old, new);
        }
        #[cfg(not(desktop))]
        {
            let _ = (old, new);
        }
    }
    fn relabel_terminal(&self, old: &str, new: &str) {
        #[cfg(desktop)]
        {
            crate::launch::term::relabel_partner(old, new);
        }
        #[cfg(not(desktop))]
        {
            let _ = (old, new);
        }
    }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> {
        self.local_mail.put(&self.relay.node, &self.relay.window_name(), to, text, self.now_ms());
        Ok(())
    }
    fn progress(&self, op_id: &str, detail: &str) -> Result<(), String> {
        crate::rt::block_on(self.relay.api("partner_op_progress", Some(json!({ "id": op_id, "detail": detail })))).map(|_| ())
    }
    fn handover_record(&self) -> Option<PathBuf> {
        Some(self.data_dir.join(restart_left::RECORD_FILE))
    }
    fn handover_next_dir(&self) -> Option<PathBuf> {
        Some(self.data_dir.clone())
    }
    fn handoff_wait_ms(&self) -> u64 {
        // #1908：前任手上的子代理可能要跑很久，不設短逾時；3 小時是「真的卡死」的出口，到了也不會自動關舊視窗（只回報失敗）
        HANDOFF_WAIT_MS
    }
    fn handoff_poll_ms(&self) -> u64 {
        2_000
    }
    fn handoff_wait_notice(&self, shown: &DisplayName, agents: Option<usize>, minutes: u64) -> Result<String, String> {
        // detail＝已等分鐘、tool＝子代理件數，都只送純數字（後台也只收純數字）；window 只是給擁有者看的顯示名
        let body = json!({ "window": shown.to_string(), "kind": "handoff_wait", "detail": minutes.to_string(), "tool": agents.map(|n| n.to_string()) });
        match crate::rt::block_on(self.relay.waiting_notice(body)) {
            Ok((200, v)) => Ok(format!("notify={}", v.get("notify").and_then(Value::as_str).unwrap_or(""))),
            Ok((status @ (400 | 404), _)) => Ok(format!("後台回 {status}，舊後台不認得這個種類，只留本機紀錄")),
            Ok((status, _)) => Err(format!("後台回 {status}")),
            Err(e) => Err(e),
        }
    }
}

#[derive(Clone)]
pub(crate) struct OpsDirs {
    /// 各 Claude 設定資料夾的 sessions（`claude_dirs`）
    pub sessions: crate::claude_dirs::Dirs,
    /// ~/.asn/status（外掛寫）
    pub status: PathBuf,
    /// ~/.asn/control（橋寫、外掛讀）
    pub control: PathBuf,
    /// 各 Claude 設定資料夾的 projects（Claude 的對話紀錄；喚醒只讀、只比對檔名）
    pub projects: crate::claude_dirs::Dirs,
}

/// 後台給的一筆待辦
#[derive(Clone, Debug)]
pub(crate) struct Op {
    pub id: String,
    pub name: String,
    pub op: String,
    pub new_name: String,
    pub model: String,
    pub effort: String,
    pub session_id: String,
    pub note: String,
    pub with_handoff: bool,
    pub by: String,
    pub by_label: String,
    pub created_at: String,
    /// 後台帶的夥伴代號（沒有就是空的）
    pub partner_id: String,
    /// 請前任交接的信要說的現況（誰通知、用量、已壓縮幾次）；後台送來的換班沒有這些，用預設（使用者、都未知），本機的交接由 `run_handover` 填
    pub ask: AskFacts,
    /// 本機發起的交接（壓縮自動交接、工作管理員按「交接」）才有：等前任寫交接的時候，巡檢發現這個視窗的壓縮次數比叫它的時候多，
    /// 就把它立起來，等待迴圈看到而且交接檔還沒出現就作罷（見 `compact_round`、`wait_for_handoff`）。
    /// 後台送來的換班不知道叫的時候壓縮過幾次，一律是 None，照舊一直等到上限
    pub abandon: Option<Arc<AtomicBool>>,
}

impl Op {
    fn parse(v: &Value) -> Op {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
        Op { id: s("id"), name: s("name"), op: s("op"), new_name: s("new_name"), model: s("model"), effort: s("effort"), session_id: s("session_id"), note: s("note"), with_handoff: v.get("with_handoff") == Some(&json!(true)), by: s("requested_by"), by_label: s("requested_by_label"), created_at: s("created_at"), partner_id: s("partner_id"), ask: AskFacts::default(), abandon: None }
    }
    fn who(&self) -> String {
        let l = clean(&self.by_label, 40);
        if l.is_empty() { "手機".to_string() } else { l }
    }
    fn what(&self) -> String {
        match self.op.as_str() {
            "info" => "查看詳情".into(),
            "rename" => format!("改名為「{}」", clean(&self.new_name, PARTNER_NAME_MAX)),
            "model" => match (clean(&self.model, 60), clean(&self.effort, 10)) {
                (m, e) if e.is_empty() => format!("切換模型為 {m}"),
                (m, e) if m.is_empty() => crate::i18n::text("zh-Hant", "partner.what_effort", &[("effort", &e)]),
                (m, e) => crate::i18n::text("zh-Hant", "partner.what_model_effort", &[("model", &m), ("effort", &e)]),
            },
            "close" => "關閉視窗".into(),
            "handover" => "換班接手".into(),
            "resume" => "喚醒視窗".into(),
            "restart" => "重開".into(),
            INTERRUPT => crate::i18n::text("zh-Hant", "partner.interrupt", &[]),
            NEW_CHAT => crate::i18n::text("zh-Hant", "partner.new_chat", &[]),
            o => format!("不認得的動作 {}", clean(o, 20)),
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct OpResult {
    pub status: &'static str,
    pub detail: String,
    pub result: Option<Value>,
}

fn ok(detail: impl Into<String>, result: Option<Value>) -> OpResult {
    OpResult { status: "ok", detail: detail.into(), result }
}
pub(crate) const NATIVE_TERM_NOTE: &str = "（這次用系統終端開的）";
pub(crate) const WAKE_UNCONFIRMED: &str = "視窗已送出，但一直沒看到同名的視窗出現（可能卡在「是否信任此資料夾」，請到電腦前看一下）";
const NO_RECORD: &str = "找不到原本的對話紀錄，只能開新的夥伴";
const NO_SESSION_ID: &str = "這位夥伴沒有可接回的對話，只能開新的夥伴";
const SESSION_OWNED: &str = "這位夥伴的對話在這台電腦上屬於另一位夥伴，不能接回，請改開一位新夥伴";

fn failed(detail: impl Into<String>) -> OpResult {
    OpResult { status: "failed", detail: detail.into(), result: None }
}
fn unconfirmed(detail: impl Into<String>) -> OpResult {
    OpResult { status: "unconfirmed", detail: detail.into(), result: None }
}
/// 這一輪作罷（不算失敗、也不算成功）。只有本機發起的交接會有（見 `Op::abandon`），不會回報給後台：後台只收 ok／failed／unconfirmed 三種
fn abandoned(detail: impl Into<String>) -> OpResult {
    OpResult { status: "abandoned", detail: detail.into(), result: None }
}

/// 外掛回報的文字：保留換行（其他控制字元變空白）、去頭尾空白、截短
fn keep_text(s: &str, max: usize) -> String {
    s.replace("\r\n", "\n").chars().map(|c| if c == '\n' { c } else if c == '\r' { '\n' } else if c.is_control() { ' ' } else { c }).collect::<String>().replace("\n\n\n", "\n\n").trim().chars().take(max).collect()
}

fn pi_model_spec(wire: &str) -> String {
    let w = wire.trim();
    if let Some((p, rest)) = w.split_once('[') {
        if let Some(m) = rest.strip_suffix(']') {
            if !p.is_empty() && !p.contains('/') && !m.is_empty() && !m.contains(['[', ']']) {
                return format!("{p}/{m}");
            }
        }
    }
    w.to_string()
}

fn wait_text(ms: u64) -> String {
    let (min, sec) = (ms / 60_000, ms % 60_000 / 1000);
    match (min, sec) {
        (0, _) => format!("{sec} 秒"),
        (_, 0) => format!("{min} 分鐘"),
        _ => format!("{min} 分 {sec} 秒"),
    }
}

enum Awaited {
    Got(bool, String),
    Lost,
    Timeout,
    Dialog,
}

#[derive(Clone, Copy)]
pub(crate) struct MailFrom<'a> {
    pub(crate) from: &'a str,
    pub(crate) reply: bool,
    pub(crate) track: bool,
}

#[cfg(test)]
impl<'a> From<(&'a str, bool)> for MailFrom<'a> {
    fn from((from, reply): (&'a str, bool)) -> MailFrom<'a> {
        MailFrom { from, reply, track: false }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SubmitOutcome {
    Resolved,
    Refused(String),
    Unsure(String),
    Pending(String),
    Skipped(String),
}

pub(crate) const SUBMIT_NO_RESEND: &str = "不重送";
pub(crate) const SUBMIT_REMOVED: &str = "removed from the queue";
pub(crate) const SUBMIT_WAIT_IDLE_MS: u64 = 10_000;
pub(crate) const SUBMIT_WAIT_BUSY_MS: u64 = 3_000;

/// 外掛狀態檔對「控制用途」的判斷（不同於名單顯示的 30 分鐘新鮮度）
/// 讀一次狀態檔的結果
enum StatusRead {
    Live(ModLive),
    /// 檔案在，但讀不到或內容不是完整的 JSON：外掛可能正在寫
    Torn,
    /// 沒有外掛：沒檔案、內容不對、外掛已結束，或過期且程序不在
    Gone,
}

struct ModLive {
    status: Value,
    /// 狀態檔 `at` 在 30 分鐘內
    fresh: bool,
}

impl ModLive {
    /// 過期、且最後狀態是閒置：外掛只在狀態改變時才寫檔，閒置的視窗狀態檔本來就會老，
    /// 這種情況外掛多半還活著，但也可能是外掛已經沒了，所以要用短逾時探測；回探測起點的 `at`。
    /// 過期而最後狀態不是閒置（長時間忙碌）：外掛可能正在排隊，不能當它不在，照常等滿。
    fn probe_baseline(&self) -> Option<u64> {
        if self.fresh || self.status.get("state").and_then(Value::as_str) != Some("idle") {
            return None;
        }
        self.status.get("at").and_then(Value::as_u64)
    }
}

enum ModRes {
    Done(OpResult),
    Fallback,
}

/// 外掛回報文字的長度上限（/指令的輸出最多 1500 字）
pub(crate) const COMMAND_DETAIL_MAX: usize = 1500;

/// 去掉控制字元、截短（給 log、往來記錄、回報用）
fn clean(s: &str, max: usize) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().trim().chars().take(max).collect()
}

/// 這個程序是不是掛在 wezterm-mux-server（共用終端服務）底下：往上 8 層內有沒有
fn in_mux_server(table: &[crate::launch::switch::Proc], pid: u32) -> bool {
    crate::launch::switch::ancestors(table, pid).into_iter().take(8).any(|a| table.iter().any(|p| p.pid == a && switch::is_mux_server(&p.name)))
}

/// 詳情的「開啟方式」與要不要放「終端」那一列，回 `(ASN 開的, 放終端列)`。
/// `term_live`：`Some(true)`＝已登記或暫時接不回（算 ASN 開的、放終端列）；`Some(false)`＝在共用終端服務模式下確定不在；
/// `None`＝沒有終端狀態可看（沒開共用終端模式、關掉伺服器終端、沒有畫面的建置）。
/// 確定不在時照程序祖先鏈判斷開啟方式（「ASN 開的」和「重開一次就能在 ASN 裡看」可以並存）；
/// 而且只有這位夥伴的視窗確實在終端服務裡（`in_mux`）才放終端列，自帶終端、舊式主控台的視窗不在終端服務裡，不放（叫人重開也沒用）
fn info_open_view(term_live: Option<bool>, in_mux: impl FnOnce() -> bool, by_ancestors: impl FnOnce() -> bool) -> (bool, bool) {
    match term_live {
        Some(true) => (true, true),
        Some(false) => (by_ancestors(), in_mux()),
        None => (by_ancestors(), false),
    }
}

/// 這台電腦上一扇活著的互動式 Claude 視窗（sessions 檔裡讀到的）
struct LiveWin {
    pid: u32,
    session_id: String,
    /// sessions 檔裡的現名：給保護名單與 `switch::resolve`
    raw: String,
    started_ms: u64,
}

/// 一封信裡的 /指令
#[derive(Clone, Debug)]
pub(crate) struct CommandJob {
    pub mail_id: String,
    /// 指令給哪一位：執行前照它再確認一次視窗
    pub partner: PartnerId,
    pub window: String,
    pub command: String,
    pub args: String,
    pub from_node: String,
    pub from_agent: String,
    pub sender: String,
    pub reply_from: String,
    pub seat: Option<crate::letter_post::LetterSeat>,
}

pub(crate) struct PartnerOps {
    relay: Arc<Relay>,
    results: Arc<super::result_outbox::ResultOutbox>,
    handed: crate::handed::Handed,
    log: Arc<BridgeLog>,
    pi_queue: Mutex<pi_queue::Watch>,
    corr: CorrLog,
    handoff_dir: PathBuf,
    env: Arc<dyn OpsEnv>,
    dirs: OpsDirs,
    /// (視窗名, pid) 是收發室視窗或 ASN 自己的視窗就回 true
    protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync>,
    off: AtomicBool,
    warned: AtomicBool,
    seen: Mutex<crate::key_tables::RequestIdSet>,
    inflight: Mutex<crate::key_tables::PartnerIdSet>,
    handing: Arc<Mutex<crate::key_tables::PartnerIdSet>>,
    cmds: Mutex<crate::key_tables::MailIdTable<bool>>,
    directory: Mutex<Option<crate::partner::directory::PartnerDirectory>>,
    acp: Mutex<Option<Arc<dyn AcpAdmin>>>,
    grok_home: Mutex<Option<PathBuf>>,
    pub(crate) local_mail: Mutex<Arc<super::local_mail::LocalMail>>,
    closed: Mutex<Vec<String>>,
    inherits: Arc<Mutex<Vec<(crate::partner::id::SessionId, PartnerId)>>>,
    launch_armed: Mutex<Vec<crate::partner::id::SessionId>>,
    compact: Mutex<compact::CompactState>,
    record_left: Mutex<restart_left::Record>,
}

/// 記著還沒被收發室取走的關閉名字最多幾個（收發室不在時不會無限長大）
const CLOSED_MAX: usize = 200;

/// 同一位夥伴同時只處理一個操作：這一次輪到了沒有（#2498 3c-2、#2479）
#[derive(Debug, PartialEq, Eq)]
enum Turn {
    /// 輪到了，做完要放掉
    First,
    /// 前面還有一件，但換班正在等前任寫交接、這次是本人按的「關閉」：放行（#1908）；不佔位，也不用放掉
    CloseDuringHandoff,
    /// 前面還有一件，請稍後再試
    Busy,
}

/// 操作開始時算好的身分：互斥鍵，以及那位夥伴的視窗當時的現名（做完視窗可能已經關了，記關閉名字要用）
struct WindowIdent {
    /// 互斥鍵（`lock_key`）。`handing` 的鍵就是它
    key: String,
    /// 那位夥伴唯一一扇活視窗的現名；沒有、或不只一扇是 None
    raw: Option<String>,
}

/// 夥伴目錄裡各種夥伴的引擎代號（照名單的 engine 欄）：Claude 視窗、pi 視窗、內建通道工作者
const CLAUDE_ENGINE: &str = "claude";
const PI_ENGINE: &str = "pi";
const ACP_ENGINE: &str = "acp";

/// 沒帶夥伴代號、或代號格式不對的指令認不出是哪一位：它們彼此共用這一把互斥鍵
const NO_PARTNER_KEY: &str = "no-partner";

/// 指令欄位的夥伴代號換成互斥鍵（#2479）：鍵就是代號本身。`inflight`、`handing` 的鍵只從代號來，指令帶的名字不參與
fn lock_key(partner_id: &str) -> String {
    partner_id.parse::<PartnerId>().map_or_else(|_| NO_PARTNER_KEY.to_string(), |id| id.to_string())
}

impl PartnerOps {

    // ---- 輪詢 ------------------------------------------------------------------------------------

    // ---- 執行（會等待，放在背景執行緒）------------------------------------------------------------

    // ---- 外掛狀態檔與控制檔 -----------------------------------------------------------------------

    // ---- 信件來的 /指令 ---------------------------------------------------------------------------

    // ---- info ------------------------------------------------------------------------------------

    // ---- close -----------------------------------------------------------------------------------

    // ---- 重開（改名退路、轉交）-------------------------------------------------------------------

    // ---- resume（喚醒）---------------------------------------------------------------------------

}

mod addressed;
mod acp_handover;
mod compact;
#[path = "../vendors/codex/codex_compact.rs"]
mod compact_codex;
#[path = "../vendors/pi/compact_pi.rs"]
mod compact_pi;
mod dup;
mod handoff_ask;
mod handoff_wait;
mod handover;
mod inherit;
mod launch_inherit;
pub(crate) mod logout;
#[path = "../vendors/pi/pi_queue.rs"]
mod pi_queue;
mod restart_left;
mod slash_wait;
#[path = "../vendors/codex/codex_slash.rs"]
mod codex_slash;
mod worker_slash;
pub(crate) mod chat_note;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod mux_name_3860_tests;
#[cfg(test)]
mod progress_report_tests;

mod typed_name;
use self::typed_name::NameScope;
pub(crate) use self::handoff_ask::{ask_handoff_text, AskFacts, Notifier};
mod window_find;
mod takeover;
mod takeover_perm;
#[cfg(feature = "gui")]
pub(crate) use self::takeover::{takeover, takeover_look, TakeoverLookReq, TakeoverReq};
mod engine_ops;
mod adopt_close;
mod minimax_adopt_ops;
#[path = "../vendors/codex/codex_handover.rs"]
mod codex_handover;
mod codex_window;
#[path = "../vendors/codex/codex_manage.rs"]
mod codex_manage;
#[path = "../vendors/codex/codex_takeover.rs"] mod codex_takeover;
#[path = "../vendors/pi/pi_handover.rs"]
mod pi_handover;
#[path = "../vendors/claude/claude_handover.rs"]
mod claude_handover;
mod dispatch;
mod mod_ops;
#[path = "../vendors/pi/pi_ops.rs"]
mod pi_ops;
#[path = "../vendors/pi/pi_engine_ops.rs"]
mod pi_engine_ops;
#[path = "../vendors/pi/pi_slash.rs"]
mod pi_slash;
pub(crate) use self::mod_ops::ask_id;
mod basic_ops;
mod reopen_retry;
mod resume_ops;
mod transcripts;
#[allow(unused_imports)]
use self::transcripts::{first_cwd, is_alias, model_series, pick_handover_model, strip_suffix};
#[allow(unused_imports)]
pub(crate) use self::transcripts::{find_transcript, find_transcript_cwd, last_assistant_model, resume_argv};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
use super::engines;
use super::procscan;
