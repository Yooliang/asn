//! 「替這台電腦安裝並登入 Claude Code」的對外入口（#628 第 4 段）。桌面按鈕與手機觸發的遠端指令都只能走這裡，
//! 本人簽章（登入憑證）不經過 asn-cli，也不經過夥伴能呼叫的任何指令：由視窗程式建一個「取權杖的函式」傳進來，
//! 要用的時候（登入網址送出前）才取，因為安裝要好幾分鐘，事先取好的權杖可能在安裝途中過期。
//! 整段在獨立的執行緒裡跑：登入要等手機貼回授權碼，過程用 `rt::block_on` 等後台，不能擋住也不能卡在非同步工作執行緒裡（會 panic）。
//!
//! 開始前先看這台電腦的現況，**已經好好的就不動它**：
//!   - 已裝好且正常（簽章有效、跑得出版本）：不下載、不重裝、不比版本（Claude 會自己更新，比了可能把新版降回頻道版本）；壞了才重裝
//!   - 已登入：一律不跑 `claude auth login`，直接回「已登入」（要換帳號走切換帳號）
//!   - 看不出登入狀態：停下來回報，不當成沒登入——寧可多按一次，也不蓋掉別人的登入

use super::claude_install::{BrokenKind, Existing};
use super::claude_login::LoginState;
use super::login::{Outcome, Phone, Step};
use super::phone::{SecretPhone, PURPOSE, PURPOSE_RELOGIN};
use crate::relay::Relay;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// 進度（給畫面或回報用；不帶任何網址、授權碼）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Checking,
    /// 開始安裝；`Some` ＝現有的 claude.exe 壞了才重裝，帶原因（本人要知道那支程式可能被換過）
    Installing(Option<BrokenKind>),
    /// 裝好了（或本來就好好的），帶版本號
    Installed(String),
    Login(Step),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Finish {
    Ready(String),
    Relogged(String),
    AlreadyReady(String),
    LoginHealthy,
    /// 剛裝好，但這台電腦本來就已經登入：沿用現有的登入，沒有跑登入
    InstalledKeptLogin(String),
    /// 這台沒辦法背景登入，請退回開終端機
    NeedTerminal(String),
    /// 人在這台電腦前按了「取消」（取消在每一步之間生效；正在下載或等手機貼授權碼的那一步會先做完）
    Cancelled,
    Declined,
    TimedOut,
    Failed(String),
}

/// 重新登入的固定句子（#1592）。回報到手機，不帶路徑、帳號、網址
pub const LOGIN_HEALTHY: &str = "這台電腦的 Claude 目前已經授權，不需要再授權";
pub const REFUSE_NOT_INSTALLED: &str = "這台電腦還沒安裝 Claude Code，重新登入不會替你安裝；要安裝請在這台電腦打開「允許從手機安裝並登入」";
pub const REFUSE_BROKEN: &str = "這台電腦的 Claude Code 看起來壞了，重新登入不會替你重新安裝；請在這台電腦上處理";
/// 現有的 Claude Code 版本沒能確認（#3238）：不是壞了，所以不重裝、不動現有的檔案；安裝並登入與重新登入都停在這一句
pub const UNKNOWN_TEXT: &str = "暫時無法確認這台電腦上的 Claude Code，請稍後再試";

impl Finish {
    pub fn tag(&self) -> &'static str {
        match self {
            Finish::Ready(_) | Finish::Relogged(_) => "已重新登入",
            Finish::AlreadyReady(_) | Finish::LoginHealthy => "登入正常",
            Finish::InstalledKeptLogin(_) => "沿用現有登入",
            Finish::NeedTerminal(_) => "需在終端機處理",
            Finish::Cancelled => "已取消",
            Finish::Declined => "手機拒絕",
            Finish::TimedOut => crate::err_code::TIMED_OUT,
            Finish::Failed(_) => "失敗",
        }
    }
}

/// 依壞掉的原因挑一句固定文字（不帶路徑與系統錯誤）：簽章不對、跑不起來各一句
fn by_broken(k: BrokenKind, bad_signature: &'static str, cannot_run: &'static str) -> &'static str {
    match k {
        BrokenKind::BadSignature => bad_signature,
        BrokenKind::CannotRun => cannot_run,
    }
}

