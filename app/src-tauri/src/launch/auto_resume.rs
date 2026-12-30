//! 電腦重開後自動接回夥伴（#767）。
//! 只在「真的換了一次開機」才接：存檔（known-partners.json，與 #766 共用）記的開機時間和現在不同，而且不是使用者自己結束 ASN 的。
//! 只接 ASN 開的 Claude 視窗，用原本的對話編號與原本的權限旗標；一次一個，等它出現在 session 檔才開下一個。
//! 這裡不代答任何提示：停在信任、略過權限警告、權限框的視窗不會產生 session 檔，算失敗，視窗留著給本人處理；
//! 信的部分照 #766：接不回來的夥伴，信留著等到 12 小時。
//! 未登入就全部停下，等重新登入再接（同樣的權杖開再多視窗也只會失敗）；空記憶體低於 3 GB 暫停。整個流程最多 12 小時。
//! 結果寫進狀態檔給畫面顯示「已自動接回 N 位」與接不回來的名字，不含對話內容。
use super::mux_watch::Member;
use crate::bridge::known::{same_boot, KnownEntry};
use crate::partner::id::{PartnerId, SessionId};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

mod perm;
pub(crate) use perm::{with_recorded_perm, PERM_UNREAD};
pub mod pending;
mod pi_side;
use pi_side::{is_pi, resumable};
mod reason;
mod codex;
pub use reason::{reason_kind, reason_kinds};

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
/// 這段對話已經有活著的 Claude 視窗在用（共用判斷見 live_process::session_holders）：不再開第二個。
/// 只認對話編號，不認名字：同名的另一位夥伴（另一段對話）開著，不代表這一位已經開著——
/// 名字被占用的情形由開窗前的撞名檢查（`resume_name::ensure_name_free`，`start_resumed_window` 內）擋下並講白話原因
pub(crate) fn already_live(os: &dyn super::switch::Os, sessions: &[Value], session: &str) -> bool {
    !super::live_process::session_holders(os, &os.processes(), sessions, session, None).is_empty()
}

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn already_live_for(os: &dyn super::switch::Os, sessions: &[Value], session: &str, id: Option<&PartnerId>, partner_alive: &dyn Fn(&PartnerId) -> bool) -> bool {
    id.is_some_and(partner_alive) || already_live(os, sessions, session)
}

