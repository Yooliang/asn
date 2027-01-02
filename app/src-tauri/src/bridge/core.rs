//! 收發室橋的核心狀態機（含信件、群組轉送、遠端開視窗的接口）。
//! 所有時間都由呼叫端傳入（毫秒），測試可以不用真的等待逾時。核心一次只被一個任務使用（見 mod.rs 的 run 迴圈）。
//! 對後端只透過 [`Relay`]（HTTP），對 worker 只透過 [`WorkerSink`]，所以測試可用本機假後端與假 worker。
use crate::partner::id::{DisplayName, PartnerId};
use super::attach;
use super::corrlog::{self, CorrLog, Dir, Entry};
use super::channel_turns;
use super::command_list;
use super::engines::{EngineEvent, EngineSet, Hold};
use super::forward_selftest;
use super::launcher::{Launched, Launcher};
use super::partner_ops::{CommandJob, PartnerOps, SubmitOutcome};
use super::notice_route;
use super::slash;
use super::name_gate::same_name;
use super::mail_id::MailId;
use super::mail::{self, unaddressed_receipt, unaddressed_window_note, mail_head, parse_send_head, strip_reply_head, wants_reply, Mail, SendHead};
use super::pending::{self, LastReq, Pending, RoomRef, State};
use super::rooms::{self, Cursors, Held, HeldStore};
use super::roster::{self, Window};
use super::worker::{forward_text, forward_text_exact, Parser, WorkerEvent, WorkerLine, WorkerSink};
use crate::hex_lower::hex_of;
use crate::relay::Relay;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

mod dup;
mod ack_retry;
mod fail_notice; #[cfg(test)] pub(in crate::bridge) use fail_notice::room_why;
mod upstream_retry;
mod held_notice;
mod login_notice;
mod stuck_prompt_notice;
mod auto_continue_notice;
pub(in crate::bridge) mod account_security_sync;
mod misroute;
pub mod rotate;
mod quota;
pub(crate) mod dev_prefix;
mod selftest;
mod mux_notice;
mod no_plugin_notice;
mod compact_notice;
mod usage_tick;
mod archive_sync;
mod clock_back;
mod wait_notice;
mod outbox;
mod room_outbox;
mod rename;
mod partner_notice;
mod roster_notice;
pub mod sys_alert;
mod name_notice;
#[path = "../vendors/claude/claude_same_notice.rs"]
mod claude_same_notice;
mod names;
mod unaddressed_follow;
mod identity;
pub(super) use identity::ids_at;
pub use identity::{InboxSelf, Renamed, INBOX_WORKER_ID};
mod partner_round;
mod term_note;
mod typed_mail; mod typed_terminal;
mod status_nudge; mod ledger_mail; mod ledger_nudge; mod typed_turn; pub(crate) use ledger_mail::gave_up_notice;

mod construct;
mod state_files; mod reply_parts;
mod windows_known;
#[path = "../vendors/codex/codex_known.rs"]
pub(crate) mod codex_known;
pub(crate) mod marks;
mod respond_gap;
mod send_back_ops; mod letter_ways; mod local_letters; mod room_head;
mod hand_again;
mod seat_ops;
mod roster_upload;
mod inbox_pull;
mod first_line;
mod forward_ops;
mod unsent;
pub mod short_fwd;
mod inbound_mail;
mod worker_events;
mod worker_down;
mod reply_notices;
mod respond_redo;
mod respond_pause;
mod auto_talk;
mod later;
pub(crate) mod room_msgs;
mod tick_ops;
mod tip_calls;
mod frame_text;
mod login_line;

use super::engines;
use super::forward_gate;
use super::known;
use super::login_alert;
use super::procscan;
use super::read_settings;
use super::wait_alert;

/// 夥伴目錄（`crate::partner`）的寫入權杖（#2479）：欄位私有，只有 `bridge::core`（含子模組）建得出來；
/// 建目錄、寫目錄都要拿它的參考。刻意不 derive：複製不了，也沒有預設值
pub struct DirectoryToken(());

