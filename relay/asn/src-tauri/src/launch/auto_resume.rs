//! 電腦重開後自動接回夥伴（#767）。
//! 只在「真的換了一次開機」才接：存檔（known-partners.json，與 #766 共用）記的開機時間和現在不同，而且不是使用者自己結束 ASN 的。
//! 只接 ASN 開的 Claude 視窗，用原本的對話編號與原本的權限旗標；一次一個，等它出現在 session 檔才開下一個。
//! 這裡不代答任何提示：停在信任、略過權限警告、權限框的視窗不會產生 session 檔，算失敗，視窗留著給本人處理；
//! 信的部分照 #766：接不回來的夥伴，信留著等到 12 小時。
//! 未登入就全部停下，等重新登入再接（同樣的權杖開再多視窗也只會失敗）；空記憶體低於 3 GB 暫停。整個流程最多 12 小時。
//! 結果寫進狀態檔給畫面顯示「已自動接回 N 位」與接不回來的名字，不含對話內容。
use super::mux_watch::Member;
use crate::bridge::known::{same_boot, KnownEntry};
use crate::partner::id::PartnerId;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
/// 同名視窗還活著，或這段對話已經有活著的 Claude 視窗在用（共用判斷見 live_process::session_holders）：都不再開第二個
pub(crate) fn already_live(os: &dyn super::switch::Os, sessions: &[Value], name_live: bool, session: &str) -> bool {
    name_live || !super::live_process::session_holders(os, &os.processes(), sessions, session, None).is_empty()
}

/// 同名視窗還活著（#2498 Q4）：活視窗 `live`（現名，對話編號）裡，現名與 `name` 是同一個名字就算；
/// 名單顯示開關打開時（`show_effective`），再把「ASN 用的名字」也算進去：視窗現名不合規則時 ASN 沿用最後合規名，
/// 那個名字在名單上就是它，接回一位同名的夥伴會開出兩個 ASN 用的名字相同的視窗。
/// ASN 用的名字的算法與 `Core` 一致（`name_gate::effective`，最後合規名問 `last_good`＝`Known::last_good_for`，冷啟動時兩邊同一個來源）。
/// 同一段對話（`session`）自己的視窗不用 ASN 用的名字比（本來就由對話編號的判斷擋下）；沒有對話編號、沒有記錄時只用現名。
/// 開關關著時完全不查 `last_good`，行為與只比現名相同。比名字一律用 `name_gate::same_name`
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn name_live_in(live: &[(String, Option<String>)], name: &str, session: &str, show_effective: bool, last_good: impl Fn(&str) -> Option<String>) -> bool {
    use crate::bridge::name_gate::same_name;
    // 現名同名：不論是不是同一段對話都算（既有規則）
    if live.iter().any(|(raw, _)| same_name(raw, name)) {
        return true;
    }
    // ASN 用的名字：與開窗前的撞名檢查共用同一個換算（resume_name::live_seen_as），只看別段對話的視窗
    let others: Vec<(String, Option<String>)> = live.iter().filter(|(_, sid)| sid.as_deref() != Some(session)).cloned().collect();
    super::resume_name::live_seen_as(others, name, show_effective, last_good).iter().any(|(n, _)| n == name)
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

const PI_MANUAL: &str = "pi 視窗還不會自動接回，請手動喚醒";
const TOO_MANY: &str = "一次要接回的夥伴太多，這位請手動喚醒";
const NOT_SEEN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面，請到它的視窗看一下";
/// 原本是隱藏的視窗停在確認畫面：本人看不到、到不了它，所以接回失敗時把它顯示出來（和名單的「前台」同一條）
const NOT_SEEN_SHOWN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面。它原本是隱藏的，已經把它的視窗顯示出來，請到它的視窗看一下";
const NOT_SEEN_HIDDEN: &str = "視窗開了，但一直沒看到它上線，可能停在確認畫面，而且它是隱藏的，沒能自動顯示。請在夥伴名單按它的「前台」；名單沒有它的話，請重開 ASN，或關掉它再手動喚醒";
const NO_SESSION: &str = "沒有記到原本的對話編號，請手動喚醒";
/// 名字不合規則、視窗又已經關了：接回維持拒絕，但要講使用者能做的事（#2498 Q1；與手機喚醒同一句）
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
    /// 同名或同一段對話已經有活著的視窗
    fn live(&self, name: &str, session: &str) -> bool;
    fn launch(&self, entry: &KnownEntry) -> Result<(), String>;
    /// 剛開出來的這位是不是退回系統終端（原生主控台）開的。預設不是
    fn opened_native(&self, _name: &str) -> bool {
        false
    }
    /// 開了卻一直沒上線：解除「正在開」的登記（見 opening.rs），本人之後手動喚醒才不會被擋。預設什麼都不做
    fn unclaim(&self, _entry: &KnownEntry) {}
    /// 沒看到上線，但命令列接續這段對話的程序還活著（還在啟動）：不解除登記，讓它自然到期。預設沒有
    fn still_starting(&self, _entry: &KnownEntry) -> bool {
        false
    }
    /// 開出來的視窗上線了（有活著的同名 session 檔）
    fn appeared(&self, name: &str) -> bool;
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
}

/// 要不要接、接哪些。`boot`＝現在這次開機的時間（讀不到不接）；`saved_boot`＝存檔記的（舊檔沒有，不接：不知道是不是換了開機）
///
/// `archived`＝存檔記的「已封存」夥伴代號：封存的視窗不接回。本人關掉的視窗在關的時候就已經從存檔拿掉，所以不會在 entries 裡。
/// 開機當下還沒連上後台，封存名單只有存檔裡上次記下的；之後才封存的（別台操作、還沒同步到）追不到，這時以存檔為準
pub fn pick(entries: Vec<KnownEntry>, saved_boot: Option<u64>, boot: Option<u64>, enabled: bool, user_quit: bool, archived: &std::collections::HashSet<PartnerId>) -> Vec<KnownEntry> {
    let (Some(saved), Some(boot)) = (saved_boot, boot) else { return Vec::new() };
    if !enabled || user_quit || same_boot(saved, boot) {
        return Vec::new();
    }
    // #2475：同一段對話只留最新那一列，重開用的名字（-n）才是現名
    // 先篩「ASN 開的」再去重（手開的視窗不參與），封存仍在去重之後篩
    let opened: Vec<KnownEntry> = entries.into_iter().filter(|e| e.facts.asn_opened && (e.engine == "claude" || e.engine == "pi")).collect();
    latest_per_session(opened).into_iter().filter(|e| !e.id.as_ref().is_some_and(|id| archived.contains(id))).collect()
}

/// 依序接回。一位失敗不擋下一位；未登入與記憶體不足是全體都要等
pub fn run(entries: Vec<KnownEntry>, deps: &dyn Deps) -> Status {
    let started = deps.now();
    let deadline = started + LIMIT_MS;
    let mut st = Status { state: "running", total: entries.len(), resumed: Vec::new(), failed: Vec::new(), at: started, cause: deps.cause(), native: Vec::new(), skipped: deps.skipped_before() };
    let push = |st: &Status, state: &'static str| {
        let mut s = st.clone();
        s.state = state;
        s.at = deps.now();
        deps.report(&s);
    };
    push(&st, "running");
    for (i, e) in entries.iter().enumerate() {
        let mut fail = |st: &mut Status, why: String| st.failed.push(Failed { name: e.name.clone(), reason: why });
        if e.engine != "claude" {
            fail(&mut st, PI_MANUAL.to_string());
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
        // 全體要等的兩件事。等過之後另一件可能又變了，所以一起重查，兩件都過才開
        let mut gave_up = None;
        loop {
            if deps.login() == Login::Out {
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
        // 已經開著（本人先按了接回、或別的路徑開的）：不重開，也不算自動接回
        if deps.live(&e.name, &e.facts.session) {
            st.total -= 1;
            st.skipped.push(Skipped { name: e.name.clone(), reason: SKIP_OPEN.to_string() });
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
        let mut up = deps.appeared(&e.name);
        while !up && deps.now() < until {
            deps.sleep(APPEAR_POLL_MS);
            up = deps.appeared(&e.name);
        }
        // 程序還活著＝只是啟動得慢：保留「正在開」登記，手動喚醒才不會再開第二個；程序也沒了才解除
        if !up && !deps.still_starting(e) {
            deps.unclaim(e);
        }
        if up {
            st.resumed.push(e.name.clone());
            // 開在系統終端（退回原生主控台）而不是共用的終端服務：畫面要講明，不能悄悄退回（#1867）
            if deps.opened_native(&e.name) {
                st.native.push(e.name.clone());
            }
        } else if e.facts.hidden {
            // 隱藏視窗停在確認畫面：本人看不到框，只能靠我們把它顯示出來
            let shown = deps.reveal(e);
            fail(&mut st, (if shown { NOT_SEEN_SHOWN } else { NOT_SEEN_HIDDEN }).to_string());
        } else {
            fail(&mut st, NOT_SEEN.to_string());
        }
        push(&st, "running");
        if i + 1 < entries.len() {
            deps.sleep(GAP_MS);
        }
    }
    st.state = "done";
    st.at = deps.now();
    deps.report(&st);
    st
}

/// 同一時間只讓一條接回在跑（重開機的 #788 與終端服務中斷各有一條）：後面的等前面的做完，再看到視窗已經開著就不重開，不會開出重複視窗
#[cfg(feature = "gui")]
static RESUME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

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
            let found = known.iter().find(|e| e.id.as_ref() == Some(&m.id) && e.engine == "claude").map(|e| newest_row_of_session(&known, e));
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
}

/// 終端服務自己中斷（`mux_watch` 的事故）：原因「共用的終端服務中斷了」，做完排結果通知
pub const WHY_CRASH: ResumeWhy = ResumeWhy { cause: super::mux_watch::CAUSE, notice: true };
/// 使用者在工作管理員按了「重啟終端服務」：原因寫「重啟」，不排「中斷」的通知（本人知道）；
/// 也不經 `mux_watch` 的事故判斷，所以不計入十分鐘冷卻
pub const WHY_RESTART: ResumeWhy = ResumeWhy { cause: "重啟", notice: false };

/// 終端服務中斷之後（`mux_watch` 呼叫）：`resume` 為真就照 #788 的做法把這些夥伴接回；
/// 為假（十分鐘內又中斷）只把名字與原因寫進結果給畫面，不接回
#[cfg(feature = "gui")]
pub fn after_mux_crash(work_dir: &Path, data_dir: &Path, members: &[Member], resume: bool) {
    after_mux(work_dir, data_dir, members, resume, WHY_CRASH)
}

/// 使用者重啟終端服務之後（工作管理員）：把重啟前的夥伴接回，原因寫「重啟」、不計冷卻
#[cfg(feature = "gui")]
pub fn after_mux_restart(work_dir: &Path, data_dir: &Path, members: &[Member]) {
    after_mux(work_dir, data_dir, members, true, WHY_RESTART)
}

#[cfg(feature = "gui")]
fn after_mux(work_dir: &Path, data_dir: &Path, members: &[Member], resume: bool, why: ResumeWhy) {
    let now = crate::heartbeat::now_ms();
    let known = crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), now);
    let entries = crash_entries(members, known.entries(), &known.archived_ids());
    let pre_skipped = archived_skips(members, &known.archived_ids());
    let deps = RealDeps { data_dir: data_dir.to_path_buf(), work_dir: work_dir.to_path_buf(), sessions: crate::bridge::core::claude_sessions_dir(), opened: Default::default(), cause: why.cause, native: Default::default(), used: Default::default(), pre_skipped };
    resume_entries_why(work_dir, entries, resume, why, &deps, || RESUME_LOCK.lock().unwrap_or_else(|e| e.into_inner()));
}