/// 接回結果，畫面讀（在資料資料夾）
pub const STATUS_FILE: &str = "auto-resume.json";
/// 使用者自己結束 ASN 時留的記號（在機器資料夾）：之後才重開機，就不知道視窗還是不是開著，不接回
const QUIT_MARK: &str = "auto-resume-skip";
const LIMIT_MS: u64 = 12 * 3_600_000;
/// 開視窗後最多等多久要看到 session 檔
const APPEAR_WAIT_MS: u64 = 90_000;
const APPEAR_POLL_MS: u64 = 2_000;
const GAP_MS: u64 = 5_000;
const MEMORY_POLL_MS: u64 = 30_000;
const LOGIN_POLL_MS: u64 = 60_000;
/// 開機後先等一下，讓收發室與桌面先起來
const START_DELAY_MS: u64 = 15_000;
/// 一次最多接回幾位；多的算失敗並列出來，不無聲略過
const MAX_ENTRIES: usize = 30;
/// 只認這些權限模式。存檔裡其他的值一律不帶進啟動參數
const PERMISSION_MODES: [&str; 7] = ["acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "manual", "plan"];
const BYPASS_FLAG: &str = "--dangerously-skip-permissions";
const ALLOW_BYPASS_FLAG: &str = "--allow-dangerously-skip-permissions";
const MODE_FLAG: &str = "--permission-mode";

const TOO_MANY: &str = "一次要接回的夥伴太多，這位請手動喚醒";
const NOT_SEEN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面，請到它的視窗看一下";
const NOT_SEEN_SHOWN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面。它原本是隱藏的，已經把它的視窗顯示出來，請到它的視窗看一下";
const NOT_SEEN_HIDDEN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面，而且它是隱藏的，沒能自動顯示。請在夥伴名單打開它，按「終端」；名單沒有它的話，請重開 ASN，或關掉它再手動喚醒";
const NO_SESSION: &str = "沒有記到原本的對話，請手動喚醒";
const BAD_NAME: &str = super::resume_name::CLOSED_NAME_RULE_TEXT;
const NO_LOGIN: &str = "12 小時內沒有重新登入 Claude，沒有接回";
const NO_MEMORY: &str = "12 小時內空記憶體一直不夠，沒有接回";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Failed {
    pub name: String,
    pub reason: String,
}

/// 沒有重開、但也不算失敗的夥伴（名字在接回名單之外，畫面不能把它們當成「不在記錄裡」）
const SKIP_OPEN: &str = "已經開著";
const SKIP_OPENING: &str = "正在由別的地方開";
/// 本人封存的夥伴不接回（`crash_entries` 在名單裡就排掉了，由呼叫端用 `archived_skips` 記下）
const SKIP_ARCHIVED: &str = "本人封存";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Skipped {
    pub name: String,
    pub reason: String,
}

/// 名單裡被本人封存而排掉的夥伴（照代號認），記成「沒有重開」的名字（只含名單裡真的有的）
pub fn archived_skips(members: &[Member], archived: &std::collections::HashSet<PartnerId>) -> Vec<Skipped> {
    members.iter().filter(|m| archived.contains(&m.id)).map(|m| Skipped { name: m.label.clone(), reason: SKIP_ARCHIVED.to_string() }).collect()
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Status {
    /// running／waiting_login／paused_memory／done
    pub state: &'static str,
    pub total: usize,
    pub resumed: Vec<String>,
    pub failed: Vec<Failed>,
    pub at: u64,
    /// 為什麼要接回：空＝重開機（原本的行為）；終端服務中斷（`mux_watch`）會寫原因，畫面跟著顯示
    #[serde(skip_serializing_if = "str::is_empty")]
    pub cause: &'static str,
    /// 接回了、但這幾位開在系統終端（原生主控台）而不是共用的終端服務裡：畫面要講明（#1867），原因只進 ui.log
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub native: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")] pub reset: Vec<String>,
    /// 沒有重開的夥伴（已經開著、別條路正在開、本人封存）：不是失敗，也不是接回，名字記下來讓畫面算進已知名單。舊結果檔沒有這欄
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<Skipped>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Login {
    In,
    Out,
    /// 問不出來：不擋（接回失敗時一樣會列出來）
    Unknown,
}

/// 外面的世界（測試換成假的）
pub trait Deps {
    fn now(&self) -> u64;
    fn sleep(&self, ms: u64);
    fn free_bytes(&self) -> Option<u64>;
    fn login(&self) -> Login;
    /// 這一位的那段對話已經有活著的視窗（只看對話編號，不看名字）
    fn live(&self, entry: &KnownEntry) -> bool;
    fn launch(&self, entry: &KnownEntry) -> Result<(), String>;
    /// 剛開出來的這位是不是退回系統終端（原生主控台）開的。預設不是
    fn opened_native(&self, _entry: &KnownEntry) -> bool {
        false
    }
    fn opened_reset(&self, _entry: &KnownEntry) -> bool { false }
    /// 開了卻一直沒上線：解除「正在開」的登記（見 opening.rs），本人之後手動喚醒才不會被擋。預設什麼都不做
    fn unclaim(&self, _entry: &KnownEntry) {}
    /// 沒看到上線，但命令列接續這段對話的程序還活著（還在啟動）：不解除登記，讓它自然到期。預設沒有
    fn still_starting(&self, _entry: &KnownEntry) -> bool {
        false
    }
    /// 開出來的視窗上線了（有活著的、同一段對話的 session 檔）
    fn appeared(&self, entry: &KnownEntry) -> bool;
    /// 這一輪接回的原因（寫進結果給畫面顯示）。預設空＝重開機
    fn cause(&self) -> &'static str {
        ""
    }
    /// 接回名單之外、事先就排掉的夥伴（例如本人封存的），寫進結果的 skipped。預設沒有
    fn skipped_before(&self) -> Vec<Skipped> {
        Vec::new()
    }
    /// 接回失敗、視窗又是隱藏的：把它顯示出來讓本人看得到（回有沒有成功）。只有隱藏的視窗才會被呼叫
    fn reveal(&self, entry: &KnownEntry) -> bool;
    fn report(&self, status: &Status);
    fn began_at(&self) -> Option<u64> {
        None
    }
    fn finished(&self, _entry: &KnownEntry) {}
    fn archived_now(&self, _entry: &KnownEntry) -> bool { false }
}

pub fn pick(entries: Vec<KnownEntry>, saved_boot: Option<u64>, boot: Option<u64>, enabled: bool, user_quit: bool, archived: &std::collections::HashSet<PartnerId>) -> Vec<KnownEntry> {
    let (Some(saved), Some(boot)) = (saved_boot, boot) else { return Vec::new() };
    if !enabled || user_quit || same_boot(saved, boot) {
        return Vec::new();
    }
    eligible(entries, archived)
}

fn eligible(entries: Vec<KnownEntry>, archived: &std::collections::HashSet<PartnerId>) -> Vec<KnownEntry> {
    let opened: Vec<KnownEntry> = entries.into_iter().filter(|e| e.facts.asn_opened && (resumable(&e.engine) || codex::back(e))).collect();
    latest_per_session(opened).into_iter().filter(|e| !e.id.as_ref().is_some_and(|id| archived.contains(id))).collect()
}

pub fn run(entries: Vec<KnownEntry>, deps: &dyn Deps) -> Status {
    let entries = codex::without_login_first(entries);
    let started = deps.began_at().unwrap_or_else(|| deps.now());
    let deadline = started + LIMIT_MS;
    let mut st = Status { state: "running", total: entries.len(), resumed: Vec::new(), failed: Vec::new(), at: started, cause: deps.cause(), native: Vec::new(), reset: Vec::new(), skipped: deps.skipped_before() };
    let push = |st: &Status, state: &'static str| {
        let mut s = st.clone();
        s.state = state;
        s.at = deps.now();
        deps.report(&s);
    };
    push(&st, "running");
    for (i, e) in entries.iter().enumerate() {
        if i > 0 {
            deps.finished(&entries[i - 1]);
        }
        let mut fail = |st: &mut Status, why: String| st.failed.push(Failed { name: e.name.clone(), reason: why });
        if !resumable(&e.engine) && !codex::back(e) {
            fail(&mut st, crate::i18n::text("zh-Hant", "partner.resume_by_hand", &[]));
            continue;
        }
        if i >= MAX_ENTRIES {
            fail(&mut st, TOO_MANY.to_string());
            continue;
        }
        if !crate::bridge::roster::valid_sid(&e.facts.session) {
            fail(&mut st, NO_SESSION.to_string());
            continue;
        }
        if !crate::bridge::name_gate::is_compliant(&e.name) {
            fail(&mut st, BAD_NAME.to_string());
            continue;
        }
        let mut gave_up = None;
        loop {
            if e.engine == "claude" && deps.login() == Login::Out {
                if deps.now() >= deadline {
                    gave_up = Some(NO_LOGIN);
                    break;
                }
                push(&st, "waiting_login");
                deps.sleep(LOGIN_POLL_MS);
                continue;
            }
            if deps.free_bytes().is_some_and(|b| b < super::screen_watch::PAUSE_BELOW_BYTES) {
                if deps.now() >= deadline {
                    gave_up = Some(NO_MEMORY);
                    break;
                }
                push(&st, "paused_memory");
                deps.sleep(MEMORY_POLL_MS);
                continue;
            }
            break;
        }
        if let Some(why) = gave_up {
            fail(&mut st, why.to_string());
            continue;
        }
        push(&st, "running");
        let skip = if deps.live(e) { Some(SKIP_OPEN) } else if deps.archived_now(e) { Some(SKIP_ARCHIVED) } else { None };
        if let Some(why) = skip {
            st.total -= 1;
            st.skipped.push(Skipped { name: e.name.clone(), reason: why.to_string() });
            continue;
        }
        if let Err(why) = deps.launch(e) {
            // 別條路剛登記要開同一位（開機接回與終端服務中斷接回、本人喚醒撞在一起）：視窗已經在開，不重開也不算失敗
            if why == super::opening::BUSY {
                st.total -= 1;
                st.skipped.push(Skipped { name: e.name.clone(), reason: SKIP_OPENING.to_string() });
                continue;
            }
            fail(&mut st, format!("開不起來：{why}"));
            continue;
        }
        let until = deps.now() + APPEAR_WAIT_MS;
        let mut up = deps.appeared(e);
        while !up && deps.now() < until {
            deps.sleep(APPEAR_POLL_MS);
            up = deps.appeared(e);
        }
        // 程序還活著＝只是啟動得慢：保留「正在開」登記，手動喚醒才不會再開第二個；程序也沒了才解除
        if !up && !deps.still_starting(e) {
            deps.unclaim(e);
        }
        if up {
            st.resumed.push(e.name.clone());
            // 開在系統終端（退回原生主控台）而不是共用的終端服務：畫面要講明，不能悄悄退回（#1867）
            if deps.opened_native(e) {
                st.native.push(e.name.clone());
            }
            if deps.opened_reset(e) { st.reset.push(e.name.clone()); }
        } else if e.facts.hidden {
            // 隱藏視窗停在確認畫面：本人看不到框，只能靠我們把它顯示出來
            let shown = deps.reveal(e);
            fail(&mut st, (if shown { NOT_SEEN_SHOWN } else { NOT_SEEN_HIDDEN }).to_string());
        } else {
            fail(&mut st, if is_pi(e) { pi_side::not_seen() } else { NOT_SEEN.to_string() });
        }
        push(&st, "running");
        if i + 1 < entries.len() {
            deps.sleep(GAP_MS);
        }
    }
    if let Some(last) = entries.last() {
        deps.finished(last);
    }
    st.state = "done";
    st.at = deps.now();
    deps.report(&st);
    st
}

/// 同一時間只讓一條接回在跑（重開機的 #788 與終端服務中斷各有一條）：後面的等前面的做完，再看到視窗已經開著就不重開，不會開出重複視窗
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
static RESUME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn resume_lock() -> std::sync::MutexGuard<'static, ()> {
    RESUME_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// 終端服務中斷時要接回的名單，照夥伴代號挑（#2479）：存檔（known-partners.json）裡這一位的列有對話編號與資料夾就照它接；
/// 沒有記到（或不是 Claude 視窗）就放一列沒有對話編號的，讓 `run` 把它列進「沒有接回」並寫原因，不無聲略過。
/// 監看名單帶的名字只給補的那種列用；存檔有的列用存檔的名字開視窗與寫紀錄。
/// 這條路的對象是 ASN 自己開在共用 mux 裡的夥伴，不看存檔裡「ASN 開的」那一欄
/// 本人封存的夥伴（`archived`，存檔記的代號）不接回，和重開機的 `pick` 一樣
pub fn crash_entries(members: &[Member], known: Vec<KnownEntry>, archived: &std::collections::HashSet<PartnerId>) -> Vec<KnownEntry> {
    // #2475：存檔裡同一段對話有好幾列時一律以最新那一列為準（重開用的 -n 是現名），解出同一位的只接一次；
    // 不同的列（例如手開的視窗接了同一段對話）各管各的
    let mut taken = std::collections::HashSet::new();
    members
        .iter()
        .filter(|m| !archived.contains(&m.id))
        .filter_map(|m| {
            let found = known.iter().find(|e| e.id.as_ref() == Some(&m.id) && (resumable(&e.engine) || codex::back(e))).map(|e| newest_row_of_session(&known, e));
            let row = found.unwrap_or_else(|| KnownEntry {
                id: Some(m.id.clone()),
                name: m.label.clone(),
                engine: "claude".into(),
                facts: crate::bridge::known::WindowFacts { session: String::new(), cwd: String::new(), asn_opened: true, perm: Vec::new(), hidden: false },
                seen: 0,
            });
            // 最新那一列是另一位而且被封存：整段對話不接
            let sealed = row.id.as_ref().is_some_and(|id| archived.contains(id));
            (!sealed && taken.insert(row.id.clone())).then_some(row)
        })
        .collect()
}

/// 存檔裡跟這一列同一段對話（對話編號相同、不是空的）的列之中，最後看到的時間最晚的那一列（時間相同取排在前面的）；
/// 沒有對話編號就是它自己
fn newest_row_of_session(known: &[KnownEntry], e: &KnownEntry) -> KnownEntry {
    // 只在「ASN 開的」列之間比：手開的視窗接了同一段對話，不能搶走 ASN 開的那一列（也不能被拿來決定名字）；時間相同保留自己
    if e.facts.session.is_empty() || !e.facts.asn_opened {
        return e.clone();
    }
    let mut best = e;
    for k in known.iter().filter(|k| k.engine == e.engine && k.facts.session == e.facts.session && k.facts.asn_opened) {
        if k.seen > best.seen {
            best = k;
        }
    }
    best.clone()
}

/// 同一段對話在存檔裡有好幾列（不同代號接過同一段對話，#2475）：只留最新（最後看到的時間最晚）那一列，其餘拿掉；
/// 沒有對話編號的各自獨立。順序照原本
pub fn latest_per_session(entries: Vec<KnownEntry>) -> Vec<KnownEntry> {
    let keep: Vec<bool> = entries.iter().map(|e| e.facts.session.is_empty() || newest_row_of_session(&entries, e).id == e.id).collect();
    entries.into_iter().zip(keep).filter_map(|(e, k)| k.then_some(e)).collect()
}

/// 為什麼接回：寫進結果的原因文字，以及接回做完要不要另外排「終端服務中斷」的結果通知
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResumeWhy {
    pub cause: &'static str,
    pub notice: bool,
    pub reboot: bool,
}

/// 終端服務自己中斷（`mux_watch` 的事故）：原因「共用的終端服務中斷了」，做完排結果通知
pub const WHY_CRASH: ResumeWhy = ResumeWhy { cause: super::mux_watch::CAUSE, notice: true, reboot: false };
/// 使用者在工作管理員按了「重啟終端服務」：原因寫「重啟」，不排「中斷」的通知（本人知道）；
/// 也不經 `mux_watch` 的事故判斷，所以不計入十分鐘冷卻
pub const WHY_RESTART: ResumeWhy = ResumeWhy { cause: "重啟", notice: false, reboot: false };
pub const WHY_BOOT: ResumeWhy = ResumeWhy { cause: "", notice: true, reboot: true };

/// 終端服務中斷之後（`mux_watch` 呼叫）：`resume` 為真就照 #788 的做法把這些夥伴接回；
/// 為假（十分鐘內又中斷）只把名字與原因寫進結果給畫面，不接回
#[cfg(term_host)]
pub fn after_mux_crash(work_dir: &Path, data_dir: &Path, members: &[Member], resume: bool, log: &dyn Fn(&str)) {
    after_mux(work_dir, data_dir, members, resume, WHY_CRASH, log)
}

/// 使用者重啟終端服務之後（工作管理員）：把重啟前的夥伴接回，原因寫「重啟」、不計冷卻
#[cfg(feature = "gui")]
pub fn after_mux_restart(work_dir: &Path, data_dir: &Path, members: &[Member]) {
    after_mux(work_dir, data_dir, members, true, WHY_RESTART, &*super::mux_watch::ui_log_fn(work_dir))
}

#[cfg(term_host)]
fn after_mux(work_dir: &Path, data_dir: &Path, members: &[Member], resume: bool, why: ResumeWhy, log: &dyn Fn(&str)) {
    let now = crate::heartbeat::now_ms();
    let known = crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), now);
    let entries = crash_entries(members, known_entries(&known, data_dir, &claude_projects(), now), &known.archived_ids());
    let pre_skipped = archived_skips(members, &known.archived_ids());
    let deps = RealDeps { data_dir: data_dir.to_path_buf(), work_dir: work_dir.to_path_buf(), sessions: crate::claude_dirs::session_dirs(), launched: Default::default(), cause: why.cause, native: Default::default(), reset: Default::default(), pre_skipped, boot: None };
    resume_entries_why(work_dir, entries, resume, why, &deps, resume_lock, log);
}