/// 後台節點信箱一次最多回幾封（與 asn_relay_inbox 的 limit 一致）
const INBOX_PAGE: usize = 50;
/// 一輪收信最多往後多拿幾批
const INBOX_ROUNDS: usize = 5;
/// 重開後等夥伴接回來最多等多久（毫秒）：半夜重開、沒人登入時要等到天亮，所以定 12 小時（信送出時會註明原本收到的時間）
const AWAIT_GRACE_MS: u64 = 12 * 3_600_000;
/// 收發室剛開好的這段時間，信照樣先留著，但先不跟寄件人說「還沒接回來」：
/// 終端監看要跑完第一輪、收發室再讀到，才知道哪些夥伴是自己結束的（那種要退回「找不到」，不能先說會等它）
const TELL_SETTLE_MS: u64 = 30_000;
/// 等接回來的夥伴，最多先留這麼多封信（超過的照原本的做法退回，並講明是留滿了）
const AWAIT_MAIL_MAX: usize = 20;
/// 所有等接回的夥伴加起來，最多先留這麼多封
const AWAIT_TOTAL_MAX: usize = 40;
/// 視窗從名單消失後，收發室要繼續跑過這麼久才當成本人關掉、從存檔拿掉。
/// 關機時視窗比收發室早結束，收發室活不到這麼久，名字就留在存檔裡，重開後信才會留著
const FORGET_AFTER_MS: u64 = 5 * 60_000;
/// 排除清單的名字上限（與後台 Edge Function 的上限一致）
const MAX_EXCLUDE: usize = 20;

fn env_u64(k: &str, d: u64) -> u64 {
    crate::envc::get(k).and_then(|v| v.trim().parse().ok()).unwrap_or(d)
}

/// 橋的設定。環境變數沿用 Node 橋的名稱與預設值（README「設定」）
#[derive(Clone, Debug)]
pub struct Config {
    pub node: String,
    pub mailbox_name: String,
    /// 注入的設備名（測試用；None＝向後台名單查自己節點的名字）。通知第一行會冠上它，空或查不到＝不加；見 core/dev_prefix.rs
    pub device_name: Option<String>,
    /// 定時向後台查「哪些夥伴被本人封存」並從認得的夥伴存檔拿掉（core/archive_sync.rs）。測試預設關：假後台不認得這個查詢
    pub archive_sync: bool,
    /// 沒指定收件視窗的信，環境變數 ASN_RELAY_DEFAULT_AGENT 指定的收件視窗（舊相容；預設空＝交給本人）。bridge.json 的設定優先
    pub default_agent: String,
    /// 設定檔（bridge.json）所在資料夾；沒有就只看環境變數
    pub data_dir: Option<PathBuf>,
    pub extra_allow: Vec<String>,
    pub work_dir: PathBuf,
    pub sessions_dir: crate::claude_dirs::Dirs,
    /// Claude Code 外掛寫的狀態檔資料夾（~/.asn/status，橋只讀）
    pub status_dir: PathBuf,
    pub poll_ms: u64,
    pub roster_ms: u64,
    /// 本機視窗狀態監看的間隔（毫秒，預設 1000；0＝不監看）：狀態檔的 state 一變就立刻回報名單，不等 roster_ms
    pub watch_ms: u64,
    /// 立即回報的防抖間隔（毫秒，預設 1500）：連續快速變化合併成這段時間最多報一次
    pub watch_gap_ms: u64,
    pub tick_ms: u64,
    pub reply_timeout_ms: u64,
    pub late_keep_ms: u64,
    pub late_max: usize,
    /// 轉交後多久還沒回就提醒收件視窗一次（reply=yes 的信；10 分鐘的寄件人通知照舊）
    pub nudge_ms: u64,
    pub forward_timeout_ms: u64,
    /// 上游 5xx 延遲補送的等待時間（毫秒，第 1 次、第 2 次；#1670）。測試縮成毫秒
    pub upstream_retry_ms: [u64; upstream_retry::MAX_DELAYED_RETRIES],
    /// 收發室 worker 一輪只交一封（todo-next-185）。正式預設開（環境變數 ASN_FORWARD_ONE_PER_TURN=0 可關閉）；測試預設關，只有專門測這件事的測試才開（其他測試一次放好幾封信，不是在測這個）
    pub one_per_turn: bool,
    /// 夥伴卡在框上超過兩分鐘通知本人（ASN_WAIT_ALERT=1，預設關；todo-next-162）
    pub wait_alert: bool,
    /// 轉交內容和原信逐字相同（ASN_FORWARD_EXACT，預設開，設 0 關）：開著還要通過啟動自我測試才生效；沒過就走退回重打
    pub forward_exact: bool,
    /// 還沒有自我測試時，開發機用這個強制生效（ASN_FORWARD_EXACT_UNVERIFIED=1）
    pub forward_exact_unverified: bool,
    /// worker 有裝轉交核對的 hook（找不到 asn-cli 時沒有）：原文替換靠 hook，沒裝就不能走
    pub forward_hook: bool,
    pub pull_backoff_ms: Vec<u64>,
    pub claude_bin: String,
    pub claude_pre: Vec<String>,
    pub model: String,
    pub extra_env: Vec<(String, String)>,
    pub report_asn_window: bool,
    pub type_owner_mail: bool,
    pub attach_cmd: Option<String>,
    pub room_cmd: Option<String>,
    pub room_stagger_ms: u64,
    pub handoff_dir: PathBuf,
    pub engines: Option<String>,
    pub engines_pi_added: bool,
    pub engine_env: Vec<(String, String)>,
    pub agents_file: PathBuf,
    pub home: PathBuf,
    pub engine_refresh_ms: u64,
    pub engine_only: bool,
    pub respond: Option<String>,
    pub ledger_home: PathBuf,
    pub system_home: PathBuf,
    pub view_gate: Option<fn(&std::path::Path) -> bool>,
    pub view_wake: Option<std::sync::Arc<tokio::sync::Notify>>,
    pub perm_wake: Option<std::sync::Arc<tokio::sync::Notify>>,
    pub acct_wake: bool,
}