/// 重裝的原因，固定文字（不帶路徑與系統錯誤）
fn replaced_before(k: BrokenKind) -> &'static str {
    by_broken(k, "這台電腦上的 Claude Code 看起來不是官方版本，將重新安裝", "這台電腦上的 Claude Code 跑不起來，將重新安裝")
}
/// 想重裝壞掉的 claude.exe 但沒裝成：那支程式還在原位，不能讓讀的人以為已經處理好了
fn replaced_failed(k: BrokenKind) -> &'static str {
    by_broken(k, "原本的 Claude Code 看起來不是官方版本，重新安裝失敗，那支程式還在原位，請先不要使用", "原本的 Claude Code 跑不起來，重新安裝失敗，那支程式還在原位")
}
fn replaced_after(k: BrokenKind) -> &'static str {
    by_broken(k, "這次是因為原本的 Claude Code 看起來不是官方版本才重新安裝的，那支程式可能被換過", "這次是因為原本的 Claude Code 跑不起來才重新安裝的")
}

/// 一次安裝並登入的結果。`replaced` ＝這次重裝了壞掉的 claude.exe（不管最後成功與否都要讓本人看到）
#[derive(Debug, PartialEq, Eq)]
pub struct Done {
    pub finish: Finish,
    pub replaced: Option<BrokenKind>,
    /// 這次有跑安裝而且成功（`replaced` 有值但這裡是 false ＝ 想重裝但沒裝成，壞掉的程式還在原位）
    pub installed: bool,
}

impl Done {
    /// 回報到手機的三個欄位：成功與否、固定句子的說明、重裝說明（沒重裝就是 None）
    pub fn report_fields(&self) -> (bool, String, Option<String>) {
        let j = self.to_json();
        (
            j["ok"].as_bool().unwrap_or(false),
            j["text"].as_str().unwrap_or("").to_string(),
            j["replaced"].as_str().map(|s| s.to_string()),
        )
    }

    pub fn to_json(&self) -> serde_json::Value {
        let mut v = self.finish.to_json();
        if let Some(k) = self.replaced {
            v["replaced"] = serde_json::json!(if self.installed { replaced_after(k) } else { replaced_failed(k) });
            v["replaced_kind"] = serde_json::json!(match k {
                BrokenKind::BadSignature => "bad_signature",
                BrokenKind::CannotRun => "cannot_run",
            });
        }
        v
    }
}

impl Event {
    /// 給畫面的進度（固定文字，不帶網址與授權碼）
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Event::Checking => json!({ "phase": "checking", "text": "正在確認這台電腦的現況" }),
            Event::Installing(None) => json!({ "phase": "installing", "text": "正在下載並驗證 Claude Code" }),
            Event::Installing(Some(k)) => json!({ "phase": "installing", "text": replaced_before(*k) }),
            Event::Installed(v) => json!({ "phase": "installed", "text": format!("Claude Code {v} 已就緒"), "version": v }),
            Event::Login(Step::WaitingUrl) => json!({ "phase": "login", "text": "正在取得登入網址" }),
            Event::Login(Step::UrlSent) => json!({ "phase": "login", "text": "登入網址已送到你的手機，請在手機上開啟並貼回授權碼" }),
            Event::Login(Step::CodeSent) => json!({ "phase": "login", "text": "已收到授權碼，正在登入" }),
            Event::Login(Step::CodeIncomplete) => json!({ "phase": "login", "text": "授權碼沒有貼完整，已再送一次到你的手機。請整串重新複製（中間的 # 也要）再貼" }),
            Event::Login(Step::Checking) => json!({ "phase": "login", "text": "正在確認登入結果" }),
        }
    }
}

impl Finish {
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Finish::Ready(v) => json!({ "phase": "done", "ok": true, "text": format!("Claude Code {v} 已安裝並登入"), "version": v }),
            Finish::Relogged(v) => json!({ "phase": "done", "ok": true, "text": format!("Claude Code {v} 已重新登入"), "version": v }),
            Finish::AlreadyReady(v) => json!({ "phase": "done", "ok": true, "already": true, "text": format!("這台電腦已經安裝 Claude Code {v} 並登入，沒有重新安裝或登入"), "version": v }),
            Finish::LoginHealthy => json!({ "phase": "done", "ok": true, "healthy": true, "text": LOGIN_HEALTHY }),
            Finish::InstalledKeptLogin(v) => json!({ "phase": "done", "ok": true, "kept_login": true, "text": format!("已安裝 Claude Code {v}，沿用這台電腦現有的登入"), "version": v }),
            Finish::NeedTerminal(t) => json!({ "phase": "done", "ok": false, "terminal": true, "text": t }),
            Finish::Cancelled => json!({ "phase": "done", "ok": false, "cancelled": true, "text": "已在這台電腦上取消" }),
            Finish::Declined => json!({ "phase": "done", "ok": false, "text": "你在手機上拒絕了這次登入" }),
            Finish::TimedOut => json!({ "phase": "done", "ok": false, "text": "等太久了，登入逾時" }),
            Finish::Failed(e) => json!({ "phase": "done", "ok": false, "text": e }),
        }
    }
}

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

