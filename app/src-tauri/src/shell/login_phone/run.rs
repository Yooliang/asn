use super::words;
use crate::agent_setup::claude_login::{CaptureRunner, ClaudeLogin};
use crate::agent_setup::login::{run_login_with, Ask, Limits, LoginEngine, Outcome, Phone, Secret};
use crate::agent_setup::proc::{run_capture_env, PartnerSpawner, Spawner};
use crate::bridge::core::BridgeLog;
use crate::claude_login::Login;
use crate::device_id::DeviceKey;
use crate::device_relay::{self, Request, MAX_PLAIN};
use crate::relay::{CodePutErr, Relay};
use crate::secret_remote::requester::{request_secret, Failure, Opts};
use crate::secret_remote::wire::{TTL_MAX, TTL_MIN};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const PROGRAM: &str = "Claude Code 授權";
static CODE_HELD: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());

pub fn hold_code(node: &str, until: u64) {
    let mut held = CODE_HELD.lock().unwrap_or_else(|e| e.into_inner());
    held.retain(|(n, _)| n != node);
    held.push((node.to_string(), until));
}

pub fn code_held(program: &str, node: &str) -> bool {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs()).unwrap_or(0);
    program == PROGRAM && CODE_HELD.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(n, until)| n == node && *until > now)
}
pub const URL_TIMEOUT_TEXT: &str = "那台沒有準備好授權頁，按重來";
pub const TIMED_OUT_TEXT: &str = "等太久了，授權逾時，可以按重來";
pub const DECLINED_TEXT: &str = "你在手機上取消了授權";
pub const CANCELLED_TEXT: &str = "授權已取消";
pub const TOO_LONG_TEXT: &str = "那台產生的授權頁太長，沒辦法傳到手機，請到那台自己授權";
pub const NOT_BOUND_TEXT: &str = "那台還沒綁定帳號，請先在那台執行 asn-bridge login";
pub const SEND_FAILED_TEXT: &str = "無法把授權請求送到你的手機（網路或後台的問題），請稍後按重來";
pub const SENT_LOST_TEXT: &str = "你已經送出授權碼，但剛好斷線，那台沒收到，請按重來";
pub const GONE_TEXT: &str = "這個授權要求已經過期或被取代了，請在手機重新發起";
pub const WRONG_HOME_TEXT: &str = "授權到了別的資料夾，那台的夥伴還是沒有授權。請到那台檢查 Claude 的設定資料夾";
pub const SAVE_FAILED_TEXT: &str = "授權成功了，但沒能存進那台的帳號庫，之後在手機上切換帳號會受影響。請到那台檢查帳號庫資料夾的權限和剩餘空間，再按重來";
pub const KEEP_FAILED_TEXT: &str = "那台正在用的帳號沒能先存進帳號庫，為免被新的授權蓋掉，這次先不授權。請到那台檢查帳號庫資料夾的權限和剩餘空間，再按重來";
pub const DONE_TEXT: &str = "授權完成，那台的 Claude 可以用了";
const CODE_AGAIN: &str = "授權碼沒有貼完整：請回授權頁把授權碼整串重新複製（中間的 # 也要），再貼一次";

pub fn purpose_for(short_id: &str, again: bool) -> String {
    if again {
        format!("{CODE_AGAIN}（編號 {short_id}）")
    } else {
        format!("替那台授權 Claude Code：開啟授權頁，再貼上頁面顯示的授權碼（編號 {short_id}）")
    }
}

pub fn new_short_id() -> Result<String, &'static str> {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 6];
    ring::rand::SystemRandom::new().fill(&mut b).map_err(|_| "產生編號失敗")?;
    Ok(crate::hex_lower::hex_of(&b))
}

pub struct RelayPhone {
    pub relay: Arc<Relay>,
    pub key: DeviceKey,
    pub req: Request,
    pub short_id: String,
    pub code_exp: i64,
    pub poll: Duration,
    pub log: Arc<BridgeLog>,
}

impl RelayPhone {
    fn send_url(&self, url: &str) -> Result<(), Ask> {
        let n = device_relay::plain_len(url, &self.short_id, self.code_exp);
        if n > MAX_PLAIN {
            self.log.line(&format!("login-phone: sealed plain length {n} over limit {MAX_PLAIN}, nothing sent"));
            return Err(Ask::Failed(TOO_LONG_TEXT.to_string()));
        }
        let sealed = device_relay::seal(&self.req, url, &self.short_id, self.code_exp, &self.key).map_err(|e| {
            self.log.line(&format!("login-phone: seal failed: {e}"));
            Ask::Failed(TOO_LONG_TEXT.to_string())
        })?;
        for tries in 1..=3 {
            match crate::rt::block_on(self.relay.setup_code_put(&self.req.rid, &sealed)) {
                Ok(()) => return Ok(()),
                Err(CodePutErr::Gone) => return Err(Ask::Failed(GONE_TEXT.to_string())),
                Err(CodePutErr::Other(e)) => {
                    self.log.line(&format!("login-phone: code_put failed (try {tries}): {e}"));
                    if tries == 3 {
                        return Err(Ask::Failed(SEND_FAILED_TEXT.to_string()));
                    }
                    std::thread::sleep(self.poll);
                }
            }
        }
        Err(Ask::Failed(SEND_FAILED_TEXT.to_string()))
    }