impl Config {
    pub fn from_env(node: &str, work_dir: PathBuf) -> Config {
        let test_handoff = work_dir.join("handoff");
        let forward_hook = super::worker::gate_command(&work_dir).is_some();
        // 測試時絕不碰真實的設定：只載 Claude
        let engines = if cfg!(test) {
            super::engines::EngineSpec { spec: Some("claude".into()), pi_added: false }
        } else {
            let (new, old) = crate::envc::get_pair("ASN_ENGINES");
            super::engines::engine_spec(new.as_deref(), old.as_deref())
        };
        let (work_dir_agents, work_dir_home) = (work_dir.join("agents.json"), work_dir.join("home"));
        let home = crate::identity::home_dir();
        let system_home = if cfg!(test) { work_dir.join("ledger-home") } else { crate::identity::relay_home() };
        let mine = crate::person::Person::of(&system_home, node);
        let ledger_home = if cfg!(test) { system_home.clone() } else { mine.home_of("ledger") };
        let list = |k: &str| crate::envc::get(k).unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect::<Vec<_>>();
        Config {
            node: node.into(),
            mailbox_name: crate::envc::get("ASN_MAILBOX_NAME").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| format!("{node}-收發室")),
            device_name: None,
            archive_sync: !cfg!(test),
            default_agent: crate::envc::get("ASN_RELAY_DEFAULT_AGENT").filter(|s| !s.trim().is_empty()).unwrap_or_default(),
            data_dir: None,
            extra_allow: list("ASN_RELAY_ALLOW"),
            work_dir,
            sessions_dir: crate::claude_dirs::session_dirs(),
            status_dir: crate::home::plugin_dir(&home).join("status"),
            poll_ms: env_u64("ASN_RELAY_POLL_MS", 120_000),
            roster_ms: env_u64("ASN_ROSTER_MS", 60_000),
            watch_ms: 1_000,
            watch_gap_ms: 1_500,
            tick_ms: env_u64("ASN_BRIDGE_TICK_MS", 5_000),
            reply_timeout_ms: env_u64("ASN_REPLY_TIMEOUT_MS", 600_000),
            late_keep_ms: env_u64("ASN_LATE_KEEP_MS", 86_400_000),
            late_max: env_u64("ASN_LATE_MAX", 200) as usize,
            nudge_ms: env_u64("ASN_NUDGE_MS", 300_000),
            forward_timeout_ms: env_u64("ASN_FORWARD_TIMEOUT_MS", 120_000),
            upstream_retry_ms: upstream_retry::DELAYED_RETRY_MS,
            one_per_turn: crate::envc::get("ASN_FORWARD_ONE_PER_TURN").map(|v| v.trim() != "0").unwrap_or(true),
            // 新變數沒有舊環境名稱，不走 envc 的新舊名對照；改走登記表的型別化讀取（值 trim 後剛好 "1" 才開，#2163）
            wait_alert: crate::flags::on_exact_1("ASN_WAIT_ALERT"),
            forward_exact: super::worker::forward_exact_enabled(),
            forward_exact_unverified: crate::flags::on_exact_1("ASN_FORWARD_EXACT_UNVERIFIED"),
            forward_hook,
            pull_backoff_ms: vec![5_000, 10_000, 20_000, 40_000, 60_000],
            claude_bin: std::env::var("CLAUDE_BIN").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| crate::agent_tools::resolve_binary("claude").map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "claude".into())),
            claude_pre: vec![],
            model: crate::envc::get("ASN_MAILBOX_MODEL").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "haiku".into()),
            extra_env: vec![],
            type_owner_mail: crate::flags::on_exact_1("ASN_TYPE_OWNER_MAIL"),
            report_asn_window: true,
            attach_cmd: attach::attach_cmd_from_env(),
            room_cmd: attach::room_cmd_from_env(),
            room_stagger_ms: env_u64("ASN_ROOM_STAGGER_MS", rooms::STAGGER_DEFAULT_MS),
            handoff_dir: if cfg!(test) { test_handoff } else { mine.place("handoff") },
            engines: engines.spec,
            view_gate: None,
            view_wake: None,
            perm_wake: None,
            acct_wake: false,
            engines_pi_added: engines.pi_added,
            engine_env: crate::appimage::vars(),
            agents_file: if cfg!(test) { work_dir_agents } else { crate::envc::get_os("ASN_AGENTS_FILE").filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| mine.place("agents.json")) },
            home: if cfg!(test) { work_dir_home } else { home },
            engine_refresh_ms: env_u64("ASN_ROSTER_MS", 60_000),
            engine_only: false,
            respond: None,
            ledger_home,
            system_home,
        }
    }
}