/// 終端服務中斷的接回（原因與通知照舊）；本體見 [`resume_entries_why`]
#[cfg(feature = "gui")]
pub fn resume_entries<G>(work_dir: &Path, entries: Vec<KnownEntry>, resume: bool, deps: &dyn Deps, lock: impl FnOnce() -> G) -> Status {
    resume_entries_why(work_dir, entries, resume, WHY_CRASH, deps, lock)
}

/// `after_mux_crash` 的本體（對外的動作都經 `deps`，測試用假的）：接回、寫紀錄、排「接回結果」通知（`why.notice` 為真才排）。
/// `lock` 取同一時間只讓一條接回在跑的鎖（回的東西活著期間持鎖）
#[cfg(feature = "gui")]
pub fn resume_entries_why<G>(work_dir: &Path, entries: Vec<KnownEntry>, resume: bool, why: ResumeWhy, deps: &dyn Deps, lock: impl FnOnce() -> G) -> Status {
    let now = deps.now();
    if !resume {
        let failed = entries.iter().map(|e| Failed { name: e.name.clone(), reason: super::mux_watch::COOLDOWN_REASON.to_string() }).collect();
        let st = Status { state: "done", total: entries.len(), resumed: Vec::new(), failed, at: now, cause: why.cause, native: Vec::new(), skipped: deps.skipped_before() };
        deps.report(&st);
        return st;
    }
    let broke = entries.len();
    let st = {
        let _one = lock();
        run(entries, deps)
    };
    let line = format!("{} info [ASN] mux-resume total={} resumed={} failed={}", crate::quota_core::iso_secs(st.at as i64), st.total, st.resumed.len(), st.failed.len());
    // 沒接回來的原因是技術細節，只進紀錄；通知與畫面只講名字
    let mut lines = vec![line];
    lines.extend(st.failed.iter().map(|f| format!("{} info [ASN] mux-resume 沒接回：{}（{}）", crate::quota_core::iso_secs(st.at as i64), f.name, f.reason)));
    let _ = crate::ui_log::append(work_dir, &lines);
    // 接回做完了：斷了幾位、接回幾位、誰沒接回，排一則通知（只有「真的接回過」的那一次；十分鐘內第二次本來就只通知）
    let failed: Vec<String> = st.failed.iter().map(|f| f.name.clone()).collect();
    if why.notice {
        super::mux_round::queue_resume_notice(work_dir, broke, &failed, st.at);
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
    let mut kept: Vec<String> = Vec::new();
    let mut it = profile_args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            BYPASS_FLAG | ALLOW_BYPASS_FLAG => {}
            MODE_FLAG => {
                it.next();
            }
            "--resume" | "-r" | "--continue" | "-c" | "--session-id" | "--fork-session" => return Err("啟動設定自己指定了對話，不能自動接回".to_string()),
            _ if a.starts_with("--permission-mode=") => {}
            _ if a.starts_with("--resume=") || a.starts_with("--session-id=") => return Err("啟動設定自己指定了對話，不能自動接回".to_string()),
            _ => kept.push(a.clone()),
        }
    }
    let mut out = vec!["--resume".to_string(), session.to_string()];
    out.extend(super::resume_name::apply_to_args(&kept, &rn));
    out.extend(perm_args_from_argv(perm));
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
#[cfg(feature = "gui")]
pub fn probe_window(pid: u32) -> (bool, Vec<String>) {
    use super::switch::{opened_by_asn, Os, RealOs};
    let os = RealOs;
    let opened = opened_by_asn(&os, &os.processes(), pid);
    let perm = os.cmdline(pid).map(|l| perm_args_from_cmdline(&l)).unwrap_or_default();
    (opened, perm)
}

#[cfg(feature = "gui")]
struct RealDeps {
    data_dir: std::path::PathBuf,
    /// 橋工作資料夾：開機接回與開窗前的同名檢查，在名單顯示開關打開後要讀 known-partners.json 算活視窗的 ASN 用的名字（關著不讀）
    work_dir: std::path::PathBuf,
    sessions: std::path::PathBuf,
    /// 開出來的視窗的程序編號（名字 → pid），隱藏視窗沒上線時要靠它把視窗顯示出來
    opened: std::sync::Mutex<std::collections::HashMap<String, u32>>,
    /// 接回的原因（重開機是空；終端服務中斷見 `mux_watch::CAUSE`）
    cause: &'static str,
    /// 退回系統終端（原生主控台）開出來的夥伴名字（開窗後讀 `win_term::take_native_why`，同一個執行緒）
    native: std::sync::Mutex<std::collections::HashSet<String>>,
    /// 存檔名 → 接回時實際用的名字（對話現名，#2493）：等上線、顯示視窗都要用實際的名字，存檔名可能是舊的
    used: UsedNames,
    /// 名單之外事先排掉的夥伴（本人封存的），寫進結果的 skipped
    pre_skipped: Vec<Skipped>,
}

/// 存檔名 → (接回時實際用的名字, 對話編號)。等上線、解除「正在開」登記、顯示視窗都查這張，不用存檔裡可能已經舊了的名字
#[derive(Default)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) struct UsedNames(std::sync::Mutex<std::collections::HashMap<String, (String, String)>>);

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
impl UsedNames {
    pub(crate) fn record(&self, stored: &str, used: &str, session: &str) {
        if let Ok(mut m) = self.0.lock() {
            m.insert(stored.to_string(), (used.to_string(), session.to_string()));
        }
    }

    /// 這位接回時實際用的名字；還沒開過就是存檔名
    pub(crate) fn name_of(&self, stored: &str) -> String {
        self.0.lock().ok().and_then(|m| m.get(stored).map(|(n, _)| n.clone())).unwrap_or_else(|| stored.to_string())
    }

    fn session_of(&self, stored: &str) -> Option<String> {
        self.0.lock().ok().and_then(|m| m.get(stored).map(|(_, s)| s.clone()))
    }
}

/// 開出來的視窗上線了：活著的視窗裡有「實際用的名字」而且是同一段對話（接回後對話編號不變，只比名字會認到別段對話的同名視窗）
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn appeared_in(live: &[(String, Option<String>)], used: &UsedNames, stored: &str) -> bool {
    let (name, session) = (used.name_of(stored), used.session_of(stored));
    live.iter().any(|(n, sid)| match session.as_deref() {
        // 以對話編號為準，不要求名字相同（對話自己的名字不合規則時，程序記錄回報的是對話自己的名字）
        Some(s) => sid.as_deref() == Some(s),
        // 還沒記過對話編號（沒開過）：退回比名字
        None => *n == name,
    })
}

/// 沒上線時解除「正在開」登記：登記時用的是實際名字，解除也要用同一個
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn release_for(used: &UsedNames, e: &KnownEntry) {
    super::opening::release(&e.facts.session, &used.name_of(&e.name));
}

#[cfg(feature = "gui")]
impl RealDeps {
    /// 這位接回時實際用的名字；還沒開過就是存檔名
    fn used_name(&self, stored: &str) -> String {
        self.used.name_of(stored)
    }

    /// 同名視窗還活著（名字的判斷維持原樣，用心跳的存活規則）
    fn live_name(&self, name: &str, session: &str) -> bool {
        let live: Vec<(String, Option<String>)> = crate::bridge::roster::read_sessions_with(&self.sessions, crate::heartbeat::session_alive, 0, "").unwrap_or_default().into_iter().map(|w| (w.name, w.session_id)).collect();
        let show = crate::bridge::name_gate::display_effective();
        // 開關關著就不讀存檔；讀不到存檔（Known::load 回空）＝沒有記錄，只比現名
        let known = show.then(|| crate::bridge::known::Known::load(&self.work_dir.join(crate::bridge::known::KNOWN_FILE), crate::heartbeat::now_ms()));
        name_live_in(&live, name, session, show, |s| known.as_ref().and_then(|k| k.last_good_for(s)))
    }
}

#[cfg(feature = "gui")]
impl Deps for RealDeps {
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
    fn live(&self, name: &str, session: &str) -> bool {
        // 對話編號改用共用判斷（session 記錄＋命令列帶 --resume 的程序，手開、被改過名字的視窗也算）；名字維持原判斷
        already_live(&super::switch::RealOs, &super::console::read_sessions(&self.sessions), self.live_name(name, session), session)
    }
    fn unclaim(&self, e: &KnownEntry) {
        release_for(&self.used, e);
    }
    fn still_starting(&self, e: &KnownEntry) -> bool {
        super::live_process::real_resumes(&e.facts.session)
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        let mut config = super::config::load_launch_config()?;
        // 一般使用者從畫面選的資料夾記在本機同意清單（launch-prefs.json），不在 launcher.json；併進來才接得回來
        super::cwds::allow_consented(&mut config, &e.facts.cwd, &self.data_dir);
        super::win_term::clear_native_why();
        let (pid, used) = super::local::start_resumed_window(&config, &self.work_dir, &e.name, &e.facts.cwd, &e.facts.session, &e.facts.perm, e.facts.hidden)?;
        if used != e.name {
            // 存檔裡的名字還是舊的：視窗上線後橋會照現名登記進存檔（同一段對話以最新那列為準，#2475）；這裡不另寫存檔，免得和橋互蓋
            elog!("[接回] 存檔名與實際用的名字不同：對話 {}、存檔名 {}、實際 {}", e.facts.session, e.name, used);
        }
        self.used.record(&e.name, &used, &e.facts.session);
        if let Ok(mut m) = self.opened.lock() {
            m.insert(e.name.clone(), pid);
        }
        if super::win_term::take_native_why().is_some() {
            if let Ok(mut n) = self.native.lock() {
                n.insert(e.name.clone());
            }
        }
        Ok(())
    }
    fn opened_native(&self, name: &str) -> bool {
        self.native.lock().is_ok_and(|mut n| n.remove(name))
    }
    fn cause(&self) -> &'static str {
        self.cause
    }
    fn skipped_before(&self) -> Vec<Skipped> {
        self.pre_skipped.clone()
    }
    fn reveal(&self, e: &KnownEntry) -> bool {
        let pid = self.opened.lock().ok().and_then(|m| m.get(&e.name).copied());
        super::console::show_partner_window("claude", &self.used_name(&e.name), pid)
    }
    fn appeared(&self, name: &str) -> bool {
        let live: Vec<(String, Option<String>)> = crate::bridge::roster::read_sessions_with(&self.sessions, crate::heartbeat::session_alive, 0, "").unwrap_or_default().into_iter().map(|w| (w.name, w.session_id)).collect();
        appeared_in(&live, &self.used, name)
    }
    fn report(&self, status: &Status) {
        write_status(&self.data_dir, status);
    }
}