    fn secret(&self, again: bool, wait: Duration) -> Ask {
        let secs = wait.as_secs();
        if secs < TTL_MIN {
            return Ask::TimedOut;
        }
        let mut opts = Opts::new(PROGRAM, &purpose_for(&self.short_id, again));
        opts.ttl_secs = secs.min(TTL_MAX);
        opts.poll = self.poll;
        match crate::rt::block_on(request_secret(self.relay.as_ref(), &opts, &mut |_| {})) {
            Ok(bytes) => {
                let Ok(text) = std::str::from_utf8(&bytes) else { return Ask::Failed(words::CODE_NOT_TEXT.to_string()) };
                let text = text.trim();
                if text.is_empty() || text.chars().any(|c| c.is_control()) {
                    return Ask::Failed(words::CODE_BAD_TEXT.to_string());
                }
                Ask::Code(Secret::new(text.to_string()))
            }
            Err(Failure::Denied) => Ask::Declined,
            Err(Failure::Expired) => Ask::TimedOut,
            Err(Failure::Cancelled) => Ask::Cancelled,
            Err(Failure::Backend(e)) if e.contains("not_owned") => Ask::Failed(NOT_BOUND_TEXT.to_string()),
            Err(Failure::Backend(e)) => {
                self.log.line(&format!("login-phone: phone request failed: {}", crate::err_code::strip_code(&e)));
                Ask::Failed(SEND_FAILED_TEXT.to_string())
            }
            Err(Failure::SentButLost) => Ask::Failed(SENT_LOST_TEXT.to_string()),
            Err(Failure::DecryptFailed) => Ask::Failed(words::CODE_UNREADABLE_TEXT.to_string()),
        }
    }
}

impl Phone for RelayPhone {
    fn ask_code(&self, url: &str, wait: Duration) -> Ask {
        if let Err(a) = self.send_url(url) {
            return a;
        }
        self.secret(false, wait)
    }

    fn ask_code_again(&self, _url: &str, wait: Duration) -> Ask {
        self.secret(true, wait)
    }
}

struct EnvCapture(Vec<(String, String)>);

impl CaptureRunner for EnvCapture {
    fn run(&self, exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        run_capture_env(exe, args, timeout, &self.0)
    }
}

struct Unused;

impl CaptureRunner for Unused {
    fn run(&self, _e: &Path, _a: &[&str], _t: Duration) -> Result<(i32, String), String> {
        Err("not used".to_string())
    }
}

pub struct PhoneEngine {
    pub exe: PathBuf,
    pub env: Vec<(String, String)>,
    pub home: PathBuf,
    pub cfg_env: Option<OsString>,
    pub status_polls: u32,
    pub status_every: Duration,
    pub log: Arc<BridgeLog>,
}

impl LoginEngine for PhoneEngine {
    fn exe(&self) -> PathBuf {
        self.exe.clone()
    }

    fn args(&self) -> Vec<&'static str> {
        ClaudeLogin { exe: self.exe.clone(), runner: &Unused }.args()
    }

    fn find_url(&self, line: &str) -> Option<String> {
        crate::agent_setup::claude_login::url_in_line(line)
    }

    fn invalid_code_hint(&self, line: &str) -> bool {
        ClaudeLogin { exe: self.exe.clone(), runner: &Unused }.invalid_code_hint(line)
    }

    fn incomplete_code_hint(&self, line: &str) -> Option<&'static str> {
        ClaudeLogin { exe: self.exe.clone(), runner: &Unused }.incomplete_code_hint(line)
    }

    fn failure_words(&self, line: &str) -> Option<&'static str> {
        ClaudeLogin { exe: self.exe.clone(), runner: &Unused }.failure_words(line)
    }

    fn check_login(&self) -> Result<bool, String> {
        let runner = EnvCapture(self.env.clone());
        let mut seen_in = false;
        for i in 0..self.status_polls.max(1) {
            let state = crate::agent_setup::claude_login::login_state(&self.exe, &runner);
            if state == crate::agent_setup::claude_login::LoginState::In {
                seen_in = true;
                break;
            }
            if i + 1 < self.status_polls {
                std::thread::sleep(self.status_every);
            }
        }
        if !seen_in {
            return Ok(false);
        }
        match crate::headless_acct::read_in(&self.home, self.cfg_env.clone()) {
            Login::In(email) => match crate::claude_accounts::save_after_phone_login(&self.home) {
                Ok(info) if info.email.eq_ignore_ascii_case(&email) => Ok(true),
                Ok(info) => {
                    self.log.line(&format!("login-phone: saved account {} is not the authorized account {email}", info.email));
                    Err(SAVE_FAILED_TEXT.to_string())
                }
                Err(e) => {
                    self.log.line(&format!("login-phone: cannot save authorized account into the library: {e}"));
                    Err(SAVE_FAILED_TEXT.to_string())
                }
            },
            other => {
                self.log.line(&format!("login-phone: status says logged in but the partner home shows {}", if matches!(other, Login::NotLoggedIn) { "no account" } else { "unreadable login file" }));
                Err(WRONG_HOME_TEXT.to_string())
            }
        }
    }
}