/// 橋的 log：寫 bridge.log（超過上限就輪替成 bridge.log.1），同時在記憶體留最近 500 行（測試與設定頁用）
pub struct BridgeLog {
    file: Option<PathBuf>,
    mem: Mutex<VecDeque<String>>,
}
const LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;

impl BridgeLog {
    pub fn new(file: Option<PathBuf>) -> BridgeLog {
        BridgeLog { file, mem: Mutex::new(VecDeque::new()) }
    }
    pub fn line(&self, msg: &str) {
        let msg = &corrlog::one_line(msg);
        {
            let mut m = self.mem.lock().unwrap();
            if m.len() >= 500 {
                m.pop_front();
            }
            m.push_back(msg.to_string());
        }
        if let Some(f) = &self.file {
            use std::io::Write;
            if std::fs::metadata(f).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
                let _ = std::fs::rename(f, format!("{}.1", f.display()));
            }
            if let Ok(mut h) = std::fs::OpenOptions::new().create(true).append(true).open(f) {
                let _ = writeln!(h, "{} {}", crate::heartbeat::now_ms(), msg);
            }
        }
    }
    #[cfg(test)]
    pub fn recent(&self) -> Vec<String> {
        self.mem.lock().unwrap().iter().cloned().collect()
    }
    #[cfg(test)]
    pub fn has(&self, needle: &str) -> bool {
        self.mem.lock().unwrap().iter().any(|l| l.contains(needle))
    }
    #[cfg(test)]
    pub fn count(&self, needle: &str) -> usize {
        self.mem.lock().unwrap().iter().filter(|l| l.contains(needle)).count()
    }
}

/// 信件來源（回信、通知要寄給誰）
#[derive(Clone, Debug)]
struct Origin {
    id: String,
    from_node: String,
    from_agent: String,
}
impl Origin {
    fn of(p: &Pending) -> Origin {
        Origin { id: p.id.clone(), from_node: p.from_node.clone(), from_agent: p.from_agent.clone() }
    }
    /// 這封信的寄件人位址，記「對這位寄件人講過沒」用
    fn sender(&self) -> SenderKey {
        SenderKey::new(&self.from_node, &self.from_agent)
    }
}

/// 寄件人位址（寄信的節點＋寄信時寫的寄件字）。寄件人通常在別台電腦，本機認不得他的代號，只能記他信上寫的位址；
/// 獨立成型別，免得和本機夥伴的名字混用。「對他講過沒」這類記錄只有寄件人這一半是位址，收件的本機夥伴那一半一律記代號
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct SenderKey {
    node: String,
    agent: String,
}
impl SenderKey {
    fn new(node: &str, written: &str) -> SenderKey {
        SenderKey { node: node.to_string(), agent: written.to_string() }
    }
}

const QUOTA_MAIL_MAX: usize = INBOX_PAGE - 10;
const QUOTA_ROOM_MAX: usize = 200;
const QUOTA_MARGIN_MS: u64 = 60_000;
const QUOTA_JITTER_MAX_MS: u64 = 60_000;
const QUOTA_RETRY_MS: u64 = 3_600_000;
const AUTH_FIRST_PROBE_MS: u64 = 300_000;
const CHANNEL_RESEND_NOTE: &str = "（收發室）這封因收發室重開重送，上一輪可能做到一半，先確認現況再動手。";
const CHANNEL_GIVE_UP: &str = "ASN 中途重開了兩次。";

struct HeldItem {
    mail: Mail,
    raw: Option<Value>,
    /// 原本收到的時間（毫秒）；重送的延遲抬頭用
    received_at: u64,
}

/// 轉交給 worker 還沒確認的群組訊息（額度用完時改排進 HeldStore，重置後重讀）
struct RoomFwd {
    room_id: String,
    room_name: String,
    member: String,
    seq: u64,
    received_at: u64,
}

/// 群組訊息的觸發者與群組名（群組回信貼不進去時用，#1135）
struct RoomTrig {
    name: String,
    /// 後台給的發言者代號：`節點~視窗`、`節點`、`~owner`、`u:…`
    from: String,
}

