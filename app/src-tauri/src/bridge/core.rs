//! 收發室橋的核心狀態機（含信件、群組轉送、遠端開視窗的接口）。
//! 所有時間都由呼叫端傳入（毫秒），測試可以不用真的等待逾時。核心一次只被一個任務使用（見 mod.rs 的 run 迴圈）。
//! 對後端只透過 [`Relay`]（HTTP），對 worker 只透過 [`WorkerSink`]，所以測試可用本機假後端與假 worker。
use crate::partner::id::{DisplayName, PartnerId};
use super::attach;
use super::corrlog::{self, CorrLog, Dir, Entry};
use super::channel_turns;
use super::engines::{EngineEvent, EngineSet};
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
mod fail_notice;
mod upstream_retry;
mod held_notice;
mod login_notice;
mod stuck_prompt_notice;
mod auto_continue_notice;
mod misroute;
pub mod rotate;
mod quota;
pub(crate) mod dev_prefix;
mod selftest;
mod mux_notice;
mod compact_notice;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod usage_tick;
mod archive_sync;
mod wait_notice;
mod outbox;
mod rename;
mod partner_notice;
mod roster_notice;
pub mod sys_alert;
mod name_notice;
mod names;
mod identity;
pub use identity::InboxSelf;
mod partner_round;
mod term_note;
mod typed_mail;

mod construct;
mod state_files;
mod windows_known;
mod marks;
mod send_back_ops;
mod roster_upload;
mod inbox_pull;
mod forward_ops;
pub mod short_fwd;
mod inbound_mail;
mod worker_events;
mod reply_notices;
mod room_msgs;
mod tick_ops;

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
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
    /// 名單裡也列出 ASN 自己的視窗名
    pub report_asn_window: bool,
    /// 附件下載指令前綴（不含 --id）。ASN 自己的命令列：`<asn-cli 完整路徑> attach`
    pub attach_cmd: Option<String>,
    /// 群組「要看更多」的指令前綴（`<asn-cli 完整路徑> room`）
    pub room_cmd: Option<String>,
    /// 群組順位延遲的間隔（毫秒，預設 60000；ASN_ROOM_STAGGER_MS，0＝關閉）：第 N 順位的信等 (N-1) × 間隔再轉交
    pub room_stagger_ms: u64,
    /// 依視窗名的往來記錄資料夾（預設 `~/.asn/handoff`；測試一律指到暫存資料夾）
    pub handoff_dir: PathBuf,
    /// 其他引擎（第五段）：ASN_ENGINES（舊名 IRORI_ENGINES）的值（逗號分隔的 acp／codex）；None＝自動（有 agents.json 載 acp、有 ~/.codex 載 codex）
    pub engines: Option<String>,
    /// engines 是舊名清單補上 pi 的（#467，啟動時記一行 log）
    pub engines_pi_added: bool,
    /// 引擎子程序環境的來源（啟動時的環境變數快照）
    pub engine_env: Vec<(String, String)>,
    /// ACP 工作者設定檔（預設 `~/.asn/agents.json`，與舊橋同一份；ASN_AGENTS_FILE 可改，舊名 IRORI_AGENTS_FILE 仍可用）
    pub agents_file: PathBuf,
    /// 寄信額度計數檔（send-rate.json）所在資料夾：本人簽章的私信轉交給視窗時退回一封額度
    pub rate_home: PathBuf,
    /// 使用者家目錄（找 ~/.codex；測試指到暫存資料夾）
    pub home: PathBuf,
    /// 引擎名單重列的間隔
    pub engine_refresh_ms: u64,
    /// 「只有引擎」模式（無視窗橋）：不啟動 `claude -p` 收發室 worker；沒指定收件人的信交給預設成員（default_agent／bridge.json 的 unaddressed_to）
    pub engine_only: bool,
    /// 自動回信模式（Linux 無視窗主機）：收發室 worker 自己當一個對外可收信的視窗，值＝這個視窗的名字。
    /// 寄給它的信、沒指定收件人的信、群組裡被叫醒的訊息都交給 worker 回答並寄回；名單上以 claude 引擎、idle／busy 狀態回報
    pub respond: Option<String>,
    /// 無視窗版才給：這台現在能不能被看畫面（回 false 時名單回報的兩個遠端開關都報關）。電腦版是 None，照本機開關回報
    pub view_gate: Option<fn(&std::path::Path) -> bool>,
    /// 無視窗版看畫面輪詢的叫醒鈴：後台敲這台的看畫面門鈴時叫它。沒有輪詢就是 None
    pub view_wake: Option<std::sync::Arc<tokio::sync::Notify>>,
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
        let (work_dir_agents, work_dir_home, work_dir_rate) = (work_dir.join("agents.json"), work_dir.join("home"), work_dir.join("rate"));
        let home = crate::identity::home_dir();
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
            status_dir: home.join(".asn").join("status"),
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
            report_asn_window: true,
            attach_cmd: attach::attach_cmd_from_env(),
            room_cmd: attach::room_cmd_from_env(),
            room_stagger_ms: env_u64("ASN_ROOM_STAGGER_MS", rooms::STAGGER_DEFAULT_MS),
            // 測試時絕不碰真實家目錄：往來記錄放進工作資料夾底下
            handoff_dir: if cfg!(test) { test_handoff } else { corrlog::default_dir() },
            // 測試時絕不碰真實的設定與 ~/.codex：只載 Claude，路徑都放進工作資料夾底下
            engines: engines.spec,
            view_gate: None,
            view_wake: None,
            engines_pi_added: engines.pi_added,
            engine_env: std::env::vars().collect(),
            agents_file: if cfg!(test) { work_dir_agents } else { crate::envc::get_os("ASN_AGENTS_FILE").filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| crate::identity::relay_home().join("agents.json")) },
            rate_home: if cfg!(test) { work_dir_rate } else { crate::identity::relay_home() },
            home: if cfg!(test) { work_dir_home } else { home },
            engine_refresh_ms: env_u64("ASN_ROSTER_MS", 60_000),
            engine_only: false,
            respond: None,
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