/// 開機時呼叫：現在就看存檔（內建橋之後會更新開機時間），要接回才開背景工作。ASN 沒有使用者資料夾之類的錯誤一律當不接
#[cfg(feature = "gui")]
pub fn start(work_dir: &Path, data_dir: &Path) {
    let now = crate::heartbeat::now_ms();
    // 上一次開機的結果不留：不然每次開 ASN 都會再跳一次
    let _ = std::fs::remove_file(data_dir.join(STATUS_FILE));
    let known = crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), now);
    let mark = work_dir.join(QUIT_MARK);
    let user_quit = mark.exists();
    let _ = std::fs::remove_file(&mark);
    let enabled = !crate::bridge::read_settings(data_dir).auto_resume_off;
    let entries = pick(known.entries(), known.boot_ms(), boot_ms(now), enabled, user_quit, &known.archived_ids());
    if entries.is_empty() {
        return;
    }
    let deps = RealDeps { data_dir: data_dir.to_path_buf(), work_dir: work_dir.to_path_buf(), sessions: crate::bridge::core::claude_sessions_dir(), opened: Default::default(), cause: "", native: Default::default(), used: Default::default(), pre_skipped: Vec::new() };
    let log_dir = work_dir.to_path_buf();
    let spawned = std::thread::Builder::new().name("asn-auto-resume".into()).spawn(move || {
        deps.sleep(START_DELAY_MS);
        let st = {
            let _one = RESUME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            run(entries, &deps)
        };
        let line = format!("{} info [ASN] auto-resume total={} resumed={} failed={}", crate::quota_core::iso_secs(st.at as i64), st.total, st.resumed.len(), st.failed.len());
        let _ = crate::ui_log::append(&log_dir, &[line]);
    });
    if let Err(e) = spawned {
        elog!("自動接回的背景工作開不了（不影響啟動）：{e}");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn 終端服務中斷_存檔有的照存檔接_沒有記到的列進沒有接回_不無聲略過() {
        let known = vec![entry("甲"), {
            let mut e = entry("乙");
            e.engine = "pi".into();
            e
        }];
        let es = crash_entries(&members(&["甲", "乙", "丙"]), known, &Default::default());
        assert_eq!(es.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲", "乙", "丙"], "順序照名單");
        assert!(crate::bridge::roster::valid_sid(&es[0].facts.session), "存檔有的帶原本的對話編號");
        // pi 視窗與沒記到的：不帶對話編號、引擎改成 claude 讓 run 走「沒有記到原本的對話編號」那條
        assert!(es[1].facts.session.is_empty() && es[2].facts.session.is_empty());
        let f = Fake::new();
        let st = run(es, &f);
        assert_eq!(st.resumed, ["甲"]);
        assert_eq!(st.failed.iter().map(|x| (x.name.as_str(), x.reason.as_str())).collect::<Vec<_>>(), [("乙", NO_SESSION), ("丙", NO_SESSION)]);
    }

    #[test]
    fn 結果帶原因_重開機是空的不寫出來_終端服務中斷才寫() {
        let boot = Status { state: "done", total: 1, resumed: vec!["甲".into()], failed: vec![], at: 1, cause: "", native: vec![], skipped: vec![] };
        assert!(!serde_json::to_string(&boot).unwrap().contains("cause"), "重開機的結果檔和以前一樣");
        let mux = Status { cause: super::super::mux_watch::CAUSE, ..boot };
        let v: serde_json::Value = serde_json::to_value(&mux).unwrap();
        assert_eq!(v["cause"], "共用的終端服務中斷了");
        let f = Fake::new();
        assert_eq!(run(vec![entry("甲")], &f).cause, "", "預設原因是空的");
    }

    /// 2470：已經開著、別條路正在開的夥伴不重開也不算失敗，但名字與原因記進 skipped（畫面不能把它們當成不在記錄裡）；
    /// 本人封存而排掉的也記下。沒有這種夥伴時結果檔不多寫欄位（通知頁讀的檔和以前一樣）
    #[test]
    fn _2470_沒有重開的夥伴記進_skipped() {
        let mut f = Fake::new();
        f.live = sv(&["已開著"]);
        f.fail_launch = sv(&["別條路開的"]);
        let st = run(vec![entry("已開著"), entry("別條路開的"), entry("正常")], &f);
        assert_eq!(st.total, 1, "兩位沒重開，不算在這次要接回的數字裡");
        assert_eq!(st.resumed, ["正常"]);
        assert!(st.failed.is_empty(), "不是失敗");
        assert_eq!(st.skipped.iter().map(|s| (s.name.as_str(), s.reason.as_str())).collect::<Vec<_>>(), [("已開著", "已經開著"), ("別條路開的", "正在由別的地方開")]);
        let v = serde_json::to_value(&st).unwrap();
        assert_eq!(v["skipped"][0]["name"], "已開著");
        let none = run(vec![entry("正常")], &Fake::new());
        assert!(!serde_json::to_string(&none).unwrap().contains("skipped"), "沒有就不寫這一欄");
        // 本人封存：名單裡被排掉的記下，名單外的不記
        let archived: HashSet<PartnerId> = [test_id("封存了"), test_id("不在名單")].into_iter().collect();
        let sk = archived_skips(&members(&["甲", "封存了"]), &archived);
        assert_eq!(sk, [Skipped { name: "封存了".into(), reason: "本人封存".into() }]);
        // 通知頁讀的結果檔：寫得出去、讀回來帶 skipped
        let d = tempfile::tempdir().unwrap();
        write_status(d.path(), &st);
        assert_eq!(read_status(d.path())["skipped"][1]["reason"], "正在由別的地方開");
    }

    #[cfg(feature = "gui")]
    #[test]
    fn _1860f_重啟的接回_原因寫重啟_中斷照舊() {
        assert_eq!(WHY_RESTART.cause, "重啟");
        assert_eq!(WHY_CRASH.cause, "共用的終端服務中斷了", "原本 mux_watch 的原因不變");
        // 十分鐘內第二次（不接回）那條路，原因也跟著呼叫端給的走
        let d = tempfile::tempdir().unwrap();
        let st = resume_entries_why(d.path(), vec![entry("甲")], false, WHY_RESTART, &Fake::new(), || ());
        assert_eq!(st.cause, "重啟");
        let st = resume_entries(d.path(), vec![entry("甲")], false, &Fake::new(), || ());
        assert_eq!(st.cause, super::super::mux_watch::CAUSE, "原路徑行為不變");
    }

    #[cfg(feature = "gui")]
    #[test]
    fn _1860f_重啟的接回_不排中斷通知_原路徑照排() {
        let d = tempfile::tempdir().unwrap();
        resume_entries_why(d.path(), vec![entry("甲")], true, WHY_RESTART, &Fake::new(), || ());
        assert!(super::super::mux_round::read_resume_notice(d.path()).is_none(), "本人按的重啟不用發「中斷」通知");
        resume_entries(d.path(), vec![entry("甲")], true, &Fake::new(), || ());
        assert!(super::super::mux_round::read_resume_notice(d.path()).is_some(), "原本 mux_watch 的路徑照排通知");
    }

    /// 一審複看 2：使用者重啟後的接回（真的呼叫 after_mux_restart 與重啟原因的接回）不動監看存的冷卻紀錄
    #[cfg(feature = "gui")]
    #[test]
    fn _1860f_重啟的接回_不改冷卻紀錄() {
        use super::super::mux_watch::{Watch, STATE_FILE};
        use super::super::watch_ledger::write_state;
        let (work, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let file = work.path().join(STATE_FILE);
        let mut w = Watch::default();
        w.last_resume_at = Some(7);
        write_state(&file, &mut w, 1);
        let before = std::fs::read_to_string(&file).unwrap();
        // 名單是空的：不會真的開任何視窗，但整條 after_mux_restart 照走
        after_mux_restart(work.path(), data.path(), &[]);
        assert_eq!(Watch::load(&file, None).last_resume_at, Some(7), "after_mux_restart 不動冷卻紀錄");
        // 有人要接回（假的接回動作）：原因寫重啟，同樣不動
        let st = resume_entries_why(work.path(), vec![entry("甲")], true, WHY_RESTART, &Fake::new(), || ());
        assert_eq!(st.total, 1);
        assert_eq!(Watch::load(&file, None).last_resume_at, Some(7), "接回不動冷卻紀錄");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "監看的狀態檔整份沒被改");
        // 對照：紀錄確實讀得到、冷卻確實在算（不是讀不到才「沒變」）
        let w2 = Watch::load(&file, None);
        assert!(w2.resume_quota_ok(7 + super::super::mux_watch::RESUME_GAP_MS));
        assert!(!w2.resume_quota_ok(8));
    }

    /// 2470 二審缺口：本人封存那一路的接線。事先排掉的封存夥伴要一路帶進結果的 skipped（接回與不接回兩條路都要），
    /// 而且正式環境（after_mux 算好、RealDeps 帶入）那兩段接線不能被拿掉
    #[cfg(feature = "gui")]
    #[test]
    fn _2470_本人封存的夥伴經事先排掉的名單帶進結果() {
        let archived: HashSet<PartnerId> = [test_id("封存了")].into_iter().collect();
        let list = members(&["甲", "封存了"]);
        let mut f = Fake::new();
        f.pre = archived_skips(&list, &archived);
        let d = tempfile::tempdir().unwrap();
        let want = [("封存了", "本人封存")];
        fn got(st: &Status) -> Vec<(&str, &str)> {
            st.skipped.iter().map(|s| (s.name.as_str(), s.reason.as_str())).collect()
        }
        // 接回的路：名單只剩沒封存的，封存的記在 skipped，且寫進給畫面讀的結果檔
        let entries = crash_entries(&list, vec![entry("甲")], &archived);
        let st = resume_entries_why(d.path(), entries, true, WHY_RESTART, &f, || ());
        assert_eq!(st.resumed, ["甲"]);
        assert_eq!(got(&st), want, "接回的路要帶出本人封存");
        // 十分鐘內第二次、不接回的路也一樣
        let st = resume_entries_why(d.path(), vec![entry("甲")], false, WHY_RESTART, &f, || ());
        assert_eq!(got(&st), want, "不接回的路也要帶出本人封存");
        // 正式環境的接線（含 RealDeps 不帶就會漏）：用原始碼釘住
        let me = &crate::settings::src_scan::prod_source(include_str!("auto_resume.rs"));
        let am = me.split("fn after_mux(").nth(1).unwrap().split("pub fn ").next().unwrap();
        assert!(am.contains("archived_skips(members, &known.archived_ids())") && am.contains("pre_skipped }"), "after_mux 要算封存名單並交給 RealDeps");
        let rd = me.split("impl Deps for RealDeps").nth(1).unwrap();
        let sb = rd.split("fn skipped_before").nth(1).unwrap().split("fn ").next().unwrap();
        assert!(sb.contains("self.pre_skipped.clone()"), "RealDeps 的 skipped_before 要回 pre_skipped");
    }

    #[test]
    fn _1860f_重啟的接回_不經監看_不計十分鐘冷卻() {
        let src = include_str!("auto_resume.rs");
        let f = src.split("pub fn after_mux_restart").nth(1).unwrap().split("pub fn ").next().unwrap();
        assert!(f.contains("after_mux(") && f.contains("WHY_RESTART"), "重啟一律接回、原因寫重啟");
        // 「不計冷卻」的行為證明在 mux_watch 的 t1860f_帶停止記號的換服務 測試（Watch::tick）
        let lib = include_str!("../lib.rs");
        let cmd = lib.split("async fn task_manager_restart_mux").nth(1).unwrap().split("async fn ").next().unwrap();
        assert!(cmd.contains("after_mux_restart") && !cmd.contains("after_mux_crash") && !cmd.contains("last_resume_at"), "重啟指令走重啟的接回");
    }

    #[test]
    fn 使用者結束_留記號在機器資料夾_資料夾是空的_截圖模式_不亂寫() {
        let d = tempfile::tempdir().unwrap();
        note_user_quit(d.path());
        assert!(d.path().join(QUIT_MARK).exists());
        // 空路徑：不能在目前所在的資料夾留下記號
        let here = std::env::current_dir().unwrap().join(QUIT_MARK);
        let existed = here.exists();
        note_user_quit(Path::new(""));
        assert_eq!(here.exists(), existed, "空資料夾不該寫出檔案");
    }

    #[test]
    fn 守門_自動接回開窗前併入本機同意過的資料夾() {
        let me = &crate::settings::src_scan::prod_source(include_str!("auto_resume.rs"));
        assert!(me.contains("super::cwds::allow_consented(&mut config, &e.facts.cwd, &self.data_dir)"));
        let i = me.find("allow_consented").unwrap();
        let j = me.find("start_resumed_window(").unwrap();
        assert!(i < j, "要先併白名單才開窗");
    }

    #[test]
    fn 重開自動接回和橋看同一個_session_資料夾() {
        let me = &crate::settings::src_scan::prod_source(include_str!("auto_resume.rs"));
        let core = &crate::settings::src_scan::prod_source(include_str!("../bridge/core.rs"));
        assert!(me.contains("sessions: crate::bridge::core::claude_sessions_dir()"), "自動接回要用橋的來源");
        assert!(!me.contains(r#".join(".claude").join("sessions")"#), "不能自己再拼一份");
        assert!(core.contains("sessions_dir: claude_sessions_dir(),"), "橋也要走同一個來源");
        let d = crate::bridge::core::claude_sessions_dir();
        assert!(d.ends_with(std::path::Path::new(".claude").join("sessions")), "{d:?}");
    }

    use super::*;
    use crate::launch::live_process::{cmdline_resumes, process_resumes};
    use crate::bridge::known::{test_id, WindowFacts};
    use std::cell::{Cell, RefCell};
    use std::collections::HashSet;

    const GB: u64 = 1024 * 1024 * 1024;

    fn sv(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// 監看名單：代號和 `entry` 同一套（由字推出），名字就是那串字
    fn members(v: &[&str]) -> Vec<Member> {
        v.iter().map(|x| Member { id: test_id(x), label: x.to_string() }).collect()
    }

    fn entry(name: &str) -> KnownEntry {
        KnownEntry { id: Some(test_id(name)), name: name.into(), engine: "claude".into(), facts: WindowFacts { session: format!("s-{}", name.chars().map(|c| c as u32).sum::<u32>()), cwd: "D:/w".into(), asn_opened: true, perm: sv(&["--permission-mode", "auto"]), hidden: false }, seen: 0 }
    }

    struct Fake {
        now: Cell<u64>,
        logins: RefCell<Vec<Login>>,
        free: RefCell<Vec<Option<u64>>>,
        live: Vec<String>,
        launched: RefCell<Vec<String>>,
        fail_launch: Vec<String>,
        never_appears: Vec<String>,
        states: RefCell<Vec<&'static str>>,
        running: Cell<usize>,
        peak: Cell<usize>,
        revealed: RefCell<Vec<String>>,
        reveal_ok: bool,
        released: RefCell<Vec<String>>,
        /// 這些名字的視窗程序還活著（命令列帶 --resume），只是 session 檔還沒寫出來
        starting: Vec<String>,
        /// 這些名字開出來時退回了系統終端（原生主控台）
        native: Vec<String>,
        /// 名單之外事先排掉的夥伴（正式環境由 after_mux 用 archived_skips 算好帶入）
        pre: Vec<Skipped>,
    }

    impl Fake {
        fn new() -> Fake {
            Fake { pre: vec![], now: Cell::new(1_000_000), logins: RefCell::new(vec![]), free: RefCell::new(vec![]), live: vec![], launched: RefCell::new(vec![]), fail_launch: vec![], never_appears: vec![], states: RefCell::new(vec![]), running: Cell::new(0), peak: Cell::new(0), revealed: RefCell::new(vec![]), reveal_ok: false, released: RefCell::new(vec![]), starting: vec![], native: vec![] }
        }
    }

    /// 依序吐值，吐完一直回最後一個；沒有就回預設
    fn next<T: Copy>(v: &RefCell<Vec<T>>, default: T) -> T {
        let mut g = v.borrow_mut();
        match g.len() {
            0 => default,
            1 => g[0],
            _ => g.remove(0),
        }
    }

    impl Deps for Fake {
        fn skipped_before(&self) -> Vec<Skipped> {
            self.pre.clone()
        }
        fn opened_native(&self, name: &str) -> bool {
            self.native.iter().any(|n| n == name)
        }
        fn now(&self) -> u64 {
            self.now.get()
        }
        fn sleep(&self, ms: u64) {
            self.now.set(self.now.get() + ms);
        }
        fn free_bytes(&self) -> Option<u64> {
            next(&self.free, Some(8 * GB))
        }
        fn login(&self) -> Login {
            next(&self.logins, Login::In)
        }
        fn live(&self, name: &str, _s: &str) -> bool {
            self.live.iter().any(|n| n == name)
        }
        fn launch(&self, e: &KnownEntry) -> Result<(), String> {
            self.launched.borrow_mut().push(e.name.clone());
            if self.fail_launch.contains(&e.name) {
                return Err(if e.name == "別條路開的" { crate::launch::opening::BUSY.to_string() } else { "壞了".into() });
            }
            self.running.set(self.running.get() + 1);
            self.peak.set(self.peak.get().max(self.running.get()));
            Ok(())
        }
        fn appeared(&self, name: &str) -> bool {
            let up = !self.never_appears.iter().any(|n| n == name);
            if up {
                self.running.set(self.running.get().saturating_sub(1));
            }
            up
        }
        fn unclaim(&self, e: &KnownEntry) {
            self.released.borrow_mut().push(e.name.clone());
            crate::launch::opening::release(&e.facts.session, &e.name);
        }
        fn still_starting(&self, e: &KnownEntry) -> bool {
            self.starting.contains(&e.name)
        }
        fn reveal(&self, e: &KnownEntry) -> bool {
            self.revealed.borrow_mut().push(e.name.clone());
            self.reveal_ok
        }
        fn report(&self, s: &Status) {
            self.states.borrow_mut().push(s.state);
        }
    }

    #[test]
    fn 只有換了開機才接_而且只接_asn_開的() {
        let mut own = entry("自己開的");
        own.facts.asn_opened = false;
        let mut acp = entry("背景");
        acp.engine = "acp".into();
        let all = vec![entry("甲"), own, acp];
        let names = |v: Vec<KnownEntry>| v.into_iter().map(|e| e.name).collect::<Vec<_>>();
        let none = HashSet::new();
        assert_eq!(names(pick(all.clone(), Some(1), Some(100_000_000), true, false, &none)), ["甲"]);
        assert!(pick(all.clone(), Some(100_000_000), Some(100_000_001), true, false, &none).is_empty(), "同一次開機（只是重開 ASN）不接");
        assert!(pick(all.clone(), None, Some(100_000_000), true, false, &none).is_empty(), "舊檔不知道開機時間，不接");
        assert!(pick(all.clone(), Some(1), None, true, false, &none).is_empty(), "讀不到開機時間，不接");
        assert!(pick(all.clone(), Some(1), Some(100_000_000), false, false, &none).is_empty(), "設定關了不接");
        assert!(pick(all, Some(1), Some(100_000_000), true, true, &none).is_empty(), "使用者自己結束 ASN 之後才重開，不接");
    }

    #[test]
    fn 關掉的與封存的視窗重開機後不接_沒關的照常接() {
        let mut k = crate::bridge::known::Known::default();
        for n in ["沒關", "關掉了", "封存了"] {
            k.touch(&test_id(n), n, "claude", 1000);
            k.set_facts(&test_id(n), WindowFacts { session: format!("s-{n}"), cwd: "D:/w".into(), asn_opened: true, perm: vec![], hidden: false });
        }
        let names = |v: Vec<KnownEntry>| v.into_iter().map(|e| e.name).collect::<Vec<_>>();
        let boots = (Some(1), Some(100_000_000));
        assert_eq!(names(pick(k.entries(), boots.0, boots.1, true, false, &k.archived_ids())).len(), 3, "都沒處理過：三個都接");
        // 本人關掉視窗：從認得的清單拿掉
        k.forget(&test_id("關掉了"));
        // 封存：視窗還開著、每輪名單都看得到，也不能被記回來
        k.set_archived([test_id("封存了")].into_iter().collect());
        k.touch(&test_id("封存了"), "封存了", "claude", 2000);
        k.touch(&test_id("沒關"), "沒關", "claude", 2000);
        assert_eq!(names(pick(k.entries(), boots.0, boots.1, true, false, &k.archived_ids())), ["沒關"]);
        // 就算清單裡還有封存的那一位（開機前存檔沒來得及更新），pick 自己也再擋一次
        let mut stale = vec![entry("沒關"), entry("封存了")];
        stale[1].facts.asn_opened = true;
        let archived: HashSet<PartnerId> = [test_id("封存了")].into_iter().collect();
        assert_eq!(names(pick(stale, boots.0, boots.1, true, false, &archived)), ["沒關"]);
    }

    #[test]
    fn 別條路剛登記要開同一位_不重開_也不算失敗() {
        let mut f = Fake::new();
        f.fail_launch = vec!["別條路開的".into()];
        let st = run(vec![entry("別條路開的"), entry("乙")], &f);
        assert_eq!(st.resumed, ["乙"]);
        assert!(st.failed.is_empty(), "{:?}", st.failed);
        assert_eq!(st.total, 1, "別條路開的不算在這一輪");
    }

    #[test]
    fn t1867_接回的視窗退回系統終端_結果裡列出名字_畫面才講得出來() {
        let mut f = Fake::new();
        f.native = vec!["乙".into()];
        let st = run(vec![entry("甲"), entry("乙")], &f);
        assert_eq!(st.resumed, ["甲", "乙"]);
        assert_eq!(st.native, ["乙"], "只有退回原生的那位；都在終端服務裡的不列");
        let json = serde_json::to_string(&st).unwrap();
        assert!(json.contains("\"native\":[\"乙\"]"), "{json}");
        let none = run(vec![entry("甲")], &Fake::new());
        assert!(none.native.is_empty() && !serde_json::to_string(&none).unwrap().contains("native"), "沒有退回就不多一個欄位");
    }

    #[test]
    fn 開了卻沒看到上線_解除登記_上線了的不解除() {
        let mut f = Fake::new();
        f.never_appears = vec!["甲".into()];
        let st = run(vec![entry("甲"), entry("乙")], &f);
        assert_eq!(st.resumed, ["乙"]);
        assert_eq!(*f.released.borrow(), ["甲"], "只有沒上線的解除，本人之後手動喚醒才不會被擋");
    }

    #[test]
    fn 等了九十秒沒上線_但程序還活著_不解除登記_同一位再登記仍被擋() {
        let mut f = Fake::new();
        f.never_appears = vec!["慢熱甲".into()];
        f.starting = vec!["慢熱甲".into()];
        let e = entry("慢熱甲");
        assert!(crate::launch::opening::claim(&e.facts.session, &e.name), "開窗時登記");
        let st = run(vec![e.clone()], &f);
        assert!(f.released.borrow().is_empty(), "程序還活著：保留登記，讓它自然到期");
        assert!(!crate::launch::opening::claim(&e.facts.session, "別名"), "同一個對話編號再登記要被擋");
        assert!(!crate::launch::opening::claim("another-sid", &e.name), "同一個名字再登記要被擋");
        assert_eq!(st.failed.len(), 1, "照舊列為沒看到上線");
        crate::launch::opening::release(&e.facts.session, &e.name);
    }

    #[test]
    fn 等了九十秒沒上線_程序也沒了_照舊解除登記() {
        let mut f = Fake::new();
        f.never_appears = vec!["慢熱乙".into()];
        let e = entry("慢熱乙");
        assert!(crate::launch::opening::claim(&e.facts.session, &e.name));
        run(vec![e.clone()], &f);
        assert_eq!(*f.released.borrow(), ["慢熱乙"]);
        assert!(crate::launch::opening::claim(&e.facts.session, &e.name), "解除後再登記得到");
        crate::launch::opening::release(&e.facts.session, &e.name);
    }

    #[test]
    fn 命令列接續這段對話才算已經開著() {
        let sid = "76c44a7f-d488-49f0-9d6c-d089a427b5ed";
        assert!(cmdline_resumes(&format!(r#""C:\x\claude.exe" --dangerously-skip-permissions --resume {sid} -n "甲""#), sid));
        assert!(cmdline_resumes(&format!("claude --resume={sid}"), sid));
        assert!(cmdline_resumes(&format!("claude -r {sid}"), sid));
        assert!(cmdline_resumes(&format!("claude --session-id {sid}"), sid));
        assert!(!cmdline_resumes(&format!("claude --resume {sid}x"), sid), "編號要逐字相同");
        assert!(!cmdline_resumes("claude --resume other-sid", sid));
        assert!(!cmdline_resumes(&format!("claude -n {sid}"), sid), "不是接續參數的值不算");
        assert!(!cmdline_resumes("claude --resume", sid));
        assert!(!cmdline_resumes(&format!("claude --resume {sid}"), ""), "沒有編號不比對");
    }

    #[test]
    fn 程序表有活著的接續程序就算開著_查不到命令列或已結束就不算() {
        use super::super::switch::Proc;
        let sid = "76c44a7f-d488-49f0-9d6c-d089a427b5ed";
        let procs = vec![
            Proc { pid: 1, ppid: 0, name: "explorer.exe".into() },
            Proc { pid: 10, ppid: 1, name: "claude.exe".into() },
            Proc { pid: 20, ppid: 1, name: "node.exe".into() },
            Proc { pid: 30, ppid: 1, name: "powershell.exe".into() },
        ];
        let cmd = |p: u32| match p {
            10 => Some(format!("claude --resume {sid}")),
            20 => None,
            30 => Some(format!("powershell -c claude --resume {sid}")),
            _ => Some(format!("claude --resume {sid}")),
        };
        assert!(process_resumes(&procs, &|_| true, &cmd, sid));
        assert!(!process_resumes(&procs, &|p| p != 10, &cmd, sid), "pid 10 已結束，node 讀不到命令列，殼不算：退回只看 session 檔");
        assert!(!process_resumes(&procs, &|_| true, &|_| None, sid), "命令列都讀不到：不算（退回 session 檔的判斷）");
        assert!(!process_resumes(&procs[..1], &|_| true, &cmd, sid), "探索者之類不是 Claude 的程序不讀命令列");
    }

    #[test]
    fn 終端服務中斷接回_封存的夥伴不接() {
        let known = vec![entry("甲"), entry("乙")];
        let archived: HashSet<PartnerId> = [test_id("乙")].into_iter().collect();
        let es = crash_entries(&members(&["甲", "乙"]), known, &archived);
        assert_eq!(es.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"]);
    }

    /// #2479：中斷後要接回誰照代號挑；監看名單帶的名字只給存檔沒有的那種列用
    #[test]
    fn _2479_終端服務中斷接回照代號挑() {
        let one = |code: &str, label: &str| Member { id: test_id(code), label: label.into() };
        let codes = |list: &[KnownEntry]| list.iter().map(|e| e.id.clone().unwrap()).collect::<Vec<_>>();
        // 名單帶的字和存檔的不一樣：照代號找到那一列，開窗用存檔的名字
        let got = crash_entries(&[one("甲", "別的字")], vec![entry("甲")], &Default::default());
        assert_eq!(got, [entry("甲")]);
        // 顯示的字一樣但不是同一位：不拿別位的列，補一列沒有對話編號的
        let got = crash_entries(&[one("乙", "甲")], vec![entry("甲")], &Default::default());
        assert_eq!(codes(&got), [test_id("乙")]);
        assert!(got[0].facts.session.is_empty());
        // 同一位在名單上兩次只列一次，存檔沒有記到的也一樣
        assert_eq!(crash_entries(&members(&["丙", "丙"]), vec![], &Default::default()).len(), 1);
        // 顯示的字一樣的別位被封存，不牽連這一位；記成沒有重開的只有被封存的那位
        let archived: HashSet<PartnerId> = [test_id("乙")].into_iter().collect();
        let list = [one("乙", "甲"), one("甲", "甲")];
        assert_eq!(codes(&crash_entries(&list, vec![entry("甲")], &archived)), [test_id("甲")]);
        assert_eq!(archived_skips(&list, &archived).len(), 1);
    }

    /// 同一段對話在存檔裡有舊名與新名兩列（改名後舊名那一列還沒過期）
    fn renamed_pair() -> Vec<KnownEntry> {
        let mut old = entry("舊名");
        let mut new = entry("新名");
        old.facts.session = "11111111-1111-4111-8111-111111111111".into();
        new.facts.session = old.facts.session.clone();
        old.seen = 1_000;
        new.seen = 2_000;
        vec![old, entry("別人"), new]
    }

    /// #2475：開機接回——同一個 session 只出一列、用最新那一列的名字（重開用的 -n 是現名）；順序照原本、沒有對話編號的不受影響
    #[test]
    fn _2475_開機接回_同一段對話只出一列_用最新那列的現名() {
        let got = pick(renamed_pair(), Some(1), Some(100_000_000), true, false, &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["別人", "新名"], "舊名那列不出");
        // 舊名那列比較新（不合理但要照規則：以最後看到的時間為準）
        let mut flipped = renamed_pair();
        flipped[0].seen = 9_000;
        let got = pick(flipped, Some(1), Some(100_000_000), true, false, &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["舊名", "別人"]);
        // 最新那列被封存：整段對話都不接（舊名那列不能漏網）
        let archived: HashSet<PartnerId> = [test_id("新名")].into_iter().collect();
        let got = pick(renamed_pair(), Some(1), Some(100_000_000), true, false, &archived);
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["別人"]);
    }

    /// #2475：終端服務中斷接回——名單帶的是舊那一列的代號，也用最新那列的現名；兩列的代號都在名單裡只接一次
    #[test]
    fn _2475_終端服務中斷接回_同一段對話只出一列_用現名() {
        let got = crash_entries(&members(&["舊名"]), renamed_pair(), &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名"], "舊名換成現名");
        let got = crash_entries(&members(&["舊名", "別人", "新名"]), renamed_pair(), &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名", "別人"], "同一段對話只出一列");
    }

    /// #2475 二審：另有手開視窗（不是 ASN 開的）接了同一段對話——不能搶走 ASN 開的那一列：
    /// 開機接回要照樣接「甲」，終端服務接回也用「甲」重開，不用手開視窗的名字；手開視窗排前面、時間較晚或相同都一樣
    #[test]
    fn _2475_手開視窗接同一段對話_接回照樣用_asn_開的那一列() {
        let session = "22222222-2222-4222-8222-222222222222";
        for (hand_name, hand_seen) in [("A手開", 5_000u64), ("手開", 9_000), ("A手開", 1_000)] {
            let mut mine = entry("甲");
            mine.facts.session = session.into();
            mine.seen = 5_000;
            let mut hand = entry(hand_name);
            hand.facts.session = session.into();
            hand.facts.asn_opened = false;
            hand.seen = hand_seen;
            let known = vec![hand.clone(), mine.clone()];
            let got = pick(known.clone(), Some(1), Some(100_000_000), true, false, &Default::default());
            assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"], "開機接回：{hand_name} 時間 {hand_seen}");
            let got = crash_entries(&members(&["甲"]), known, &Default::default());
            assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"], "終端服務接回用甲重開：{hand_name} 時間 {hand_seen}");
        }
    }

    /// #2475 二審：同一段對話有兩列都是 ASN 開的、最後看到的時間相同（分不出哪個是現名）→ 照原本的做法，兩列都留
    #[test]
    fn _2475_同一段對話兩列時間相同_不去重() {
        let mut a = entry("甲");
        let mut b = entry("乙");
        b.facts.session = a.facts.session.clone();
        a.seen = 7;
        b.seen = 7;
        let got = pick(vec![a, b], Some(1), Some(100_000_000), true, false, &Default::default());
        assert_eq!(got.len(), 2);
    }

    /// #2475 二審：接線守門——開機接回與終端服務接回都經過去重，而且是「先篩 ASN 開的」再去重（拿掉任何一處要紅）
    #[test]
    fn 守門_接回的去重接線() {
        let src = include_str!("auto_resume.rs").replace("\r\n", "\n");
        let pick_body = src.split("pub fn pick(").nth(1).unwrap().split("\n}\n").next().unwrap();
        let (opened, dedup) = (pick_body.find("let opened"), pick_body.find("latest_per_session(opened)"));
        assert!(matches!((opened, dedup), (Some(a), Some(b)) if a < b), "pick 要先篩 ASN 開的再去重：{pick_body}");
        let crash_body = src.split("pub fn crash_entries(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(crash_body.contains("newest_row_of_session(&known, e)"), "crash_entries 要取最新那列");
    }

    #[test]
    fn 一次一個依序接回_都成功() {
        let f = Fake::new();
        let st = run(vec![entry("甲"), entry("乙"), entry("丙")], &f);
        assert_eq!(st.resumed, ["甲", "乙", "丙"]);
        assert!(st.failed.is_empty());
        assert_eq!((st.total, st.state), (3, "done"));
        assert_eq!(f.peak.get(), 1, "前一位上線才開下一位");
        assert_eq!(f.states.borrow().last(), Some(&"done"));
    }

    #[test]
    fn 卡住或開不起來的算失敗_列出名字_下一位照接() {
        let mut f = Fake::new();
        f.never_appears = vec!["甲".into()];
        f.fail_launch = vec!["乙".into()];
        let st = run(vec![entry("甲"), entry("乙"), entry("丙")], &f);
        assert_eq!(st.resumed, ["丙"]);
        assert_eq!(st.failed.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["甲", "乙"]);
        assert_eq!(st.failed[0].reason, NOT_SEEN);
        assert!(st.failed[1].reason.contains("壞了"));
    }

    #[test]
    fn 隱藏視窗沒上線_把它顯示出來並明講_沒顯示成功也要告訴本人怎麼辦() {
        let hidden = |n: &str| {
            let mut e = entry(n);
            e.facts.hidden = true;
            e
        };
        // 隱藏、沒上線、顯示成功
        let mut f = Fake::new();
        f.never_appears = vec!["甲".into(), "乙".into(), "丙".into()];
        f.reveal_ok = true;
        let st = run(vec![hidden("甲"), entry("乙")], &f);
        assert_eq!(*f.revealed.borrow(), ["甲"], "只有隱藏的才顯示，看得到的視窗不動");
        assert_eq!(st.failed[0].reason, NOT_SEEN_SHOWN);
        assert!(st.failed[0].reason.contains("已經把它的視窗顯示出來"));
        assert_eq!(st.failed[1].reason, NOT_SEEN);
        // 隱藏、沒上線、顯示不成功：訊息寫明怎麼辦（名單的「前台」），不能還叫人去一個到不了的視窗
        let mut f2 = Fake::new();
        f2.never_appears = vec!["丙".into()];
        f2.reveal_ok = false;
        let st2 = run(vec![hidden("丙")], &f2);
        assert_eq!(*f2.revealed.borrow(), ["丙"]);
        assert_eq!(st2.failed[0].reason, NOT_SEEN_HIDDEN);
        assert!(st2.failed[0].reason.contains("前台"));
        // 隱藏但順利上線：不碰它
        let f3 = Fake::new();
        let st3 = run(vec![hidden("丁")], &f3);
        assert_eq!(st3.resumed, ["丁"]);
        assert!(f3.revealed.borrow().is_empty());
        // 開不起來：沒有視窗可顯示
        let mut f4 = Fake::new();
        f4.fail_launch = vec!["戊".into()];
        run(vec![hidden("戊")], &f4);
        assert!(f4.revealed.borrow().is_empty());
    }

    #[test]
    fn 沒登入就全部停下_重新登入後才開始接() {
        let f = Fake::new();
        *f.logins.borrow_mut() = vec![Login::Out, Login::Out, Login::In];
        let before = f.now.get();
        let st = run(vec![entry("甲"), entry("乙")], &f);
        assert_eq!(st.resumed, ["甲", "乙"]);
        assert!(f.states.borrow().contains(&"waiting_login"));
        assert!(f.now.get() >= before + 2 * LOGIN_POLL_MS, "等過才開");
    }

    #[test]
    fn 一直沒登入_一個都不開_十二小時後全部列失敗() {
        let f = Fake::new();
        *f.logins.borrow_mut() = vec![Login::Out];
        let st = run(vec![entry("甲"), entry("乙")], &f);
        assert!(f.launched.borrow().is_empty(), "沒登入不開任何視窗");
        assert_eq!(st.failed.len(), 2);
        assert_eq!(st.failed[0].reason, NO_LOGIN);
    }

    #[test]
    fn 問不出登入狀態不擋() {
        let f = Fake::new();
        *f.logins.borrow_mut() = vec![Login::Unknown];
        assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
    }

    #[test]
    fn 空記憶體低就暫停_恢復才繼續_讀不到不擋() {
        let f = Fake::new();
        *f.free.borrow_mut() = vec![Some(GB), Some(GB), Some(8 * GB)];
        assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
        assert!(f.states.borrow().contains(&"paused_memory"));
        let f = Fake::new();
        *f.free.borrow_mut() = vec![None];
        assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
        let f = Fake::new();
        *f.free.borrow_mut() = vec![Some(GB)];
        let st = run(vec![entry("甲")], &f);
        assert!(f.launched.borrow().is_empty());
        assert_eq!(st.failed[0].reason, NO_MEMORY);
    }

    #[test]
    fn 暫停記憶體時登入失效_兩件都要過才開() {
        let f = Fake::new();
        *f.free.borrow_mut() = vec![Some(GB), Some(8 * GB)];
        *f.logins.borrow_mut() = vec![Login::In, Login::Out, Login::In];
        assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
        let s = f.states.borrow();
        assert!(s.contains(&"paused_memory") && s.contains(&"waiting_login"), "{s:?}");
    }

    #[test]
    fn 已經開著的不重開_也不算接回() {
        let mut f = Fake::new();
        f.live = vec!["甲".into()];
        let st = run(vec![entry("甲"), entry("乙")], &f);
        assert_eq!(*f.launched.borrow(), ["乙"]);
        assert_eq!(st.resumed, ["乙"]);
        assert_eq!(st.total, 1);
    }

    #[test]
    fn pi_壞編號_壞名字_超過上限都列失敗_不無聲略過() {
        let f = Fake::new();
        let mut pi = entry("派");
        pi.engine = "pi".into();
        let mut no_sid = entry("沒編號");
        no_sid.facts.session = String::new();
        let mut bad = entry("-壞");
        bad.facts.session = "s1".into();
        let st = run(vec![pi, no_sid, bad], &f);
        assert!(f.launched.borrow().is_empty());
        assert_eq!(st.failed.len(), 3);
        let f = Fake::new();
        let many: Vec<KnownEntry> = (0..MAX_ENTRIES + 2).map(|i| entry(&format!("p{i}"))).collect();
        let st = run(many, &f);
        assert_eq!(st.resumed.len(), MAX_ENTRIES);
        assert_eq!(st.failed.len(), 2);
    }

    /// #2498 Q1：存檔名不合規則、視窗已經關了：維持不接回，失敗原因要講使用者能做的事（到電腦前自己接回再改名），不放名字原文
    #[test]
    fn _2498_存檔名不合規則_開機接回列失敗_講到電腦前自己接回再改名() {
        let f = Fake::new();
        let mut bad = entry("含 空格");
        bad.facts.session = SID_2493.into();
        let st = run(vec![bad], &f);
        assert!(f.launched.borrow().is_empty(), "不開任何視窗");
        assert_eq!(st.failed.len(), 1);
        let why = &st.failed[0].reason;
        assert_eq!(why, super::super::resume_name::CLOSED_NAME_RULE_TEXT);
        assert!(why.contains("那台電腦") && why.contains("/rename") && !why.contains("含 空格"), "{why}");
    }

    #[test]
    fn 權限旗標只留認得的() {
        assert_eq!(perm_args_from_cmdline(r#""C:\claude.exe" --dangerously-skip-permissions -n 擁有者 --resume abc"#), [BYPASS_FLAG]);
        assert_eq!(perm_args_from_cmdline("claude --permission-mode auto -n x"), [MODE_FLAG, "auto"]);
        assert_eq!(perm_args_from_cmdline("claude --permission-mode=plan"), [MODE_FLAG, "plan"]);
        assert!(perm_args_from_cmdline("claude --permission-mode 亂寫 -n x").is_empty());
        assert!(perm_args_from_cmdline("claude -n x --settings a.json").is_empty(), "其他參數不留");
    }

    /// 測這些參數的拼法：空的 projects 資料夾＝讀不到對話檔，名字照存檔、照舊帶 -n（名字的判斷另有 launch/resume_name.rs 與 `_2493_` 測試）
    fn ra(command: &str, profile: &[String], session: &str, perm: &[String]) -> Result<Vec<String>, String> {
        let d = tempfile::tempdir().unwrap();
        resumed_args(command, profile, session, perm, Some(d.path()), "D:/w", "甲").map(|(a, _)| a)
    }

    #[test]
    fn 接回參數_拿掉現在的權限_換上原本的_最前面是對話編號() {
        let profile = sv(&["--dangerously-skip-permissions", "-n", "甲", "--remote-control", "甲"]);
        assert_eq!(ra("claude.exe", &profile, "s1", &sv(&["--permission-mode", "auto"])).unwrap(), sv(&["--resume", "s1", "-n", "甲", "--remote-control", "甲", "--permission-mode", "auto"]));
        assert_eq!(ra("claude", &sv(&["--permission-mode", "plan", "-n", "甲"]), "s1", &sv(&[BYPASS_FLAG])).unwrap(), sv(&["--resume", "s1", "-n", "甲", BYPASS_FLAG]));
        assert_eq!(ra("claude", &sv(&[BYPASS_FLAG, "-n", "甲"]), "s1", &[]).unwrap(), sv(&["--resume", "s1", "-n", "甲"]), "原本是一般權限，不因為 profile 變成略過權限");
    }

    #[test]
    fn 接回參數_存檔裡不認得的權限與壞編號進不了啟動參數() {
        assert_eq!(ra("claude", &[], "s1", &sv(&["--settings", "x.json", "--permission-mode", "亂寫"])).unwrap(), sv(&["--resume", "s1"]));
        assert!(ra("claude", &[], "a b;rm", &[]).is_err());
        assert!(ra("cmd.exe", &[], "s1", &[]).is_err(), "包裝指令不猜");
        assert!(ra("claude", &sv(&["--resume", "x"]), "s1", &[]).is_err());
        assert!(ra("claude", &sv(&["--session-id=x"]), "s1", &[]).is_err());
    }

    #[test]
    fn 沒有工作資料夾_結束時不在目前目錄留記號() {
        let stray = std::env::current_dir().unwrap().join(QUIT_MARK);
        let before = stray.exists();
        note_user_quit(Path::new(""));
        assert_eq!(stray.exists(), before, "不能寫到目前目錄");
    }

    // ---- #2493：接回時對話名字不能被存檔的舊名蓋掉（冷啟動：沒有任何活程序，存檔只有一列舊名，對話檔最後一筆標題是新名）----

    const SID_2493: &str = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

    /// (暫存資料夾, 工作資料夾, projects 資料夾, 啟動設定)：啟動設定是預設的 claude profile（`-n {name} --remote-control {name}`）
    fn cold(titles: &[&str]) -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf, crate::launch::config::LaunchConfig) {
        use crate::launch::profiles::{LaunchMode, Profile};
        let base = tempfile::tempdir().unwrap();
        let cwd = base.path().join("工作");
        std::fs::create_dir_all(&cwd).unwrap();
        let projects = base.path().join("projects");
        if !titles.is_empty() {
            let d = projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy()));
            std::fs::create_dir_all(&d).unwrap();
            let mut text = String::from("{\"type\":\"user\",\"message\":\"hi\"}\n");
            for t in titles {
                text.push_str(&format!("{{\"type\":\"custom-title\",\"customTitle\":\"{t}\",\"sessionId\":\"{SID_2493}\"}}\n"));
            }
            std::fs::write(d.join(format!("{SID_2493}.jsonl")), text).unwrap();
        }
        let mut profiles = std::collections::HashMap::new();
        profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: "claude".into(), args: sv(&[BYPASS_FLAG, "-n", "{name}", "--remote-control", "{name}"]), engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        let config = crate::launch::config::LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&cwd.to_string_lossy()).unwrap()], max_per_hour: 6 };
        (base, cwd, projects, config)
    }

    /// 存檔裡只有「舊名」一列（沒有新名那一列）
    fn stale_entry(cwd: &Path) -> KnownEntry {
        let mut e = entry("舊名");
        e.facts.session = SID_2493.into();
        e.facts.cwd = cwd.to_string_lossy().into_owned();
        e.seen = 1_000;
        e
    }

    fn plan_of(e: &KnownEntry, projects: &Path, config: &crate::launch::config::LaunchConfig) -> crate::launch::local::ResumedPlan {
        crate::launch::local::plan_resumed_window(config, Some(projects), &e.name, &e.facts.cwd, &e.facts.session, &e.facts.perm).unwrap()
    }

    fn assert_named_new(plan: &crate::launch::local::ResumedPlan) {
        let a = &plan.args;
        assert!(!a.iter().any(|x| x == "-n" || x == "--name"), "對話有名字，接回不帶 -n：{a:?}");
        assert!(!a.iter().any(|x| x == "舊名"), "舊名不能出現在任何參數：{a:?}");
        assert!(a.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "新名"), "遙控名稱用現名：{a:?}");
        assert!(a.windows(2).any(|w| w[0] == "--resume" && w[1] == SID_2493), "{a:?}");
        assert_eq!(plan.rn.name, "新名", "視窗標題、登記、等上線都用這個名字");
    }

    #[test]
    fn _2493_開機接回_冷啟動_存檔只有舊名_不帶n_遙控與視窗名用現名() {
        let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
        let got = pick(vec![stale_entry(&cwd)], Some(1), Some(100_000_000), true, false, &Default::default());
        assert_eq!(got.len(), 1);
        assert_named_new(&plan_of(&got[0], &projects, &config));
    }

    #[test]
    fn _2493_終端服務中斷接回_冷啟動_名單與存檔都是舊名_不帶n_遙控與視窗名用現名() {
        let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
        let got = crash_entries(&members(&["舊名"]), vec![stale_entry(&cwd)], &Default::default());
        assert_eq!(got.len(), 1);
        assert_named_new(&plan_of(&got[0], &projects, &config));
    }

    #[test]
    fn _2493_對話沒有名字_照舊帶n用存檔名_讀不到對話檔也照舊() {
        // 對話檔在、沒有標題
        let (_b, cwd, projects, config) = cold(&[]);
        std::fs::create_dir_all(projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy()))).unwrap();
        std::fs::write(projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy())).join(format!("{SID_2493}.jsonl")), "{\"type\":\"user\",\"message\":\"hi\"}\n").unwrap();
        let e = stale_entry(&cwd);
        let plan = plan_of(&e, &projects, &config);
        assert!(plan.args.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{:?}", plan.args);
        assert!(plan.args.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "舊名"), "{:?}", plan.args);
        assert_eq!(plan.rn.name, "舊名");
        // 根本沒有對話檔
        let (_b2, cwd2, projects2, config2) = cold(&[]);
        let plan = plan_of(&stale_entry(&cwd2), &projects2, &config2);
        assert!(plan.args.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{:?}", plan.args);
        assert_eq!(plan.rn.name, "舊名");
    }

    /// 現名不合規則（含空格）：帶 -n 存檔名把對話名字改回來、--remote-control 用存檔名，參數裡沒有現名；拿掉這段（不帶 -n）會紅
    #[test]
    fn _2493_名字不合規則就不用_開機接回_現名不合規則_帶n存檔名() {
        let (_b, cwd, projects, config) = cold(&["舊名", "含 空格"]);
        let plan = plan_of(&stale_entry(&cwd), &projects, &config);
        let a = &plan.args;
        assert!(a.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{a:?}");
        assert!(a.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "舊名"), "{a:?}");
        assert!(!a.iter().any(|x| x.contains("空格")), "{a:?}");
        assert_eq!(plan.rn.name, "舊名");
        // 存檔名也不合規則：不接回
        let mut bad = stale_entry(&cwd);
        bad.name = "含 空格".into();
        let err = crate::launch::local::plan_resumed_window(&config, Some(&projects), &bad.name, &bad.facts.cwd, &bad.facts.session, &bad.facts.perm).err().expect("不能接回");
        assert!(err.contains("不合 ASN 的命名規則") && !err.contains("含 空格"), "{err}");
        assert_eq!(err, super::super::resume_name::CLOSED_NAME_RULE_TEXT, "視窗已經關了：講到電腦前自己接回再改名（#2498 Q1）");
    }

    /// 開機接回同一類：存檔舊名、對話現名「新名」，另一段對話的活視窗正叫「新名」→ 開之前就擋下（白話原因），不開第二個
    #[test]
    fn _2493_開機接回_現名已被另一段對話的視窗用著_不開第二個() {
        let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
        let plan = plan_of(&stale_entry(&cwd), &projects, &config);
        let other = vec![("新名".to_string(), Some("別段對話".to_string()))];
        let err = super::super::resume_name::ensure_name_free(&other, &plan.rn.name, SID_2493).unwrap_err();
        assert!(err.contains("已經有另一個視窗叫「新名」"), "{err}");
        // 同一段對話自己的視窗不算撞名；別的名字也不算
        assert!(super::super::resume_name::ensure_name_free(&[("新名".to_string(), Some(SID_2493.to_string()))], &plan.rn.name, SID_2493).is_ok());
        assert!(super::super::resume_name::ensure_name_free(&[("舊名".to_string(), Some("別段對話".to_string()))], &plan.rn.name, SID_2493).is_ok());
    }

    /// 等上線以對話編號為準（接回後編號不變），不要求名字相同；編號不同、名字相同的不算。改回要求名字相同就會紅
    #[test]
    fn _2493_開機接回_等上線以對話編號為準_不要求名字相同() {
        let used = UsedNames::default();
        used.record("舊名", "新名", SID_2493);
        let w = |n: &str, s: &str| vec![(n.to_string(), Some(s.to_string()))];
        assert!(appeared_in(&w("新名", SID_2493), &used, "舊名"));
        // 對話自己的名字不合規則（含空格）：接回不帶 -n，程序記錄回報的是那個名字、編號相同 → 算上線
        assert!(appeared_in(&w("含 空格", SID_2493), &used, "舊名"), "編號相同就算上線，名字不同沒關係");
        assert!(!appeared_in(&w("新名", "別段對話"), &used, "舊名"), "編號不同、名字相同不算上線");
        assert!(!appeared_in(&[], &used, "舊名"));
    }

    /// 記下實際用的名字：存檔名查得到實際名字；沒記過就是存檔名
    #[test]
    fn _2493_開機接回_記下實際用的名字() {
        let used = UsedNames::default();
        assert_eq!(used.name_of("舊名"), "舊名");
        used.record("舊名", "新名", SID_2493);
        assert_eq!(used.name_of("舊名"), "新名");
    }

    /// 沒上線解除「正在開」登記：要用登記時的實際名字，用存檔名解除會留著登記、本人之後手動喚醒被擋
    #[test]
    fn _2493_開機接回_解除正在開登記用實際名字() {
        let sid = "dddddddd-4444-4444-8444-dddddddddddd";
        let mut e = entry("舊名");
        e.facts.session = sid.into();
        let used = UsedNames::default();
        used.record("舊名", "新名", sid);
        assert!(crate::launch::opening::claim(sid, "新名"), "開窗時用實際名字登記");
        release_for(&used, &e);
        assert!(crate::launch::opening::claim(sid, "新名"), "解除後再登記得到（用舊名解除就會留著登記）");
        crate::launch::opening::release(sid, "新名");
    }

    // ---- #2498 Q4：開機接回的同名檢查要把「ASN 用的名字」算進去 ----

    const SID_OTHER: &str = "cccccccc-3333-4333-8333-cccccccccccc";

    /// 真的存一份 known-partners.json 再讀回來：對話 `sid` 最後合規的名字是 `good`（時間 100）
    fn known_with(good: &str, sid: &str) -> (tempfile::TempDir, crate::bridge::known::Known) {
        let dir = tempfile::tempdir().unwrap();
        let mut k = crate::bridge::known::Known::default();
        k.touch(&test_id(good), good, "claude", 100);
        k.set_facts(&test_id(good), WindowFacts { session: sid.into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
        let f = dir.path().join(crate::bridge::known::KNOWN_FILE);
        k.save_if_dirty(&f, 200).unwrap();
        let back = crate::bridge::known::Known::load(&f, 200);
        (dir, back)
    }

    fn win(name: &str, sid: &str) -> Vec<(String, Option<String>)> {
        vec![(name.to_string(), Some(sid.to_string()))]
    }

    /// 活視窗現名不合規則、ASN 用的名字是「甲」：接回存檔名「甲」的夥伴要判同名（拿掉 ASN 用的名字那段就紅）
    #[test]
    fn _2498_q4_現名不合規_asn_用的名字是甲_接回甲判同名() {
        let (_d, k) = known_with("甲", SID_OTHER);
        let live = win("含 空格 的 名字", SID_OTHER);
        assert!(name_live_in(&live, "甲", SID_2493, true, |s| k.last_good_for(s)), "ASN 用的名字撞上了");
        // 判同名之後走 run 既有的路徑（跳過、記成「已經開著」，不新增原因），見 已經開著的不重開_也不算接回
    }

    /// 開關關著：不算第二個名字，行為與只比現名相同（就算存檔有記錄也不看）
    #[test]
    fn _2498_q4_開關關著_只比現名_行為不變() {
        let (_d, k) = known_with("甲", SID_OTHER);
        let called = std::cell::Cell::new(false);
        let live = win("含 空格 的 名字", SID_OTHER);
        assert!(!name_live_in(&live, "甲", SID_2493, false, |s| {
            called.set(true);
            k.last_good_for(s)
        }));
        assert!(!called.get(), "開關關著連存檔都不查");
        // 正式值固定關著：真實環境的檢查走的就是這一條
        assert!(!crate::bridge::name_gate::display_effective());
    }

    /// 同一段對話自己的視窗不用 ASN 用的名字比（由對話編號的判斷擋，不算撞名）
    #[test]
    fn _2498_q4_同一段對話自己的視窗不算撞名() {
        let (_d, k) = known_with("甲", SID_2493);
        let live = win("含 空格 的 名字", SID_2493);
        assert!(!name_live_in(&live, "甲", SID_2493, true, |s| k.last_good_for(s)));
        // 但別段對話的同一個視窗就算
        assert!(name_live_in(&win("含 空格 的 名字", SID_2493), "甲", SID_OTHER, true, |s| k.last_good_for(s)));
    }

    /// 現名本身就是「甲」：照舊判同名（開關開著關著都一樣，自己對話的視窗也一樣照舊）
    #[test]
    fn _2498_q4_現名就是甲_照舊判同名() {
        for show in [false, true] {
            assert!(name_live_in(&win("甲", SID_OTHER), "甲", SID_2493, show, |_| None));
            assert!(name_live_in(&win("甲", SID_2493), "甲", SID_2493, show, |_| None));
            assert!(!name_live_in(&win("乙", SID_OTHER), "甲", SID_2493, show, |_| None));
        }
    }

    /// 比名字照 same_name：全形空格與半形空格視為相同
    #[test]
    fn _2498_q4_全形與半形空格照_same_name() {
        assert!(name_live_in(&win("甲\u{3000}乙", SID_OTHER), "甲 乙", SID_2493, false, |_| None));
        assert!(name_live_in(&win("甲 乙", SID_OTHER), "甲\u{3000}乙", SID_2493, true, |_| None));
        // 空格不合 ASN 的命名規則，ASN 用的名字不會有空格，所以第二個名字那一邊只會是合規名，照 same_name 比
        assert!(name_live_in(&win("壞!名", SID_OTHER), "甲", SID_2493, true, |_| Some("甲".to_string())));
    }

    /// 存檔讀不到、沒有記錄、視窗沒有對話編號：只比現名，不會讓接回失敗
    #[test]
    fn _2498_q4_存檔讀不到_只比現名() {
        let dir = tempfile::tempdir().unwrap();
        let missing = crate::bridge::known::Known::load(&dir.path().join("沒有這個檔"), 1);
        assert!(!name_live_in(&win("含 空格", SID_OTHER), "甲", SID_2493, true, |s| missing.last_good_for(s)));
        let bad = dir.path().join(crate::bridge::known::KNOWN_FILE);
        std::fs::write(&bad, "不是 json").unwrap();
        let broken = crate::bridge::known::Known::load(&bad, 1);
        assert!(!name_live_in(&win("含 空格", SID_OTHER), "甲", SID_2493, true, |s| broken.last_good_for(s)));
        assert!(!name_live_in(&[("含 空格".to_string(), None)], "甲", SID_2493, true, |_| Some("甲".to_string())), "沒有對話編號不猜");
        assert!(name_live_in(&[("甲".to_string(), None)], "甲", SID_2493, true, |_| None), "現名照比");
    }

    /// 接線守門：RealDeps 的同名檢查走 name_live_in，開關問 name_gate 的出口
    #[test]
    fn 守門_接回的同名檢查算進_asn_用的名字() {
        let auto = crate::settings::src_scan::prod_source(include_str!("auto_resume.rs"));
        let seg = auto.split("fn live_name(").nth(1).unwrap().split("\n    }\n").next().unwrap().to_string();
        assert!(seg.contains("name_live_in(") && seg.contains("display_effective()") && seg.contains("last_good_for("), "{seg}");
        assert!(!seg.contains("w.name =="), "不准自己寫 == 比名字");
        // ASN 用的名字的換算只有一份：開機接回與開窗前的撞名檢查共用 resume_name::live_seen_as，不准在這裡再算一次 effective
        let auto = auto.replace("\r\n", "\n");
        let f = auto.split("pub(crate) fn name_live_in(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
        assert!(f.contains("resume_name::live_seen_as("), "name_live_in 要經 live_seen_as：{f}");
        assert!(!f.contains("effective("), "name_live_in 不准自己算 effective（第二份算法）：{f}");
    }

    /// 接線守門（拿掉任何一處呼叫要紅）：三條接回路都問 resume_name 出口，不再自己拿存檔名組 -n
    #[test]
    fn 守門_接回的名字只問出口() {
        let body = |src: &str, sig: &str| -> String { src.replace("\r\n", "\n").split(sig).nth(1).unwrap_or_else(|| panic!("找不到 {sig}")).split("\n}\n").next().unwrap().to_string() };
        let auto = crate::settings::src_scan::prod_source(include_str!("auto_resume.rs"));
        let local = crate::settings::src_scan::prod_source(include_str!("local.rs"));
        let ops = crate::settings::src_scan::prod_source(include_str!("../bridge/partner_ops.rs"));
        let resumed_args = body(&auto, "pub fn resumed_args(");
        assert!(resumed_args.contains("resume_name(") && resumed_args.contains("resume_name_real("), "開機接回與終端服務中斷接回的參數要問出口");
        let start = body(&local, "pub fn start_resumed_window(");
        assert!(start.contains("plan_resumed_window(") && start.contains("opening::claim(session, &used)") && start.contains("start_window(&used,"), "開窗、登記要用出口回的名字");
        assert!(body(&local, "pub(crate) fn plan_resumed_window(").contains("resumed_args("), "組參數走 resumed_args");
        let argv = body(&ops, "pub(crate) fn resume_argv(");
        assert!(argv.contains("resume_name("), "喚醒的參數要問出口");
        assert!(!ops.contains(".replace(\"{name}\""), "喚醒不能再自己把存檔名換進啟動設定的 {{name}}");
        // 現名再查一次有沒有別段對話的視窗在用（開窗前）、等上線比對話編號、RealDeps 的收尾都用實際名字
        let (i, j) = (start.find("ensure_name_free(").expect("開窗前要查現名"), start.find("opening::claim(").unwrap());
        assert!(i < j, "要先查現名有沒有人用，才登記、開窗");
        let wake = body(&ops, "fn resume(&self, op: &Op)");
        assert!(wake.contains("ensure_name_free(") && wake.contains("!= Some(sid)"), "喚醒：現名再查一次，等上線比對話編號");
        // 帶 -n 重開的四處入口都要先驗名字：換模型、換班（視窗現名）、改名（新名字）、接回（出口）；一律問名字出口 is_compliant
        let sw_all = crate::settings::src_scan::prod_source(include_str!("switch.rs"));
        assert!(body(&sw_all, "pub(crate) fn run_with(").contains("is_compliant(&target.name)"), "換模型入口要驗視窗現名");
        assert!(body(&ops, "fn handover(&self, op: &Op, t: switch::Target)").contains("is_compliant(&t.name)"), "換班入口要驗視窗現名");
        assert!(body(&ops, "fn rename(&self, op: &Op, t: switch::Target)").contains("is_compliant(new)"), "改名入口要驗新名字");
        assert!(body(&sw_all, "pub(crate) fn rewrite_args_named(").contains("is_compliant(name)"), "重組參數的保險層");
        let rd = auto.split("impl Deps for RealDeps").nth(1).unwrap();
        let seg = |sig: &str| rd.split(sig).nth(1).unwrap().split("\n    fn ").next().unwrap().to_string();
        assert!(seg("fn unclaim(").contains("release_for(&self.used"), "解除登記用實際名字");
        assert!(seg("fn launch(").contains("self.used.record(&e.name, &used, &e.facts.session)"), "要記下實際用的名字");
        assert!(seg("fn appeared(").contains("appeared_in(&live, &self.used"), "等上線查實際名字與對話編號");
        // 掃描範圍：只掃下面這三個檔的正式碼；在別的檔新增接回路，要自己把那個檔加進這份清單
        // 這三個檔不准自己用字面的 "-n" 組參數；拼 -n 的只有 switch.rs 的 rewrite_args_named 與 resume_name.rs
        for (f, src) in [("auto_resume.rs", &auto), ("local.rs", &local), ("partner_ops.rs", &ops)] {
            assert!(!src.contains("\"-n\""), "{f} 不准自己組 -n，要經 resume_name 出口");
        }
        // 兄弟副本：重組參數的出口會換掉舊的 --remote-control 值
        let sw = crate::settings::src_scan::prod_source(include_str!("switch.rs"));
        assert!(body(&sw, "pub(crate) fn rewrite_args_named(").contains("\"--remote-control\""), "重組參數要更新 --remote-control 的值");
        // 出口只有這三處呼叫（新增接回路徑沒接出口就紅，要加請同步這份清單與 docs/唯一出口.md）
        let users = [("auto_resume.rs", auto.matches("resume_name::resume_name").count()), ("partner_ops.rs", ops.matches("resume_name::resume_name(").count())];
        assert_eq!(users, [("auto_resume.rs", 2), ("partner_ops.rs", 1)], "resume_name 的呼叫點變了");
    }

    #[test]
    fn 使用者結束_asn_留記號_狀態檔壞了回空() {
        let d = tempfile::tempdir().unwrap();
        note_user_quit(d.path());
        assert!(d.path().join(QUIT_MARK).exists());
        assert!(read_status(d.path()).is_null());
        std::fs::write(d.path().join(STATUS_FILE), "壞").unwrap();
        assert!(read_status(d.path()).is_null());
    }
}