/// release_held_item 的結果（額度試送用）：交給 worker 了／沒交成（要算一次沒回應）／這則本身不需要（已處理過、讀不到、超過保留期、名單還沒來）
enum RelOutcome {
    Delivered,
    Failed,
    Gone,
}

/// 一次額度用完期間已經通知過哪些寄件人（同一次只通知一次；worker 證明恢復後清掉）
#[derive(Default)]
struct QuotaEpisode {
    /// 扣住的原因是收發室登入失效（不是額度用完）：通知寄件人的字不同
    auth: bool,
    /// 扣住的信超過上限（名單回報帶給後台，由後台通知主人）
    capped: bool,
    senders: HashSet<SenderKey>,
}

const NOTICE_TTL_MS: u64 = 600_000;
/// 本人傳的 /指令，但目標視窗沒有 ASN 外掛：照普通信投遞，另外回這句
/// 交給本人的信：寬限期內本人收下（ack）就不寄說明（本人會直接回答）；過了還沒人看才說明
const OWNER_RECEIPT_GRACE_MS: u64 = 180_000;
/// 同一寄件人對同一節點在這段時間內只說明一次
const OWNER_RECEIPT_GAP_MS: u64 = 600_000;
/// 視窗是系統管理員身分開的、收發室轉不進去時回給寄件人的原因（接在「轉交給 X 沒有成功：」後面）
pub(super) const ELEVATED_WHY: &str = "這個視窗是用系統管理員身分開的，收發室沒辦法把信轉進去。請用一般方式（不要用系統管理員）重開這個視窗。";
const NO_MOD_NOTICE: &str = "這個視窗沒有 ASN 外掛，/指令 只能當文字送過去";
const DIRECT_NOTE: &str = "（這個視窗自己用命令列回了信，內文只在對方那邊，中間經過的伺服器看不到）";