/// 額度用完時最多扣住幾封個人信；超過的信不收（不 ack，留在伺服器下次再拉）。
/// 比信箱一頁（INBOX_PAGE）少 10 封：扣住的信不 ack 會一直排在信箱最前面，不留空位整頁會被它們占滿
const QUOTA_MAIL_MAX: usize = INBOX_PAGE - 10;
/// 額度用完時最多扣住幾則群組訊息（群組在伺服器端、靠游標讀，不占信箱）
const QUOTA_ROOM_MAX: usize = 200;
/// 額度重置時間加的緩衝（毫秒）
const QUOTA_MARGIN_MS: u64 = 60_000;
/// 讀不到重置時間（或值不可信）時，多久後再試；扣住期間的試送也是每隔這麼久一次（毫秒）
const QUOTA_RETRY_MS: u64 = 3_600_000;
/// 收發室登入失效時第一次試送提早到這麼久之後（之後才每小時一次）：能很快發現已經好了，也讓登入失效偵測看得到第二筆
const AUTH_FIRST_PROBE_MS: u64 = 300_000;
/// 重開前已開始處理的通道信，重送時附在內文前（「（收發室）」開頭：內文行首的同樣字樣會被跳脫）
const CHANNEL_RESEND_NOTE: &str = "（收發室）這封因收發室重開重送，上一輪可能做到一半，先確認現況再動手。";
/// 重送一次還是沒做完
const CHANNEL_GIVE_UP: &str = "收發室重開時這封信沒有處理完，已重送一次仍沒做完。上一輪可能做到一半，請確認現況後再寄";