/// 終端服務中斷的接回（原因與通知照舊）；本體見 [`resume_entries_why`]
#[cfg(term_host)]
pub fn resume_entries<G>(work_dir: &Path, entries: Vec<KnownEntry>, resume: bool, deps: &dyn Deps, lock: impl FnOnce() -> G, log: &dyn Fn(&str)) -> Status {
    resume_entries_why(work_dir, entries, resume, WHY_CRASH, deps, lock, log)
}

/// `after_mux_crash` 的本體（對外的動作都經 `deps`，測試用假的）：接回、寫紀錄、排「接回結果」通知（`why.notice` 為真才排）。
/// `lock` 取同一時間只讓一條接回在跑的鎖（回的東西活著期間持鎖）
#[cfg(term_host)]
pub fn resume_entries_why<G>(work_dir: &Path, entries: Vec<KnownEntry>, resume: bool, why: ResumeWhy, deps: &dyn Deps, lock: impl FnOnce() -> G, log: &dyn Fn(&str)) -> Status {
    let now = deps.now();
    if !resume {
        let failed = entries.iter().map(|e| Failed { name: e.name.clone(), reason: super::mux_watch::COOLDOWN_REASON.to_string() }).collect();
        let st = Status { state: "done", total: entries.len(), resumed: Vec::new(), failed, at: now, cause: why.cause, native: Vec::new(), reset: Vec::new(), skipped: deps.skipped_before() };
        deps.report(&st);
        return st;
    }
    let broke = entries.len();
    let st = {
        let _one = lock();
        run(entries, deps)
    };
    let tag = if why.reboot { "auto-resume" } else { "mux-resume" };
    log(&format!("{tag} total={} resumed={} failed={}", st.total, st.resumed.len(), st.failed.len()));
    // 沒接回來的原因是技術細節，只進紀錄；通知與畫面只講名字
    for f in &st.failed {
        log(&format!("{tag} 沒接回：{}（{}）", f.name, f.reason));
    }
    // 接回做完了：斷了幾位、接回幾位、誰沒接回，排一則通知（只有「真的接回過」的那一次；十分鐘內第二次本來就只通知）
    let failed: Vec<String> = st.failed.iter().map(|f| f.name.clone()).collect();
    if why.notice && why.reboot {
        let reasons = reason_kinds(&st.failed);
        super::mux_round::queue_reboot_notice(work_dir, &st.resumed, &failed, &reasons, st.at, &st.reset);
    } else if why.notice {
        super::mux_round::queue_resume_notice(work_dir, broke, &failed, st.at, &st.reset);
    }
    st
}