pub struct Core {
    pub cfg: Config,
    pub(super) relay: Arc<Relay>,
    down: Vec<Window>,
    sink: Arc<dyn WorkerSink>,
    pub parser: Parser,
    pub log: Arc<BridgeLog>,
    alive: Arc<dyn Fn(u32) -> bool + Send + Sync>,
    /// pid → 程序建立時間（毫秒）；自帶視窗（self_windows）判斷 pid 是否被重用用（測試可換）
    created: Arc<dyn Fn(u32) -> Option<u64> + Send + Sync>,
    /// pid → 是不是 claude 程序；名單判活用（活著而且是 claude，和 live_process 同一條規則）。測試預設一律是，要測的自己換
    claude_check: Arc<dyn Fn(u32) -> bool + Send + Sync>,
    /// 這個視窗是不是比 ASN 自己高權限（系統管理員身分開的，收發室轉不進去）；正式查作業系統，測試換假的
    elevated_check: crate::launch::integrity::ElevatedCheck,
    /// 「視窗開著、卡在第一次確認畫面、還沒進到對話」的夥伴清單來源（名單列成僅顯示條目、寄信時回說明）；正式讀程序表與終端對照表，測試換假的
    awaiting_src: crate::launch::awaiting::AwaitingSource,
    /// 已經記過 log 的「重複視窗」組（只存視窗名組成的鍵）；同一組不每輪都記，重複消失後再出現會再記一次
    sync_dup_told: HashSet<String>,
    now: u64,
    pub roster: Vec<Window>,
    pub roster_ok: bool,
    roster_warned: bool,
    /// 後台回應 `dropped` 列出、已經講過的：（哪位夥伴；名單上認不出是 None, 講過的名字）
    roster_dropped_told: HashSet<(Option<name_notice::ToldKey>, String)>,
    /// 名單上傳前自己扣下（名字太長、沒舊名、後台從沒認得）、已經講過的：哪位夥伴 → 講過的名字（#2544、#2479）
    roster_withheld_told: HashMap<name_notice::ToldKey, String>,
    /// 已記過 log 的「上傳時被截斷的欄位」（哪位夥伴, 欄位）
    roster_clip_told: HashSet<(name_notice::ToldKey, &'static str)>,
    /// 名單上傳從什麼時候開始連續失敗（毫秒）、是否已告訴使用者
    roster_fail_since: Option<u64>,
    roster_fail_told: bool,
    /// 名單上傳的健康狀態（#2504）：給畫面的橫幅讀；和管理端（Manager）共用同一個
    roster_health: Arc<super::roster_health::RosterHealth>,
    /// 夥伴資料同步連續失敗的累計與畫面橫幅旗標（#2559，見 core/partner_notice.rs）
    partner_fail: partner_notice::PartnerFail,
    partner_health: Arc<super::roster_health::PartnerSyncHealth>,
    /// 缺固定編號鍵的舊筆清單與整批移除的狀態（#2479，見 bridge/keyless.rs）
    pub(in crate::bridge) keyless: Arc<super::keyless::KeylessState>,
    /// 自動發佈系統告警代寄的狀態（#2440，見 core/sys_alert.rs）
    sys_alert: sys_alert::SysAlertState,
    seen: HashSet<MailId>,
    /// ack 失敗、等著補的信（見 core/ack_retry.rs）；下次補的時間、目前的間隔
    ack_retry: Vec<String>,
    ack_retry_at: u64,
    ack_retry_gap: u64,
    pub pending: Vec<Pending>,
    /// 每位夥伴最近一次交辦他的寄件人
    pub last_requester: HashMap<PartnerId, LastReq>,
    notice_ids: HashMap<MailId, u64>,
    notice_windows: HashMap<PartnerId, u64>,
    window_tells: Vec<(u32, String)>,
    self_handled: HashSet<MailId>,
    ack_wait: HashMap<MailId, u32>,
    channel_wait: HashSet<MailId>,
    channel_back: HashSet<MailId>,
    room_redo: HashMap<String, (u64, HashSet<String>)>,
    reply_fail: HashSet<MailId>,
    reject_notified: HashSet<MailId>,
    room_trig: HashMap<MailId, RoomTrig>,
    up_retry: upstream_retry::Book,
    outbox: outbox::Outbox,
    room_outbox: room_outbox::RoomOutbox,
    outbox_bad_pending: Option<u64>,
    outbox_bad_retry_at: u64,
    unrouted: HashSet<String>,
    owner_receipts: Vec<(u64, Origin)>,
    owner_receipt_at: HashMap<SenderKey, u64>,
    last_saved: String,
    persist_failed: bool,
    pruned_at: u64,
    fail_step: usize,
    rooms_behind: bool,
    pub(super) rooms_bell: Arc<std::sync::atomic::AtomicBool>,
    ops_none: bool,
    pub(super) roster_sent: Option<(String, tokio::time::Instant)>,
    pub(super) partner_sent: Option<(String, tokio::time::Instant)>,
    pub retry_at: Option<u64>,
    cursors: Cursors,
    held: HeldStore,
    seats: super::room_seats::Seats,
    first_lines: first_line::FirstLines,
    local_mail: Arc<super::local_mail::LocalMail>,
    tip_texts: super::mail::tips::TipTexts,
    rules_given: HashMap<PartnerId, frame_text::Given>,
    notes_given: HashMap<PartnerId, frame_text::Given>,
    logins_said: HashMap<PartnerId, login_line::LoginsSaid>,
    cursor_warned: bool,
    launcher: Option<Arc<Launcher>>,
    partner_ops: Option<Arc<PartnerOps>>,
    pub engines: Option<Arc<EngineSet>>,
    claude_roster: Vec<Window>,
    snapshot_err: Option<String>,
    corr: CorrLog,
    unmoved: Arc<identity::unmoved::Unmoved>,
    identity: identity::Identity,
    partner_off: bool,
    partner_warned: bool,
    usage_sent_gen: u64,
    usage_sent_at: u64,
    partner_dropped_told: Vec<String>,
    launcher_reply_told: String,
    own_device: std::sync::Mutex<(Option<String>, u64)>,
    mod_src: Arc<dyn Fn() -> Option<Value> + Send + Sync>,
    mod_sent: Option<(String, u64)>,
    pub security_applied: Arc<dyn Fn(&std::path::Path) + Send + Sync>,
    legacy_src: Arc<dyn Fn() -> Vec<String> + Send + Sync>,
    roster_fp: Option<String>,
    roster_at: u64,
    remote_flags_sent: Option<(bool, bool)>,
    pub(super) remote_flags_fails: u32,
    remote_flags_fail_at: u64,
    respond_open: bool,
    respond_gap: respond_gap::RespondGap,
    fwd_turn_open: Option<u64>,
    fwd_gated: bool,
    respond_sent: String,
    active: HashMap<PartnerId, u64>,
    dup_held: HashMap<MailId, u64>,
    quota_until: u64,
    hold_auth: bool,
    held_auth: HashSet<MailId>,
    hold_since: u64,
    pub relogin_since: Option<Arc<dyn Fn(u64) -> bool + Send + Sync>>,
    pub wake_report: Option<Arc<dyn Fn() + Send + Sync>>,
    pub quota_jitter: Arc<dyn Fn() -> u64 + Send + Sync>,
    quota_ep: Option<QuotaEpisode>,
    held_items: HashMap<MailId, HeldItem>,
    fwd_items: HashMap<MailId, HeldItem>,
    fwd_rooms: HashMap<MailId, RoomFwd>,
    late_from: Option<u64>,
    fwd_text: HashMap<MailId, (String, String)>,
    misrouted_once: HashSet<MailId>,
    bounce_notices: HashSet<MailId>,
    room_fail_notices: HashMap<fail_notice::NoticeKey, (u64, u32)>,
    pub(super) worker_fails: u32,
    worker_down: worker_down::WorkerDown,
    pub(super) rotate: rotate::RotateState,
    misroute_notified: HashSet<MailId>,
    fwd_origin: HashMap<MailId, Origin>,
    told_only: HashMap<MailId, (Option<PartnerId>, Option<Origin>, u64)>,
    respond_left: HashSet<MailId>,
    respond_pause: Option<respond_pause::Pause>,
    respond_told: HashSet<SenderKey>,
    talks: auto_talk::Talks,
    redo_parts: HashMap<MailId, u32>,
    recent_forwards: Vec<held_notice::Forwarded>,
    past: std::collections::VecDeque<Pending>,
    timers: Vec<(String, Pending)>,
    background: Vec<(String, Pending)>,
    background_left: Vec<String>,
    held_open: Vec<held_notice::Forwarded>,
    hold_sent: Option<Option<u64>>,
    hold_try_at: u64,
    cap_sent: bool,
    next_probe_at: u64,
    probe_id: Option<String>,
    probe_misses: u32,
    probe_after_reset: bool,
    probe_prev_until: u64,
    held_first: HashMap<MailId, u64>,
    wait_alerts: super::wait_alert::WaitAlerts,
    wait_retry_at: u64,
    login_alerts: super::login_alert::LoginAlerts,
    pi_logins: super::pi_login_alert::PiLogins,
    shared_logins: super::login_shared::SharedLogins,
    login_retry_at: u64,
    stuck_todo: Vec<stuck_prompt_notice::StuckItem>,
    stuck_retry_at: u64,
    auto_notices: auto_continue_notice::AutoNotices,
    mux_notice_retry_at: u64,
    mux_resume_notice_retry_at: u64,
    mux_blind_retry_at: u64,
    no_plugin: no_plugin_notice::NoPluginNotice,
    mux_pending: HashSet<PartnerId>,
    mux_lost: HashSet<PartnerId>,
    mux_exited: HashSet<PartnerId>,
    mux_pending_at: u64,
    archive_next_at: u64,
    archive_warned: bool,
    just_closed: super::known::JustClosed,
    wait_fields_warned: bool,
    known: super::known::Known,
    pub window_probe: Option<Arc<dyn Fn(u32) -> (bool, Vec<String>) + Send + Sync>>,
    probed: HashMap<u32, (bool, Vec<String>)>,
    pub codex_probe: Option<codex_known::CodexProbe>,
    codex_probed: crate::key_tables::SessionIdTable<codex_known::Opened>,
    seen_run: HashSet<PartnerId>,
    missing: HashMap<PartnerId, u64>,
    started_at: u64,
    awaiting: HashMap<PartnerId, HashSet<MailId>>,
    awaiting_told: HashSet<(SenderKey, PartnerId)>,
    await_first: HashMap<MailId, u64>,
    exact_ids: HashMap<MailId, String>,
    exact_verified: bool,
    selftest_slot: Arc<std::sync::Mutex<Option<(Option<String>, forward_selftest::Outcome)>>>,
    selftest_busy: bool,
    selftest_next_at: u64,
    selftest_src: selftest::SelftestFn,
    not_applied_once: HashSet<MailId>,
    unsent_once: HashSet<MailId>,
    handed_again: HashSet<MailId>,
    probing: bool,
    self_pull_first: HashMap<MailId, u64>,
    self_pull_told: HashSet<(SenderKey, PartnerId)>,
    unbound_told: HashSet<MailId>,
    rename_prev: Vec<rename::Seen>,
    unaddressed_id: Option<unaddressed_follow::Followed>,
    rename_told: HashMap<name_notice::ToldKey, (String, String)>,
    claude_same_told: HashMap<name_notice::ToldKey, (String, String)>,
    relabel: Arc<dyn Fn(&str, &str) -> crate::launch::term::Relabel + Send + Sync>,
    name_rule_told: HashMap<name_notice::ToldKey, String>,
    relabel_told: HashMap<name_notice::ToldKey, (String, String)>,
    terms_noted: (Vec<crate::launch::term::term_ident::TermSeen>, u64, u64),
    talks_moved: Vec<term_note::Moved>,
    room_gave_up: Vec<String>,
    term_noter: term_note::TermNoter,
    term_layout: term_note::TermLayout,
    typed_book: Arc<typed_mail::TypedBook>,
    owner_submit: typed_mail::SubmitState,
    terminal: typed_terminal::Terminal,
    ledger: ledger_mail::LedgerMail,
}

const RESPOND_BUSY_GRACE_MS: u64 = 120_000;

fn room_post_reason(err: &str) -> &'static str {
    if err.contains("HTTP 429") {
        "發言太頻繁"
    } else if err.contains(" HTTP 4") {
        "後台拒絕"
    } else {
        "連線或後台暫時有問題"
    }
}