pub fn keep_current(home: &Path, cfg_env: Option<OsString>, who: &dyn Fn(&[u8]) -> crate::claude_accounts::Lookup, log: &BridgeLog) -> Result<(), String> {
    use crate::claude_accounts::{AccErr, AutoOutcome};
    if let Err(e) = std::fs::read_to_string(crate::claude_login::live_json_path(home, cfg_env.clone())) {
        if !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData) {
            log.line(&format!("login-phone: cannot open the current login info before authorization: {e}"));
            return Err(KEEP_FAILED_TEXT.to_string());
        }
    }
    match crate::headless_acct::read_in(home, cfg_env) {
        Login::In(_) => {}
        Login::NotLoggedIn => return Ok(()),
        Login::Unreadable(why) => {
            log.line(&format!("login-phone: current login unreadable before authorization, nothing to keep: {why}"));
            return Ok(());
        }
    }
    match crate::claude_accounts::keep_before_phone_login(home, who) {
        Ok(AutoOutcome::Added(_)) => {
            log.line("login-phone: current account was not in the library, saved before authorization");
            Ok(())
        }
        Ok(_) => Ok(()),
        Err(e @ (AccErr::NoLogin | AccErr::Corrupt(_))) => {
            log.line(&format!("login-phone: current login cannot be saved, authorization goes on: {e}"));
            Ok(())
        }
        Err(e) => {
            log.line(&format!("login-phone: cannot save current account before authorization: {e}"));
            Err(KEEP_FAILED_TEXT.to_string())
        }
    }
}

pub fn report_of(outcome: &Outcome) -> (bool, String) {
    match outcome {
        Outcome::Verified => (true, DONE_TEXT.to_string()),
        Outcome::NeedTerminal(_) => (false, URL_TIMEOUT_TEXT.to_string()),
        Outcome::Declined => (false, DECLINED_TEXT.to_string()),
        Outcome::TimedOut => (false, TIMED_OUT_TEXT.to_string()),
        Outcome::Cancelled => (false, CANCELLED_TEXT.to_string()),
        Outcome::Failed(e) => (false, words::for_failure(e).to_string()),
    }
}

pub struct Plan {
    pub busy: Arc<std::sync::atomic::AtomicBool>,
    pub engine: PhoneEngine,
    pub spawner: PartnerSpawner,
    pub phone: RelayPhone,
    pub limits: Limits,
    pub log: Arc<BridgeLog>,
}

pub fn run_with(busy: &std::sync::atomic::AtomicBool, engine: &dyn LoginEngine, spawner: &dyn Spawner, phone: &dyn Phone, limits: &Limits, log: &BridgeLog) -> (bool, String) {
    let outcome = run_login_with(busy, engine, spawner, phone, limits, &|step| log.line(&format!("login-phone: step {step:?}")));
    log.line(&format!("login-phone: outcome {}", outcome_tag(&outcome)));
    if let Outcome::Failed(original) = &outcome {
        log.line(&format!("login-phone: failure original: {original}"));
    }
    report_of(&outcome)
}

pub async fn run(plan: Plan) -> (bool, String) {
    let joined = tokio::task::spawn_blocking(move || {
        let Plan { busy, engine, spawner, phone, limits, log } = plan;
        run_with(&busy, &engine, &spawner, &phone, &limits, &log)
    })
    .await;
    joined.unwrap_or((false, words::INTERRUPTED_TEXT.to_string()))
}

fn outcome_tag(o: &Outcome) -> &'static str {
    match o {
        Outcome::Verified => "verified",
        Outcome::NeedTerminal(_) => "no-url",
        Outcome::Declined => "declined",
        Outcome::TimedOut => "timed-out",
        Outcome::Cancelled => "cancelled",
        Outcome::Failed(_) => "failed",
    }
}