/// 額度用完而扣住的個人信（內文只在記憶體；重啟後靠重新拉到的同一封補回）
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
    /// 改名類的通知：（程序編號, 內文），等這一輪名單認完人再送（改名偵測跑在認人之前）
    window_tells: Vec<(u32, String)>,
    self_handled: HashSet<MailId>,
    /// 「寄回成功才 ack」的引擎（Aegis）：還在等回覆的信編號 → 這一輪已經回了幾段（回信的 client_id 用，#2212）
    ack_wait: HashMap<MailId, u32>,
    /// 內建通道的信（ack_wait 的子集）：寄回失敗也 ack，不然每次拉信都重跑一輪（#828）
    channel_wait: HashSet<MailId>,
    /// 重開前交給內建通道、還沒結束的信：重新拉到時決定重送或放棄（#828）
    channel_back: HashSet<MailId>,
    /// 重開後要補轉交的群組點名：游標鍵 → (重開前游標, 要補的項目編號)。游標退回後，這之前已處理過的其他點名不再轉交（#845）
    room_redo: HashMap<String, (u64, HashSet<String>)>,
    /// 其中已經有一封回覆寄失敗的（不再寄後面的、也不 ack）
    reply_fail: HashSet<MailId>,
    /// 後台明確拒絕引擎工作者的回信、已通知過原寄件人的原信編號（同一封原信只通知一次，#1135；只在記憶體，原信已 ack 不會再來）
    reject_notified: HashSet<MailId>,
    /// 群組訊息 → 觸發它的人與群組名（群組回信貼不進去時告訴對方；只在記憶體，重開後查不到就只記 log，#1135）
    room_trig: HashMap<MailId, RoomTrig>,
    /// 上游 5xx 的延遲補送與恢復通知（#1670，見 core/upstream_retry.rs）
    up_retry: upstream_retry::Book,
    /// 回信寄件匣（#1135，見 core/outbox.rs）
    outbox: outbox::Outbox,
    /// 啟動時發現寄件匣存檔壞了（已改名留著）：還欠本人一則通知，第一次 tick 時送一次（見 core/outbox.rs）
    /// 值＝發現壞檔的時間（Core::new 的 now）；None＝沒有待送的通知
    outbox_bad_pending: Option<u64>,
    /// 壞檔通知失敗後，這個時間之前不再試
    outbox_bad_retry_at: u64,
    unrouted: HashSet<String>,
    /// 交給本人、等寬限期過了仍沒被收下才說明的信：(到期時間, 來源)
    owner_receipts: Vec<(u64, Origin)>,
    /// 寄件人 → 上次說明「交給本人」的時間（節流用）
    owner_receipt_at: HashMap<SenderKey, u64>,
    last_saved: String,
    persist_failed: bool,
    pruned_at: u64,
    fail_step: usize,
    pub retry_at: Option<u64>,
    cursors: Cursors,
    held: HeldStore,
    cursor_warned: bool,
    launcher: Option<Arc<Launcher>>,
    partner_ops: Option<Arc<PartnerOps>>,
    /// 其他引擎（ACP 工作者、Codex）；沒有就只有 Claude
    pub engines: Option<Arc<EngineSet>>,
    /// Claude 視窗（~/.claude/sessions）；roster ＝ 這個 ＋ 各引擎最近一次的名單
    claude_roster: Vec<Window>,
    /// 目錄快照檔上一次寫失敗的原因；同一個原因只記一次 log，寫成功就清掉
    snapshot_err: Option<String>,
    corr: CorrLog,
    /// 夥伴目錄（#2479）：誰是誰、代號是什麼，只問它
    identity: identity::Identity,
    /// 後台還沒支援夥伴 ID（只有 404；400 是這一批被擋，不算不支援，#2505）：靜默停止，直到下次啟動
    partner_off: bool,
    partner_warned: bool,
    /// 夥伴同步上次帶出用量時的巡檢版本與時間（節流用，#2708）
    #[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))] // 只有桌面 gui 版會帶用量，其他組合沒人讀
    usage_sent_gen: u64,
    #[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]
    usage_sent_at: u64,
    /// 後台回報「這幾個視窗名它沒收」（dropped）：上次記過 log 的那一份，同一份不重複記；等 #2503 的通知（roster_notice.rs）合進來再接畫面
    partner_dropped_told: Vec<String>,
    /// 啟動設定摘要上次記過 log 的那一行（丟了幾筆／沒寫進去），同一句不重複記
    launcher_reply_told: String,
    /// 這台在後台的設備名（名單查來）與上次查的時間（毫秒，0＝還沒查過）；見 notice_device
    own_device: std::sync::Mutex<(Option<String>, u64)>,
    /// 這台電腦的外掛狀態從哪裡來（預設讀 claude_mod 的全域狀態；測試可換）
    mod_src: Arc<dyn Fn() -> Option<Value> + Send + Sync>,
    /// 上次成功回報的外掛狀態（內容, 時間）；沒變化就不重報
    mod_sent: Option<(String, u64)>,
    /// 名單頂層 used_legacy_env 從哪裡來（正式＝envc 的全域記錄；測試預設給空的，
    /// 不讓別的測試讀環境時記下的舊名影響名單內容；要驗內容用 set_legacy_env_source 換）
    legacy_src: Arc<dyn Fn() -> Vec<String> + Send + Sync>,
    /// 上次回報名單時本機 Claude 視窗的指紋與時間（即時監看用）
    roster_fp: Option<String>,
    roster_at: u64,
    /// 上次成功回報給後台的「允許別台看畫面／在這台打字」兩個開關（沒回報過＝None）。開關一改，下一次即時監看就補報名單
    remote_flags_sent: Option<(bool, bool)>,
    /// 開關補報連續失敗的次數與最後一次失敗的時間：後台不通時照退避時間再試，不每秒打一次（成功或開關已對上就歸零）
    pub(super) remote_flags_fails: u32,
    remote_flags_fail_at: u64,
    /// 自動回信模式：已交給 worker、這一輪還沒看到它回報結果（名單 busy 的依據之一）
    respond_open: bool,
    /// 收發室 worker 一輪只交一封（todo-next-185）：已把一封交給 worker、它這一輪還沒結束（記下交出去的時間）。
    /// 這段時間再來的信與群組訊息先留著不處理（信留在信箱、群組游標不前進），這一輪結束才收下一封；處理中再送進去的信可能轉交失敗
    fwd_turn_open: Option<u64>,
    /// 有信或群組訊息因為上面這個先留著；這一輪結束時要馬上再拉一次
    fwd_gated: bool,
    /// 自動回信模式：上次回報名單時自己視窗的狀態（變了就立刻重報）
    respond_sent: String,
    /// 0.2 E2／E4（#397）：各夥伴最後一次收到信或被看到在忙的時間（毫秒），名單回報時帶給後台；只存記憶體
    active: HashMap<PartnerId, u64>,
    /// 收件名同時有兩個以上視窗而留在信箱的信：信件編號 → 第一次說明的時間（#584；只存記憶體）
    dup_held: HashMap<MailId, u64>,
    /// 收發室 worker 的 Claude 額度用完，到這個時間（毫秒）前不送信給 worker；0＝沒有
    quota_until: u64,
    /// 扣住的原因是收發室登入失效（最近一次扣住的原因；全部送完才清）：群組訊息重送的延遲說明用
    hold_auth: bool,
    /// 因登入失效而扣住的個人信編號：重送時延遲說明寫登入失效；信處理完（ack）就清
    held_auth: HashSet<MailId>,
    /// 這一段扣住從什麼時候算起（毫秒）；偵測到重新登入（登入檔比它新）就提早試送，試送後重新起算
    hold_since: u64,
    /// 偵測重新登入：給「扣住開始時間」，回登入檔是否比它新；測試預設沒有（絕不讀真實家目錄）
    pub relogin_since: Option<Arc<dyn Fn(u64) -> bool + Send + Sync>>,
    /// 叫醒帳號回報：因登入失效開始扣住的那一刻叫一次，讓登入失效通知與回報的 login_failed 不等下一輪；測試預設沒有
    pub wake_report: Option<Arc<dyn Fn() + Send + Sync>>,
    quota_ep: Option<QuotaEpisode>,
    /// 扣住的個人信（信件編號 → 內文）
    held_items: HashMap<MailId, HeldItem>,
    /// 已交給 worker、還沒確認的個人信與群組訊息：額度用完時轉成扣住
    fwd_items: HashMap<MailId, HeldItem>,
    fwd_rooms: HashMap<MailId, RoomFwd>,
    /// 重送中：這則原本收到的時間（轉交文字要加延遲抬頭）
    late_from: Option<u64>,
    /// 核對轉交對象：送給 worker 還在進行中的訊息（編號 → (目標, 帶編號的全文)），送錯時用同一份重送一次
    fwd_text: HashMap<MailId, (String, String)>,
    /// 已經因為送錯重送過一次的編號（第二次還是錯就回 Fail）
    misrouted_once: HashSet<MailId>,
    /// 這封信本身就是收發室通知（編號）：被退時不再發通知
    bounce_notices: HashSet<MailId>,
    /// 群組訊息轉交失敗的通知冷卻（群組, 收件視窗）→（上次貼的時間, 冷卻中略過幾則）
    room_fail_notices: HashMap<fail_notice::NoticeKey, (u64, u32)>,
    /// 這個 worker 啟動以來回報失敗幾次
    pub(super) worker_fails: u32,
    /// 同一種被擋原因連續幾次就換一輪新對話（#2146 ③）：計數與換輪狀態
    pub(super) rotate: rotate::RotateState,
    /// 已經通知過送錯的編號（每個編號只通知一次）
    misroute_notified: HashSet<MailId>,
    /// 轉交給 worker 的來信是誰寄的（編號 → 來源）：送錯通知寄件人用；只存記憶體，數量有上限
    fwd_origin: HashMap<MailId, Origin>,
    /// 最近轉交成功、還沒通知過的信：對方視窗扣住信的通知只有收件人名
    recent_forwards: Vec<held_notice::Forwarded>,
    /// 通知過「可能卡住」、還沒有結果的信：之後按拒絕或放行時對回去
    held_open: Vec<held_notice::Forwarded>,
    /// 上次成功回報給後台的 inbox_hold_until（None＝還沒報過；啟動後第一次名單一定報一次，順便清掉上次沒收乾淨的舊值）
    hold_sent: Option<Option<u64>>,
    /// 上次為了回報收信暫停而重報名單的時間（失敗時不要每個 tick 都重試）
    hold_try_at: u64,
    /// 超過上限的旗標已經報給後台（每次額度用完只報一次）
    cap_sent: bool,
    /// 扣住期間下一次試送的時間（毫秒；只存記憶體）
    next_probe_at: u64,
    /// 試送中的那一封（信件編號或群組訊息編號）；試送時放行額度閘門
    probe_id: Option<String>,
    /// 連續幾次試送沒等到 worker 的任何回報（收到真的 Quota 事件就歸零）
    probe_misses: u32,
    /// 這次試送是在暫停時間已過之後才送的
    probe_after_reset: bool,
    /// 試送前的暫停時間（試送沒回應時要還原，沒回應不是額度用完的證據，不能延長）
    probe_prev_until: u64,
    /// 扣住過的信第一次收到的時間（信件編號 → 毫秒；ack 才清）：信被重新拉回、再扣住或之後才轉交時，延遲抬頭仍寫第一次收到的時間
    held_first: HashMap<MailId, u64>,
    /// 夥伴卡在框上：什麼時候該通知本人
    wait_alerts: super::wait_alert::WaitAlerts,
    /// 通知失敗後，這個時間之前不再試
    wait_retry_at: u64,
    /// 登入逾時畫面（#1792）：通知過誰、失敗後多久再試
    login_alerts: super::login_alert::LoginAlerts,
    login_retry_at: u64,
    /// 卡在確認框超過 5 分鐘的保底通知（#2256）：還沒送完的、失敗後多久再試
    stuck_todo: Vec<stuck_prompt_notice::StuckItem>,
    stuck_retry_at: u64,
    /// 換帳號畫面自動選（#2725）還沒寄出的通知
    auto_notices: auto_continue_notice::AutoNotices,
    /// 終端服務中斷的通知失敗後，這個時間之前不再試
    mux_notice_retry_at: u64,
    mux_resume_notice_retry_at: u64,
    /// 「監看看不到終端服務」通知的重試時間
    mux_blind_retry_at: u64,
    /// 共用終端服務中斷、還沒接回來的夥伴（launch::mux_watch 的狀態檔，每隔幾秒讀一次）：寄給它們的信先留著
    mux_pending: HashSet<PartnerId>,
    /// 其中確定中斷、還沒接回的（只有這些可以跟寄件人說「服務中斷」）
    mux_lost: HashSet<PartnerId>,
    /// 確定自己結束的夥伴（監看記的）：不等它接回
    mux_exited: HashSet<PartnerId>,
    mux_pending_at: u64,
    /// 下次向後台查封存名單的時間（見 core/archive_sync.rs）與查失敗的 log 是否已寫過
    archive_next_at: u64,
    archive_warned: bool,
    /// 本人剛關掉的視窗：名單更新時還看得到它也不記回認得的夥伴（見 known::JustClosed）
    just_closed: super::known::JustClosed,
    /// session 檔缺欄位的紀錄已經寫過（每次啟動一次）
    wait_fields_warned: bool,
    /// 認得的夥伴（#766）：存檔的視窗名單；重開後還沒接回來的夥伴，寄給它的信先留著、群組點名游標不前進
    known: super::known::Known,
    /// #767：查一個視窗程序是不是 ASN 開的、原本的權限（測試沒有這個）。查過的編號不重查
    pub window_probe: Option<Arc<dyn Fn(u32) -> (bool, Vec<String>) + Send + Sync>>,
    probed: HashMap<u32, (bool, Vec<String>)>,
    /// 這一次收發室跑著的期間看過的夥伴
    seen_run: HashSet<PartnerId>,
    /// 從名單消失的夥伴 → 第一次發現不見的時間；消失超過 FORGET_AFTER_MS 才把它的名字從 known 拿掉（見該常數）
    missing: HashMap<PartnerId, u64>,
    /// 收發室這次起來的時間（毫秒）：等夥伴接回來的寬限期從這裡算
    started_at: u64,
    /// 正在等接回的夥伴 → 先留著的信編號（每個夥伴最多 AWAIT_MAIL_MAX 封）
    awaiting: HashMap<PartnerId, HashSet<MailId>>,
    /// 已經告訴過寄件人「先留著」的（寄件人位址, 夥伴代號）：同一次重開每組只說一次。夥伴那一半記代號，改名、互換名字都跟著原本那一位
    awaiting_told: HashSet<(SenderKey, PartnerId)>,
    /// 先留著的信：編號 → 第一次被先留著的時間（毫秒），送出時在抬頭註明「原本幾點收到」
    await_first: HashMap<MailId, u64>,
    /// 走原文替換的編號 → 全文雜湊（收到 Sent 時核對已套用紀錄）
    exact_ids: HashMap<MailId, String>,
    /// 啟動自我測試通過了（見 core/selftest.rs；沒開旗標、沒通過、測不了都是 false）
    exact_verified: bool,
    /// 自我測試：背景執行緒交回的結果（取走就清空）、有沒有正在跑、下次最早什麼時候再跑、做法（測試時換成假的）
    selftest_slot: Arc<std::sync::Mutex<Option<(Option<String>, forward_selftest::Outcome)>>>,
    selftest_busy: bool,
    selftest_next_at: u64,
    selftest_src: selftest::SelftestFn,
    /// 已經因為「內文沒套用」重送過一次的編號
    not_applied_once: HashSet<MailId>,
    probing: bool,
    /// 留給只能自己收信視窗的信：編號 → 第一次看到的時間（後台寄出時間優先），超過 AWAIT_GRACE_MS 就退回
    self_pull_first: HashMap<MailId, u64>,
    /// 已經告訴寄件人「對方要自己收信」的（寄件人位址, 收件夥伴代號）：每組只說一次
    self_pull_told: HashSet<(SenderKey, PartnerId)>,
    /// 等回覆的信只有收件名、名單上同名好幾位所以沒綁代號：已經記過 log 的信編號（每封只記一次）
    unbound_told: HashSet<MailId>,
    /// #2475：上一輪每個 Claude 視窗（程序編號＋建立時間）的名字，下一輪重掃正本時比對有沒有改名（見 core/rename.rs）
    rename_prev: Vec<rename::Seen>,
    /// 改名被擋下、已經告訴過本人的：哪位夥伴 → 講過的（舊名, 新名），同一組只說一次
    rename_told: HashMap<name_notice::ToldKey, (String, String)>,
    /// 夥伴改名後同步終端對照表的出口（正式＝launch::term::relabel_partner；測試換成會記錄的假函式）
    relabel: Arc<dyn Fn(&str, &str) -> crate::launch::term::Relabel + Send + Sync>,
    /// #2498：開著時被改成不合 ASN 命名規則的名字，已經講過的：哪位夥伴 → 原名；視窗不在了或名字改好才忘掉
    name_rule_told: HashMap<name_notice::ToldKey, String>,
    /// #2498：終端清單沒跟上改名（被拒）、已經講過的：哪位夥伴 → （舊名, 新名）
    relabel_told: HashMap<name_notice::ToldKey, (String, String)>,
    /// #2479：上次交給終端服務認列的那一份、時間、當時對照表的列
    terms_noted: (Vec<crate::launch::term::term_ident::TermSeen>, u64, u64),
    /// 把認到的代號記到終端對照表（正式＝全域終端服務；測試換成假的）
    term_noter: term_note::TermNoter,
    /// 終端對照表現在有哪些列（正式＝全域終端服務；測試換成假的）
    term_layout: term_note::TermLayout,
    owner_typer: typed_mail::OwnerTyper,
    typed_book: Arc<typed_mail::TypedBook>,
    owner_submit: typed_mail::SubmitState,
}

/// 自動回信模式：交辦後這段時間內，就算 worker 這一輪的結果已回來，仍視為忙碌（它可能正接著處理排隊中的下一則）
const RESPOND_BUSY_GRACE_MS: u64 = 120_000;

/// 群組發言失敗的白話原因（#1135）：只放固定分類，不放後台原文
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
            assert_eq!(Core::short_fail_reason(why), "額度用完了（API 402）", "{why}");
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
            assert_eq!(Core::short_fail_reason(why), why, "{why}");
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