/// 群組訊息發言者代號 → 可寄通知的（節點, 視窗）；`~owner`、`u:…` 這類真人帳號沒有節點，回 None
fn trigger_target(from: &str) -> Option<(String, String)> {
    let f = from.trim();
    if f.is_empty() || f.starts_with('~') || f.trim_start_matches('/').starts_with("u:") {
        return None;
    }
    match f.split_once('~') {
        Some((n, a)) if !n.is_empty() => Some((n.to_string(), a.to_string())),
        Some(_) => None,
        None => Some((f.to_string(), String::new())),
    }
}

/// JSON 數字（整數、浮點或數字字串）→ u64；不是數字回 0
fn json_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n.as_u64().or_else(|| n.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64)).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

/// 寄信指令（cli/send.rs）寫、橋讀的「曾寄信給某節點／視窗」記號檔名（sha1 of JSON 陣列）；算法有固定向量測試
pub fn sent_mark_name(from_window: &str, to_node: &str, to_agent: &str) -> String {
    let j = serde_json::to_string(&[from_window, to_node, to_agent]).unwrap_or_default();
    hex_of(&Sha1::digest(j.as_bytes()))
}

/// 正式讀 envc 的全域記錄；測試預設空的（全域記錄會被同一個測試程序裡別的測試寫到）
fn default_legacy_src() -> Arc<dyn Fn() -> Vec<String> + Send + Sync> {
    if cfg!(test) {
        Arc::new(Vec::new)
    } else {
        Arc::new(crate::envc::used_legacy)
    }
}