/// 從啟動參數取出權限旗標，只留認得的。接回時照這份，不看現在的 profile
pub fn perm_args_from_argv(argv: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut it = argv.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            BYPASS_FLAG | ALLOW_BYPASS_FLAG => out.push(a.clone()),
            MODE_FLAG => {
                if let Some(m) = it.next().filter(|m| PERMISSION_MODES.contains(&m.as_str())) {
                    out.extend([MODE_FLAG.to_string(), m.clone()]);
                }
            }
            _ => {
                if let Some(m) = a.strip_prefix("--permission-mode=").filter(|m| PERMISSION_MODES.contains(m)) {
                    out.extend([MODE_FLAG.to_string(), m.to_string()]);
                }
            }
        }
    }
    out
}

/// 程序的命令列（一整串）取權限旗標。這幾個旗標與值都沒有空白，所以切空白、去引號就夠
pub fn perm_args_from_cmdline(line: &str) -> Vec<String> {
    let argv: Vec<String> = line.split_whitespace().map(|a| a.trim_matches(['"', '\'']).to_string()).collect();
    perm_args_from_argv(&argv)
}

/// 接回用的參數：profile 的參數拿掉權限旗標，換上原本的（存檔再驗一次），最前面加 --resume。
/// 自訂的包裝指令、或 profile 自己指定了對話，這裡不猜，回錯
///
/// 名字（#2493）：`-n` 與 `--remote-control` 的值不直接用存檔名（`stored`，副本），一律問 `resume_name` 出口：
/// 對話有名字就拿掉 `-n`（接回帶 -n 會把對話改回舊名）、`--remote-control` 用現名。
/// `projects_root`＝None 用真實的 Claude 設定資料夾。回 (參數, 名字結果)：視窗標題、登記都要用名字結果的 `name`
pub fn resumed_args(command: &str, profile_args: &[String], session: &str, perm: &[String], projects_root: Option<&Path>, cwd: &str, stored: &str) -> Result<(Vec<String>, super::resume_name::ResumeName), String> {
    if !super::resume::is_claude_command(command) {
        return Err("啟動設定不是直接開 Claude，不能自動接回".to_string());
    }
    if !crate::bridge::roster::valid_sid(session) {
        return Err(NO_SESSION.to_string());
    }
    let rn = match projects_root {
        Some(root) => super::resume_name::resume_name(root, session, Some(cwd), stored),
        None => super::resume_name::resume_name_real(session, Some(cwd), stored),
    };
    // 要放進參數的名字一定要過規則；連存檔名都不合規則就不接回（白話原因，不放名字原文）
    if !crate::bridge::name_gate::is_compliant(&rn.name) {
        elog!("[接回] 存檔名不合規則，不接回：對話 {session}");
        return Err(super::resume_name::CLOSED_NAME_RULE_TEXT.to_string());
    }
    let kept = perm::strip_perm_flags(profile_args);
    if kept.iter().any(|a| matches!(a.as_str(), "--resume" | "-r" | "--continue" | "-c" | "--session-id" | "--fork-session") || a.starts_with("--resume=") || a.starts_with("--session-id=")) {
        return Err("啟動設定自己指定了對話，不能自動接回".to_string());
    }
    let projects: crate::claude_dirs::Dirs = projects_root.map(Into::into).unwrap_or_else(super::resume_name::projects_root_real);
    let flag = if super::resume::has_transcript(&projects, session, Some(cwd)) {
        "--resume"
    } else {
        super::resume::move_aside_empty_transcripts(&projects, session, Some(cwd))?;
        elog!("[接回] 這段對話還沒有對話紀錄，用同一個編號新開：對話 {session}");
        "--session-id"
    };
    let mut out = vec![flag.to_string(), session.to_string()];
    out.extend(super::resume_name::apply_to_args(&kept, &rn));
    super::remote_control::add_options(&mut out, perm_args_from_argv(perm));
    Ok((out, rn))
}