/// 現在有沒有一輪安裝並登入在跑（手機要求進來時，先看這個，別去動正在跑的那一輪的小窗）
pub fn is_busy() -> bool {
    BUSY.load(Ordering::SeqCst)
}
/// 人在這台電腦前按了「取消」。只影響目前正在跑的那一次（下一次開始時清掉）
pub fn request_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}
fn is_cancelled() -> bool {
    CANCEL.load(Ordering::SeqCst)
}

/// 手機替這台登入裝置碼型 CLI（#933 PR-5b）也佔同一把鎖：和安裝並登入 Claude Code 不會同時跑。
/// 拿到時清掉上一次的「取消」；值丟掉（含 panic）就放鎖
#[derive(Debug)]
pub struct RemoteRound(#[allow(dead_code)] Busy);

pub fn begin_remote_round() -> Result<RemoteRound, String> {
    let b = Busy::take(&BUSY)?;
    CANCEL.store(false, Ordering::SeqCst);
    Ok(RemoteRound(b))
}

/// 人在這台電腦前按了「取消」（進度小窗的按鈕）
pub fn cancel_requested() -> bool {
    is_cancelled()
}

/// 同一時間只允許一個安裝並登入。取到的鎖交給執行緒，結束（含 panic）時放掉
#[derive(Debug)]
struct Busy(&'static AtomicBool);
impl Busy {
    fn take(flag: &'static AtomicBool) -> Result<Self, String> {
        if flag.swap(true, Ordering::SeqCst) {
            Err("已經有一個安裝或登入在進行，請等它結束".to_string())
        } else {
            Ok(Busy(flag))
        }
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 流程的幾個動作（測試時換成假的）
pub struct Steps<'a> {
    pub inspect: &'a dyn Fn() -> Existing,
    pub install: &'a dyn Fn() -> Result<String, String>,
    pub state: &'a dyn Fn() -> LoginState,
    /// 有人在這台電腦上按了取消？每一步開始前問一次
    pub cancelled: &'a dyn Fn() -> bool,
    /// PATH 上有沒有別的方式裝的 claude（只找路徑、不執行）。沒有原生安裝的 claude.exe 但 PATH 上有，就不再裝一份
    pub on_path: &'a dyn Fn() -> Option<String>,
    pub login: &'a dyn Fn(&dyn Phone, &dyn Fn(Step)) -> Outcome,
    /// 這台本機有沒有「登入已經失效」的證據（#1512 C）：有就回原因（只進 log）。只看本機，手機送來的任何東西都不算；
    /// `claude auth status` 說已登入時，只有這裡回 Some 才繼續用手機重新登入，否則照舊「已經登入好了」
    pub relogin_evidence: &'a dyn Fn() -> Option<&'static str>,
}

/// 核心流程：先看現況，沒裝好才安裝，沒登入才用手機登入
pub fn run_with(s: &Steps, phone: &dyn Phone, report: &dyn Fn(Event)) -> Done {
    report(Event::Checking);
    if (s.cancelled)() {
        return Done { finish: Finish::Cancelled, replaced: None, installed: false };
    }
    let mut replaced = None;
    let (version, installed_now) = match (s.inspect)() {
        Existing::Healthy(v) => (v, false),
        Existing::Missing if (s.on_path)().is_some() => {
            let p = (s.on_path)().unwrap_or_default();
            elog!("PATH 上已經有 claude（{p}），不重複安裝");
            return Done {
                // 路徑只進 log；回報（會存進後台、顯示到手機）用固定句子，不帶本機路徑與使用者名稱
                finish: Finish::NeedTerminal("這台電腦已經用別的方式裝了 Claude Code，請在終端機登入".to_string()),
                replaced: None,
                installed: false,
            };
        }
        Existing::Unknown(detail) => {
            // 沒讀完不是壞掉：重裝可能把使用者好好的（甚至自己更新過的）安裝換掉，所以停下來；細節只進 log
            elog!("現有的 claude.exe 的版本沒能確認，不重新安裝、不動它：{detail}");
            return Done { finish: Finish::Failed(UNKNOWN_TEXT.to_string()), replaced: None, installed: false };
        }
        Existing::Refused(text, detail) => {
            elog!("現有的 claude 不拿來登入，不動它：{detail}");
            return Done { finish: Finish::NeedTerminal(text.to_string()), replaced: None, installed: false };
        }
        // 這裡明列兩種：之後再多一種現況，編譯會逼著回來決定它該不該重裝
        existing @ (Existing::Missing | Existing::Broken(..)) => {
            if let Existing::Broken(k, detail) = &existing {
                // 原因不丟掉：寫 log、進度事件、結果都帶到
                elog!("現有的 claude.exe 不能用，將重新安裝官方版（{k:?}）：{detail}");
                replaced = Some(*k);
            }
            if (s.cancelled)() {
                return Done { finish: Finish::Cancelled, replaced, installed: false };
            }
            report(Event::Installing(replaced));
            match (s.install)() {
                Ok(v) => (v, true),
                Err(e) => return Done { finish: Finish::Failed(e), replaced, installed: false },
            }
        }
    };
    let finish = finish_after(s, phone, report, version, installed_now);
    Done { finish, replaced, installed: installed_now }
}

fn finish_after(s: &Steps, phone: &dyn Phone, report: &dyn Fn(Event), version: String, installed_now: bool) -> Finish {
    report(Event::Installed(version.clone()));
    if (s.cancelled)() {
        return Finish::Cancelled;
    }
    let state = (s.state)();
    // 已登入，但這台本機看到登入已經失效（#1512 C）：照樣用手機重新登入。證據只看本機，只在已登入時才問
    let relogin = matches!(state, LoginState::In)
        && match (s.relogin_evidence)() {
            Some(why) => {
                elog!("Claude 顯示已登入，但這台電腦看到登入已經失效（{why}），改用手機重新登入");
                true
            }
            None => false,
        };
    match state {
        LoginState::In if relogin => {}
        // 說法要和實際相符：本來就好才說「什麼都沒動」，剛裝完的要說裝了、沿用現有的登入
        LoginState::In if installed_now => return Finish::InstalledKeptLogin(version),
        LoginState::In => return Finish::AlreadyReady(version),
        LoginState::Unknown(why) => return Finish::Failed(format!("{why}。為了不蓋掉現有的登入，沒有繼續；請先在終端機確認登入狀態")),
        LoginState::Out => {}
    }
    if (s.cancelled)() {
        return Finish::Cancelled;
    }
    match (s.login)(phone, &|st| report(Event::Login(st))) {
        Outcome::Verified => Finish::Ready(version),
        Outcome::NeedTerminal(t) => Finish::NeedTerminal(t),
        Outcome::Declined => Finish::Declined,
        Outcome::TimedOut => Finish::TimedOut,
        Outcome::Failed(e) => Finish::Failed(e),
        Outcome::Cancelled => Finish::Cancelled,
    }
}

/// 重新登入（#1592）：只看現況、只重新登入，不安裝、不更新、不下載任何東西。
/// 沒裝好（沒有、壞掉）一律擋下並回固定句子；裝好了才看登入狀態：登入正常而且本機沒有失效的證據，回「目前已經授權，不需要再授權」；
/// 沒登入、或登入已失效（本機證據），才用手機重新登入；看不出登入狀態就停下來回報，不蓋掉現有的登入
pub fn run_relogin_with(s: &Steps, phone: &dyn Phone, report: &dyn Fn(Event)) -> Done {
    let done = |finish: Finish| Done { finish, replaced: None, installed: false };
    report(Event::Checking);
    if (s.cancelled)() {
        return done(Finish::Cancelled);
    }
    let version = match (s.inspect)() {
        Existing::Healthy(v) => v,
        Existing::Missing if (s.on_path)().is_some() => {
            elog!("重新登入：PATH 上已經有 claude，不處理");
            return done(Finish::NeedTerminal("這台電腦已經用別的方式裝了 Claude Code，請在終端機登入".to_string()));
        }
        Existing::Missing => return done(Finish::Failed(REFUSE_NOT_INSTALLED.to_string())),
        Existing::Broken(k, detail) => {
            elog!("重新登入：現有的 claude.exe 不能用，不處理（{k:?}）：{detail}");
            return done(Finish::Failed(REFUSE_BROKEN.to_string()));
        }
        Existing::Unknown(detail) => {
            elog!("重新登入：現有的 claude.exe 的版本沒能確認，先不處理：{detail}");
            return done(Finish::Failed(UNKNOWN_TEXT.to_string()));
        }
        Existing::Refused(text, detail) => {
            elog!("重新登入：現有的 claude 不拿來登入：{detail}");
            return done(Finish::NeedTerminal(text.to_string()));
        }
    };
    report(Event::Installed(version.clone()));
    if (s.cancelled)() {
        return done(Finish::Cancelled);
    }
    match (s.state)() {
        LoginState::In => match (s.relogin_evidence)() {
            Some(why) => elog!("重新登入：Claude 顯示已登入，但這台電腦看到登入已經失效（{why}），改用手機重新登入"),
            None => return done(Finish::LoginHealthy),
        },
        LoginState::Unknown(why) => return done(Finish::Failed(format!("{why}。為了不蓋掉現有的登入，沒有繼續；請先在終端機確認登入狀態"))),
        LoginState::Out => {}
    }
    if (s.cancelled)() {
        return done(Finish::Cancelled);
    }
    let finish = match (s.login)(phone, &|st| report(Event::Login(st))) {
        Outcome::Verified => Finish::Relogged(version),
        Outcome::NeedTerminal(t) => Finish::NeedTerminal(t),
        Outcome::Declined => Finish::Declined,
        Outcome::TimedOut => Finish::TimedOut,
        Outcome::Failed(e) => Finish::Failed(e),
        Outcome::Cancelled => Finish::Cancelled,
    };
    done(finish)
}

/// 取本人簽章的函式：由視窗程式建立（來源只有它的記憶體）。取不到（沒登入、換新失敗）回 None
pub type TokenFn = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// 開始安裝並登入 Claude Code（只有 Windows 有完整流程）。已經有一個在跑就**直接回錯**，不開執行緒也不送事件；
/// 否則在新的執行緒裡跑，立刻回來，結束時呼叫 `done` 一次。
/// 本機的登入失效證據（見 `Steps::relogin_evidence`）。桌面按鈕不給（回 None），手機觸發的那一條才給
pub type EvidenceFn = Arc<dyn Fn() -> Option<&'static str> + Send + Sync>;

pub fn start_claude(relay: Arc<Relay>, token: TokenFn, relogin_evidence: EvidenceFn, report: impl Fn(Event) + Send + 'static, done: impl FnOnce(Done) + Send + 'static) -> Result<(), String> {
    let round = Round { thread: "asn-agent-setup", purpose: PURPOSE, install: super::claude_install::install_here, flow: run_with };
    spawn_round(round, relay, token, relogin_evidence, report, done)
}

pub fn start_claude_relogin(relay: Arc<Relay>, token: TokenFn, relogin_evidence: EvidenceFn, report: impl Fn(Event) + Send + 'static, done: impl FnOnce(Done) + Send + 'static) -> Result<(), String> {
    let round = Round { thread: "asn-agent-relogin", purpose: PURPOSE_RELOGIN, install: || Err("重新登入不會安裝任何東西".to_string()), flow: run_relogin_with };
    spawn_round(round, relay, token, relogin_evidence, report, done)
}

/// 一輪要怎麼跑：執行緒名字、「安裝」這一步做什麼、整個流程走哪一支。由兩個入口各自決定；
/// 骨架（`spawn_round`）不認識任何安裝函式，要不要安裝完全看入口交進來的這份
#[derive(Clone, Copy)]
struct Round {
    thread: &'static str,
    purpose: &'static str,
    install: fn() -> Result<String, String>,
    flow: fn(&Steps, &dyn Phone, &dyn Fn(Event)) -> Done,
}

/// 兩個入口共用的骨架：先取鎖——已經有一個在跑就**直接回錯**，不開執行緒也不送事件——再在獨立的執行緒裡跑，結束時呼叫 `done` 一次
fn spawn_round(round: Round, relay: Arc<Relay>, token: TokenFn, relogin_evidence: EvidenceFn, report: impl Fn(Event) + Send + 'static, done: impl FnOnce(Done) + Send + 'static) -> Result<(), String> {
    let busy = Busy::take(&BUSY)?;
    CANCEL.store(false, Ordering::SeqCst);
    let spawned = std::thread::Builder::new().name(round.thread.into()).spawn(move || {
        let _busy = busy;
        let get = move || token();
        let phone = SecretPhone { purpose: round.purpose, be: relay.as_ref(), token: &get, cancelled: is_cancelled, poll: Duration::from_secs(2) };
        let steps = Steps {
            inspect: &super::claude_install::inspect_here,
            install: &round.install,
            state: &super::claude_login::login_state_here,
            cancelled: &is_cancelled,
            on_path: &|| super::claude_install::find_on_path().map(|p| p.to_string_lossy().into_owned()),
            login: &|p, r| super::claude_login::login_here(p, r),
            relogin_evidence: &|| relogin_evidence(),
        };
        done((round.flow)(&steps, &phone, &report));
    });
    spawned.map(|_| ()).map_err(|e| format!("無法開始：{e}"))
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod unknown_tests;