pub(crate) const ROSTER_REST_MAX: std::time::Duration = std::time::Duration::from_secs(3600);

pub(crate) const USAGE_REST_MAX: std::time::Duration = std::time::Duration::from_secs(1200);

pub(super) fn resting(sent: Option<&(String, tokio::time::Instant)>, print: &str) -> bool {
    resting_within(sent, print, ROSTER_REST_MAX)
}

pub(super) fn resting_within(sent: Option<&(String, tokio::time::Instant)>, print: &str, most: std::time::Duration) -> bool {
    sent.is_some_and(|(p, at)| p == print && at.elapsed() < most)
}

pub(super) fn partner_print(body: &serde_json::Value) -> (String, std::time::Duration) {
    let mut b = body.clone();
    let rows = b.get_mut("usage").and_then(serde_json::Value::as_array_mut);
    let most = if rows.as_ref().is_some_and(|r| !r.is_empty()) { USAGE_REST_MAX } else { ROSTER_REST_MAX };
    for row in rows.into_iter().flatten() {
        if let Some(o) = row.as_object_mut() {
            o.remove("age_s");
        }
    }
    (b.to_string(), most)
}

impl Core {

    #[cfg(not(test))]
    fn default_claude_check() -> Arc<dyn Fn(u32) -> bool + Send + Sync> {
        Arc::new(crate::launch::live_process::real_is_claude)
    }

}

#[cfg(test)]
mod payment_error_tests {
    use super::*;

    #[test]
    fn 真的_402_才算額度用完() {
        for why in ["HTTP 402", "API Error: 402 {\"error\":\"x\"}", "status 402", "status code 402", "402 Payment Required", "Payment Required", "balance exhausted", "request failed (402)", "402 {\"type\":\"error\"}"] {
            assert!(Core::is_payment_error(why), "{why}");
        }
    }

    #[test]
    fn 路徑或編號裡剛好有_402_不算() {
        for why in [
            r"想做不被允許的事：C:\Users\a\AppData\Local\Temp\.tmp402xyz\x.txt",
            "想做不被允許的事：/tmp/.tmpA402b/scratch/x.txt",
            "想做不被允許的事：/tmp/402 資料夾/x.txt",
            "想做不被允許的事：/tmp/a402 b/x.txt",
            "程序 14026 結束",
            "pid=402 結束",
            "程序 402 結束",
            "逾時 1402 毫秒",
        ] {
            assert!(!Core::is_payment_error(why), "{why}");
        }
    }
}

/// 測試用的夥伴目錄權杖（#2479）：正式建置沒有這一支。放在檔尾，免得切到「第一個測試區塊之前」的掃描看到的正式碼變少
#[cfg(test)]
impl DirectoryToken {
    pub fn for_test() -> Self {
        DirectoryToken(())
    }
}