/// 第一個 Claude 視窗型 profile（claude 優先），與喚醒同樣的選法
pub fn claude_profile(cfg: &super::config::LaunchConfig) -> Option<String> {
    let mut ids: Vec<&String> = cfg.profiles.keys().collect();
    ids.sort_by(|a, b| (a.as_str() != "claude").cmp(&(b.as_str() != "claude")).then(a.cmp(b)));
    ids.into_iter().find(|id| {
        let p = &cfg.profiles[*id];
        p.mode == super::profiles::LaunchMode::Window && !p.disabled && (p.engine.is_empty() || p.engine == "claude")
    }).cloned()
}

/// 使用者自己結束 ASN：留記號
pub fn note_user_quit(work_dir: &Path) {
    // 還沒有節點金鑰時工作資料夾是空路徑（lib.rs 的 identity::resolve 失敗）：這時也沒有夥伴要接回，
    // 寫下去只會在目前目錄留一個小檔（#859）
    if work_dir.as_os_str().is_empty() {
        return;
    }
    let _ = crate::settings::atomic::write(&work_dir.join(QUIT_MARK), b"1", crate::settings::atomic::STATE);
}

/// 寫接回結果（正式的接回與測試共用同一條寫檔路徑）
pub fn write_status(data_dir: &Path, status: &Status) {
    if let Ok(text) = serde_json::to_string(status) {
        let _ = crate::settings::atomic::write(&data_dir.join(STATUS_FILE), text.as_bytes(), crate::settings::atomic::STATE);
    }
}

/// 畫面讀結果。沒有檔案或壞了回 null
pub fn read_status(data_dir: &Path) -> Value {
    std::fs::read_to_string(data_dir.join(STATUS_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)
}

/// 這次開機的時間（毫秒）。讀不到回 None，就不會自動接回
#[cfg(windows)]
pub fn boot_ms(now: u64) -> Option<u64> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
    }
    now.checked_sub(unsafe { GetTickCount64() })
}
#[cfg(target_os = "linux")]
pub fn boot_ms(_now: u64) -> Option<u64> {
    let text = std::fs::read_to_string("/proc/stat").ok()?;
    let secs: u64 = text.lines().find_map(|l| l.strip_prefix("btime "))?.trim().parse().ok()?;
    Some(secs * 1000)
}
#[cfg(not(any(windows, target_os = "linux")))]
pub fn boot_ms(_now: u64) -> Option<u64> {
    None
}

/// 這個視窗是不是 ASN 開的、原本的權限。只拿權限旗標，其他參數不留
#[cfg(term_host)]
pub fn probe_window(pid: u32) -> (bool, Vec<String>) {
    probe_with(&super::switch::RealOs, pid)
}

#[cfg(term_host)]
pub(crate) fn probe_with(os: &dyn super::switch::Os, pid: u32) -> (bool, Vec<String>) {
    let opened = super::switch::opened_by_asn(os, &os.processes(), pid);
    let perm = os.cmdline(pid).map(|l| perm_args_from_cmdline(&l)).unwrap_or_else(|| vec![PERM_UNREAD.into()]);
    (opened, perm)
}

#[cfg(term_host)]
struct RealDeps {
    data_dir: std::path::PathBuf,
    /// 橋工作資料夾：開機接回與開窗前的同名檢查，在名單顯示開關打開後要讀 known-partners.json 算活視窗的 ASN 用的名字（關著不讀）
    work_dir: std::path::PathBuf,
    sessions: crate::claude_dirs::Dirs,
    /// 接回時開出來的視窗（照對話編號記）：實際用的名字與程序編號，顯示隱藏視窗時要用
    launched: Launched,
    /// 接回的原因（重開機是空；終端服務中斷見 `mux_watch::CAUSE`）
    cause: &'static str,
    /// 退回系統終端（原生主控台）開出來的夥伴的對話編號（開窗後讀 `win_term::take_native_why`，同一個執行緒）
    native: std::sync::Mutex<std::collections::HashSet<SessionId>>,
    reset: reset_note::ResetSet,
    /// 名單之外事先排掉的夥伴（本人封存的），寫進結果的 skipped
    pre_skipped: Vec<Skipped>,
    boot: Option<BootRun>,
}

#[cfg(term_host)]
struct BootRun {
    started: u64,
    log: super::mux_watch::LogFn,
}

/// 接回時開出來的一個視窗
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
struct LaunchedWindow {
    /// 接回時實際用的名字（對話現名，#2493）：顯示視窗要用它，存檔名可能已經是舊的
    shown_as: String,
    pid: u32,
}

/// 接回時開出來的視窗，照對話編號記（同名的兩位夥伴不會互相蓋掉）
#[derive(Default)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) struct Launched(std::sync::Mutex<std::collections::HashMap<SessionId, LaunchedWindow>>);

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
impl Launched {
    fn record(&self, session: &str, shown_as: &str, pid: u32) {
        let (Ok(sid), Ok(mut m)) = (session.parse::<SessionId>(), self.0.lock()) else { return };
        m.insert(sid, LaunchedWindow { shown_as: shown_as.to_string(), pid });
    }

    /// 這位接回時實際用的名字；還沒開過就是存檔名
    fn shown_as(&self, e: &KnownEntry) -> String {
        let found = e.facts.session.parse::<SessionId>().ok().and_then(|sid| self.0.lock().ok().and_then(|m| m.get(&sid).map(|w| w.shown_as.clone())));
        found.unwrap_or_else(|| e.name.clone())
    }

    fn pid_of(&self, e: &KnownEntry) -> Option<u32> {
        let sid = e.facts.session.parse::<SessionId>().ok()?;
        self.0.lock().ok().and_then(|m| m.get(&sid).map(|w| w.pid))
    }
}

/// 開出來的視窗上線了：活著的視窗（`live`＝它們的對話編號）裡有同一段對話。
/// 接回後對話編號不變，所以只認編號：名字可能被改過、也可能和別段對話的視窗同名
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn appeared_in(live: &[String], session: &str) -> bool {
    !session.is_empty() && live.iter().any(|sid| sid == session)
}

/// 沒上線時解除「正在開」登記：登記時用的是這一位的代號（舊存檔的列沒有代號就只有對話編號），解除也要用同一個
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn release_for(e: &KnownEntry) {
    super::opening::release(&e.facts.session, super::opening::Opener::of(e.id.as_ref()));
}

#[cfg(term_host)]
impl Deps for RealDeps {
    fn archived_now(&self, e: &KnownEntry) -> bool { archive_wait::archived_now(self, e, &crate::bridge::known::archive_checked, &|| archive_wait::archived_in(&self.work_dir, self.now()), &|line| if let Some(b) = &self.boot { (b.log)(line) }) }
    fn now(&self) -> u64 {
        crate::heartbeat::now_ms()
    }
    fn sleep(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn free_bytes(&self) -> Option<u64> {
        super::term::free_memory_bytes()
    }
    fn login(&self) -> Login {
        use crate::agent_setup::claude_login::{login_state, LoginState, RealCapture};
        let Some(command) = super::config::load_launch_config().ok().and_then(|c| claude_profile(&c).and_then(|p| c.profiles.get(&p).map(|x| x.command.clone()))) else { return Login::Unknown };
        match login_state(Path::new(&super::config::expand_vars(&command, &super::config::child_env())), &RealCapture) {
            LoginState::In => Login::In,
            LoginState::Out => Login::Out,
            LoginState::Unknown(_) => Login::Unknown,
        }
    }
    fn live(&self, e: &KnownEntry) -> bool {
        if codex::back(e) {
            return codex::is_open(e);
        }
        if is_pi(e) {
            return e.id.as_ref().is_some_and(|id| super::term::global().is_some_and(|t| t.partner_alive(id))) || pi_side::Pi::real().live(e, self.now());
        }
        already_live_for(&super::switch::RealOs, &super::console::read_sessions(&self.sessions), &e.facts.session, e.id.as_ref(), &|id| super::term::global().is_some_and(|t| t.partner_alive(id)))
    }
    fn unclaim(&self, e: &KnownEntry) {
        release_for(e);
    }
    fn still_starting(&self, e: &KnownEntry) -> bool {
        if codex::back(e) {
            return crate::bridge::engines::codex_ops::window_of_session(&super::switch::RealOs, &e.facts.session).is_some();
        }
        if is_pi(e) {
            return pi_side::Pi::real().starting(e, self.launched.pid_of(e));
        }
        super::live_process::real_resumes(&e.facts.session)
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        let mut config = super::config::load_launch_config()?;
        super::remote_control::apply(&mut config, super::remote_control::pref_on(&self.data_dir));
        // 一般使用者從畫面選的資料夾記在本機同意清單（launch-prefs.json），不在 launcher.json；併進來才接得回來
        super::cwds::allow_consented(&mut config, &e.facts.cwd, &self.data_dir);
        super::win_term::clear_native_why();
        self.reset.begin();
        if codex::back(e) {
            let pid = codex::open(&config, e, &super::codex_open::desk::RealDesk)?;
            self.launched.record(&e.facts.session, &e.name, pid);
            self.note_native(e);
            return Ok(());
        }
        if is_pi(e) {
            if let Some(pid) = pi_side::Pi::real().launch(&config, e, self.now())? {
                self.launched.record(&e.facts.session, &e.name, pid);
            }
            self.note_native(e);
            return Ok(());
        }
        let (pid, used) = super::local::start_resumed_window(&config, &self.work_dir, e.id.as_ref(), &e.name, &e.facts.cwd, &e.facts.session, &e.facts.perm, e.facts.hidden)?;
        if used != e.name {
            elog!("[接回] 存檔名與實際用的名字不同：對話 {}、存檔名 {}、實際 {}", e.facts.session, e.name, used);
        }
        self.launched.record(&e.facts.session, &used, pid);
        self.reset.note(&e.facts.session);
        self.note_native(e);
        Ok(())
    }
    fn opened_native(&self, e: &KnownEntry) -> bool {
        let Ok(sid) = e.facts.session.parse::<SessionId>() else { return false };
        self.native.lock().is_ok_and(|mut n| n.remove(&sid))
    }
    fn opened_reset(&self, e: &KnownEntry) -> bool { self.reset.take(&e.facts.session) }
    fn cause(&self) -> &'static str {
        self.cause
    }
    fn skipped_before(&self) -> Vec<Skipped> {
        self.pre_skipped.clone()
    }
    fn reveal(&self, e: &KnownEntry) -> bool {
        super::console::show_partner_window(&e.engine, &self.launched.shown_as(e), self.launched.pid_of(e))
    }
    fn appeared(&self, e: &KnownEntry) -> bool {
        if codex::back(e) {
            return codex::is_open(e);
        }
        if is_pi(e) {
            return pi_side::Pi::real().online(e, self.now());
        }
        let live: Vec<String> = crate::bridge::roster::read_sessions_with(&self.sessions, crate::heartbeat::session_alive, 0, "").unwrap_or_default().into_iter().filter_map(|w| w.session_id).collect();
        appeared_in(&live, &e.facts.session)
    }
    fn report(&self, status: &Status) {
        write_status(&self.data_dir, status);
    }
    fn began_at(&self) -> Option<u64> {
        self.boot.as_ref().map(|b| b.started)
    }
    fn finished(&self, e: &KnownEntry) {
        if let Some(b) = &self.boot {
            pending::done(&self.work_dir, &e.facts.session, &*b.log);
        }
    }
}

pub(crate) fn known_entries(known: &crate::bridge::known::Known, data_dir: &Path, projects: impl Into<crate::claude_dirs::Dirs>, now: u64) -> Vec<KnownEntry> {
    codex::after_swap(data_dir, crate::bridge::handover_next::apply(data_dir, projects, known.entries(), now), now)
}

#[cfg(term_host)]
fn claude_projects() -> crate::claude_dirs::Dirs {
    crate::claude_dirs::project_dirs()
}

pub struct BootPlan {
    pub entries: Vec<KnownEntry>,
    pub started: u64,
    pub boot: u64,
}

pub fn boot_plan(entries: Vec<KnownEntry>, saved_boot: Option<u64>, boot: Option<u64>, enabled: bool, user_quit: bool, archived: &std::collections::HashSet<PartnerId>, pending: Option<&pending::Pending>, now: u64) -> Option<BootPlan> {
    if let Some(p) = pending {
        let rest: Vec<KnownEntry> = if enabled && !user_quit { eligible(entries, archived).into_iter().filter(|e| p.sessions.contains(&e.facts.session)).collect() } else { Vec::new() };
        return (!rest.is_empty()).then_some(BootPlan { entries: rest, started: p.started_at, boot: p.boot_ms });
    }
    let fresh = pick(entries, saved_boot, boot, enabled, user_quit, archived);
    (!fresh.is_empty()).then(|| BootPlan { entries: fresh, started: now, boot: boot.unwrap_or_default() })
}

#[cfg(term_host)]
pub fn prepare_boot(work_dir: &Path, data_dir: &Path, projects: impl Into<crate::claude_dirs::Dirs>, now: u64, boot: Option<u64>, log: &dyn Fn(&str)) -> Option<BootPlan> {
    let _ = std::fs::remove_file(data_dir.join(STATUS_FILE));
    let known = crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), now);
    let mark = work_dir.join(QUIT_MARK);
    let user_quit = mark.exists();
    let _ = std::fs::remove_file(&mark);
    let enabled = !crate::bridge::read_settings(data_dir).auto_resume_off;
    let pending = pending::load(work_dir, now, boot, LIMIT_MS, log);
    let plan = boot_plan(known_entries(&known, data_dir, projects, now), known.boot_ms(), boot, enabled, user_quit, &known.archived_ids(), pending.as_ref(), now);
    match &plan {
        None => pending::clear(work_dir, log),
        Some(p) if pending.is_none() => {
            let sessions = p.entries.iter().map(|e| e.facts.session.clone()).collect();
            pending::save(work_dir, &pending::Pending { boot_ms: p.boot, started_at: p.started, sessions }, log);
        }
        Some(_) => {}
    }
    plan
}

#[cfg(term_host)]
pub fn start(work_dir: &Path, data_dir: &Path, log: super::mux_watch::LogFn) {
    let now = crate::heartbeat::now_ms();
    let Some(plan) = prepare_boot(work_dir, data_dir, &claude_projects(), now, boot_ms(now), &*log) else { return };
    let deps = RealDeps { data_dir: data_dir.to_path_buf(), work_dir: work_dir.to_path_buf(), sessions: crate::claude_dirs::session_dirs(), launched: Default::default(), cause: "", native: Default::default(), reset: Default::default(), pre_skipped: Vec::new(), boot: Some(BootRun { started: plan.started, log: log.clone() }) };
    let work_dir = work_dir.to_path_buf();
    let spawned = std::thread::Builder::new().name("asn-auto-resume".into()).spawn(move || {
        deps.sleep(START_DELAY_MS);
        resume_entries_why(&work_dir, plan.entries, true, WHY_BOOT, &deps, resume_lock, &*log);
    });
    if let Err(e) = spawned {
        elog!("自動接回的背景工作開不了（不影響啟動）：{e}");
    }
}

#[cfg(any(term_host, test))]
mod archive_wait;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod codex_tests;
#[cfg(test)]
mod boot_tests;
#[cfg(test)]
mod key_tests;
#[cfg(test)]
mod dup_tests;
#[cfg(test)]
mod alias_name_tests;
#[cfg(test)]
mod log_tests;
#[cfg(test)]
mod partner_live_tests;
#[cfg(test)]
mod no_record_tests;
#[cfg(test)]
mod pi_run_tests;
mod reset_note;
#[cfg(test)]
mod reset_2498_tests;
