
#[cfg(any(not(unix), test))]
use super::authenticode::SignatureCheck;
#[cfg(not(unix))]
use super::authenticode::SystemSignatureCheck;
#[cfg(any(not(unix), test))]
use crate::claude_install::EXPECTED_SIGNER;
use super::login::{Limits, LoginEngine, Outcome, Phone, Step};
use super::proc::{reap_stale, run_capture, RealSpawner};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 登入網址只收這些網域（含子網域）的 https
const ALLOWED_HOSTS: [&str; 3] = ["claude.ai", "claude.com", "anthropic.com"];
const STATUS_TIMEOUT: Duration = Duration::from_secs(30);

/// 網址的主機是不是官方網域：只收 https、不帶帳號密碼、埠只能是 443、主機要是白名單網域本身或其子網域
pub fn host_allowed(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    if url.chars().any(|c| c.is_whitespace() || c.is_control() || !c.is_ascii() || c == '\\') {
        return false;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = match authority.split_once(':') {
        Some((h, port)) if port == "443" => h,
        Some(_) => return false,
        None => authority,
    };
    let host = host.to_ascii_lowercase();
    ALLOWED_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// 完整的 OAuth 授權網址一定有這幾個參數；少了任何一個（例如網址被折行截斷）就不當成登入網址，退回開終端機
const REQUIRED_PARAMS: [&str; 4] = ["client_id", "redirect_uri", "state", "code_challenge"];

fn has_required_params(url: &str) -> bool {
    let Some((_, q)) = url.split_once('?') else { return false };
    let q = q.split('#').next().unwrap_or("");
    REQUIRED_PARAMS.iter().all(|k| q.split('&').any(|kv| kv.split('=').next() == Some(*k) && kv.len() > k.len() + 1))
}

/// 啟動登入時帶的環境變數（#2517）：Claude Code 2.1.332 起預設印「縮短版」登入網址
/// （`https://claude.ai/oauth/authorize?<代號>`，沒有 client_id 等參數名稱），帶這個變數才印完整網址。舊版 Claude 會忽略它
pub const LOGIN_ENV: [(&str, &str); 1] = [("CLAUDE_CODE_FULL_SIGN_IN_LINK", "1")];

/// 縮短版登入網址的保險（#2517）：萬一環境變數沒生效。只收 `claude.ai` 本身（不含子網域）、路徑正好是 `/oauth/authorize`、
/// 開頭段夠長（縮短版＝短代號＋43 字的 code_challenge，至少 44 字；短於這個多半是被截斷）
const SHORT_LINK_MIN_QUERY: usize = 44;

fn is_short_sign_in_link(url: &str) -> bool {
    let Some(q) = url.strip_prefix("https://claude.ai/oauth/authorize?") else { return false };
    // 縮短版的開頭是一段沒有「名稱=」的代號（後面才可能接 &login_hint=…）；開頭就是「名稱=」的是完整版的寫法，參數不齊就照舊不收
    // 字元集照 2.1.332 的程式（西川讀程式字串確認）：開頭段只有英數與 - _；第一個 & 之後是 URLSearchParams 的輸出，另有 . * + % & =
    let (head, tail) = q.split_once('&').unwrap_or((q, ""));
    head.len() >= SHORT_LINK_MIN_QUERY
        && head.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        && tail.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '*' | '+' | '%' | '&' | '='))
}

/// 一行輸出裡的第一個登入網址（去掉結尾的標點與括號）；第一個 https 不是官方網域、或參數不齊（可能被截斷）就整行不要，不去挑後面的
pub fn url_in_line(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let tok: String = line[start..].chars().take_while(|c| !c.is_whitespace()).collect();
    let tok = tok.trim_end_matches(['.', ',', ')', ']', '>', '"', '\'', ';']).to_string();
    (host_allowed(&tok) && (has_required_params(&tok) || is_short_sign_in_link(&tok))).then_some(tok)
}

/// 取一個短命令的輸出與結束碼；真的環境走 `run_capture`，測試用假的
pub trait CaptureRunner {
    fn run(&self, exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String>;
}

pub struct RealCapture;
impl CaptureRunner for RealCapture {
    fn run(&self, exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        run_capture(exe, args, timeout)
    }
}

pub struct ClaudeLogin<'a> {
    pub exe: PathBuf,
    pub runner: &'a dyn CaptureRunner,
}

const COULD_NOT: &str = "couldn't log in: ";
const NOT_ACCEPTED: &str = "that code wasn't accepted";
const NO_WAY_OUT: [&str; 9] = ["enotfound", "eai_again", "econnrefused", "econnreset", "etimedout", "enetunreach", "ehostunreach", "certificate", "timeout"];
pub(crate) const NO_NETWORK: &str = "這台電腦連不到 Claude 的登入服務，請確認這台電腦的網路，再試一次";
pub(crate) const SERVICE_BUSY: &str = "Claude 的登入服務現在忙不過來，請過幾分鐘再試一次";

impl LoginEngine for ClaudeLogin<'_> {
    fn exe(&self) -> PathBuf {
        self.exe.clone()
    }

    fn args(&self) -> Vec<&'static str> {
        vec!["auth", "login", "--claudeai"]
    }

    fn find_url(&self, line: &str) -> Option<String> {
        url_in_line(line)
    }

    fn invalid_code_hint(&self, line: &str) -> bool {
        let l = line.to_lowercase();
        if let Some((_, why)) = l.split_once(COULD_NOT) {
            return why.starts_with(NOT_ACCEPTED) || why.contains("status code 400");
        }
        l.contains("invalid code") || l.contains("oauth error") || l.contains("expired") || l.contains("login failed") || l.contains("status code 400")
    }

    fn failure_words(&self, line: &str) -> Option<&'static str> {
        let l = line.to_lowercase();
        let (_, why) = l.split_once(COULD_NOT)?;
        if NO_WAY_OUT.iter().any(|w| why.contains(w)) {
            return Some(NO_NETWORK);
        }
        let status = why.split_once("status code ")?.1;
        (status.starts_with('5') || status.starts_with("429")).then_some(SERVICE_BUSY)
    }

    fn incomplete_code_hint(&self, line: &str) -> Option<&'static str> {
        line.to_lowercase().contains("look like the full code").then_some("That doesn't look like the full code")
    }

    fn check_login(&self) -> Result<bool, String> {
        let (code, out) = self.runner.run(&self.exe, &["auth", "status"], STATUS_TIMEOUT).map_err(|e| format!("問不出登入狀態：{e}"))?;
        if code != 0 {
            return Ok(false);
        }
        // 結束碼 0 還不夠：輸出必須是 JSON，登入方式是 claude.ai（不是 API 計費等別的方式），有 loggedIn 欄位時必須為 true。
        // 輸出不是 JSON（格式可能改了）就說「無法確認」，不當成已登入
        let v: serde_json::Value = serde_json::from_str(out.trim()).map_err(|_| "無法確認登入狀態（輸出格式不認得）".to_string())?;
        if v.get("loggedIn").and_then(|x| x.as_bool()) == Some(false) {
            return Ok(false);
        }
        Ok(v.get("authMethod").and_then(|x| x.as_str()) == Some("claude.ai"))
    }
}

/// 登入前先看這台電腦現在的登入狀態。已登入的電腦**不重新登入**（會動到正在用的帳號）；看不懂就說看不懂，不當成沒登入
#[derive(Debug, PartialEq, Eq)]
pub enum LoginState {
    In,
    Out,
    Unknown(String),
}

/// `claude auth status` 的輸出。實測（空設定資料夾）：未登入時結束碼 1、輸出仍是 JSON 且 `loggedIn: false`；已登入結束碼 0、`loggedIn: true`。
/// 所以以 JSON 的 `loggedIn` 為準，不看結束碼；已登入卻結束碼不是 0、或沒有 `loggedIn` 欄位、或不是 JSON，都算看不懂
pub fn parse_status(code: i32, out: &str) -> LoginState {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(out.trim()) else {
        return LoginState::Unknown(format!("登入狀態的輸出格式不認得（結束碼 {code}）"));
    };
    match v.get("loggedIn").and_then(|x| x.as_bool()) {
        Some(false) => LoginState::Out,
        Some(true) if code == 0 => LoginState::In,
        Some(true) => LoginState::Unknown(format!("登入狀態自相矛盾（說已登入，結束碼卻是 {code}）")),
        None => LoginState::Unknown("登入狀態的輸出沒有 loggedIn 欄位".to_string()),
    }
}

pub fn login_state(exe: &Path, runner: &dyn CaptureRunner) -> LoginState {
    match runner.run(exe, &["auth", "status"], STATUS_TIMEOUT) {
        Ok((code, out)) => parse_status(code, &out),
        Err(e) => LoginState::Unknown(format!("問不出登入狀態：{e}")),
    }
}

/// 偵測到的那支 claude（`resolve_binary`：PATH、官方安裝位置）的登入狀態；找不到執行檔當作還沒登入。
/// 以前只認 `~/.local/bin/claude.exe`，用別的方式裝在 PATH 上的 claude 會被當成沒登入（#1548）
pub fn login_state_of(found: Option<PathBuf>, runner: &dyn CaptureRunner) -> LoginState {
    match found {
        Some(exe) => login_state(&exe, runner),
        None => LoginState::Out,
    }
}

/// 真的環境的登入狀態（沒有 claude 當作還沒登入）
pub fn login_state_here() -> LoginState {
    login_state_of(crate::agent_tools::resolve_binary("claude"), &RealCapture)
}

#[cfg(any(not(unix), test))]
pub fn precheck_exe(exe: &Path, sig: &dyn SignatureCheck) -> Result<(), String> {
    let who = sig.signer(exe).map_err(|e| format!("claude.exe 的數位簽章沒通過，沒有開始登入：{e}"))?;
    if who != EXPECTED_SIGNER {
        return Err("claude.exe 的簽署者不是 Anthropic, PBC，沒有開始登入".to_string());
    }
    Ok(())
}

#[cfg(not(unix))]
fn login_exe_here() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).ok_or("找不到使用者資料夾")?;
    let exe = home.join(".local").join("bin").join("claude.exe");
    if !exe.exists() {
        return Err("還沒有安裝 Claude Code，請先安裝".to_string());
    }
    precheck_exe(&exe, &SystemSignatureCheck)?;
    Ok(exe)
}

#[cfg(unix)]
fn login_exe_here() -> Result<PathBuf, String> {
    crate::claude_install::safe_exe_here().map_err(not_usable)
}

#[cfg(unix)]
fn not_usable(e: crate::claude_install::Existing) -> String {
    use crate::claude_install::Existing;
    match e {
        Existing::Refused(text, _) => text.to_string(),
        Existing::Missing => "還沒有安裝 Claude Code，請先安裝".to_string(),
        _ => "這台電腦的 Claude Code 跑不起來".to_string(),
    }
}

pub fn login_here(phone: &dyn Phone, report: &dyn Fn(Step)) -> Outcome {
    let exe = match login_exe_here() {
        Ok(p) => p,
        Err(e) => return Outcome::Failed(e),
    };
    login_with(exe, crate::identity::relay_home().join("setup").join("login.pid"), phone, report)
}

fn login_with(exe: PathBuf, pid_file: PathBuf, phone: &dyn Phone, report: &dyn Fn(Step)) -> Outcome {
    if reap_stale(&pid_file) {
        elog!("已結束上次留下的登入程序");
    }
    let eng = ClaudeLogin { exe, runner: &RealCapture };
    let sp = RealSpawner { pid_file: Some(pid_file), env: LOGIN_ENV.to_vec() };
    super::login::run_login(&eng, &sp, phone, &Limits::default(), report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn 登入狀態_以_json_的_loggedin_為準() {
        // 實測：未登入結束碼 1 但輸出是 JSON
        assert_eq!(parse_status(1, r#"{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}"#), LoginState::Out);
        assert_eq!(parse_status(0, r#"{"loggedIn":true,"authMethod":"claude.ai"}"#), LoginState::In);
        // 別種登入方式（例如 API 金鑰）也是已登入：不能被覆蓋
        assert_eq!(parse_status(0, r#"{"loggedIn":true,"authMethod":"api_key"}"#), LoginState::In);
        for (code, out) in [(0, "Not logged in"), (1, ""), (0, "{}"), (0, r#"{"loggedIn":"yes"}"#), (1, r#"{"loggedIn":true}"#), (2, "panic: x")] {
            assert!(matches!(parse_status(code, out), LoginState::Unknown(_)), "{code} {out:?}");
        }
    }

    #[test]
    fn 登入狀態_指令跑不起來_算看不懂() {
        struct Boom;
        impl CaptureRunner for Boom {
            fn run(&self, _e: &Path, _a: &[&str], _t: Duration) -> Result<(i32, String), String> {
                Err("逾時".to_string())
            }
        }
        assert!(matches!(login_state(Path::new("claude.exe"), &Boom), LoginState::Unknown(_)));
    }

    #[test]
    fn 網域只收官方_https() {
        for ok in [
            "https://claude.ai/oauth/authorize?x=1",
            "https://www.claude.ai/a",
            "https://platform.claude.com/oauth/authorize",
            "https://console.anthropic.com/oauth",
            "https://claude.ai:443/x",
            "https://CLAUDE.AI/x",
            "https://claude.ai",
        ] {
            assert!(host_allowed(ok), "{ok}");
        }
        for bad in [
            "http://claude.ai/x",
            "https://claude.ai.evil.com/x",
            "https://evilclaude.ai/x",
            "https://claude.ai@evil.com/x",
            "https://evil.com/claude.ai",
            "https://evil.com?x=claude.ai",
            "https://claude.ai:8443/x",
            "https://claude.ai\\@evil.com/x",
            "https://claude。ai/x",
            "https://",
            "https:///claude.ai",
            "https://claude.ai./x",
            "ftp://claude.ai/x",
            "claude.ai",
            "https://claude.ai/x y",
        ] {
            assert!(!host_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn 從一行輸出找出網址() {
        let q = "client_id=C&redirect_uri=R&state=S&code_challenge=H";
        assert_eq!(url_in_line(&format!("Open this URL: https://claude.ai/oauth/authorize?{q}.")).as_deref(), Some(format!("https://claude.ai/oauth/authorize?{q}").as_str()));
        assert_eq!(url_in_line(&format!("(https://claude.ai/x?{q})")).as_deref(), Some(format!("https://claude.ai/x?{q}").as_str()));
        assert_eq!(url_in_line(&format!("Visit https://evil.example/claude.ai?{q} now")), None);
        assert_eq!(url_in_line("沒有網址"), None);
        // 同一行有壞網址在前、好網址在後：只看第一個 https，不挑後面的
        assert_eq!(url_in_line(&format!("https://evil.example/ https://claude.ai/x?{q}")), None);
    }

    #[test]
    fn 參數不齊的網址不收_可能被折行截斷() {
        // 網域對、但少了參數（長網址被折行時第一段就是這樣）→ 不當成登入網址
        for cut in [
            "https://claude.ai/oauth/authorize?code=true&client_id=C&redirect_uri=R",
            "https://claude.ai/oauth/authorize?client_id=C&redirect_uri=R&state=S",
            "https://claude.ai/oauth/authorize",
            "https://claude.ai/oauth/authorize?client_id=&redirect_uri=R&state=S&code_challenge=H",
            "https://claude.ai/oauth/authorize?client_id=C&redirect_uri=R&state=S&code_challenge",
        ] {
            assert_eq!(url_in_line(cut), None, "{cut}");
        }
        // 參數齊全（順序、多的參數不影響）
        assert!(url_in_line("https://claude.ai/o?code_challenge=H&state=S&client_id=C&redirect_uri=R&x=1").is_some());
        // 值裡有 key 名稱不算
        assert_eq!(url_in_line("https://claude.ai/o?x=client_id&y=redirect_uri&z=state&w=code_challenge"), None);
    }

    #[test]
    fn _2517_啟動登入時帶印完整網址的環境變數() {
        assert_eq!(LOGIN_ENV, [("CLAUDE_CODE_FULL_SIGN_IN_LINK", "1")]);
        // 正式的登入入口要把它交給啟動程序
        let body = crate::settings::src_scan::prod_source(include_str!("claude_login_flow.rs"));
        let here = &body[body.find("pub fn login_here").expect("有 login_here")..];
        assert!(here.contains("env: LOGIN_ENV.to_vec()"), "login_here 啟動登入時要帶 LOGIN_ENV");
        let proc = crate::settings::src_scan::prod_source(include_str!("../../agent_setup/proc.rs"));
        assert!(proc.contains(".envs(self.env.iter().copied())"), "RealSpawner 要把 env 交給子程序");
    }

    #[test]
    fn _2517_完整版照收_縮短版只在_claude_ai_授權頁且夠長才收() {
        // 2.1.332 帶了環境變數後印的完整版（假值）
        assert!(url_in_line("https://claude.com/cai/oauth/authorize?code=true&client_id=C&response_type=code&redirect_uri=R&scope=S&code_challenge=H&code_challenge_method=S256&state=ST").is_some());
        // 縮短版（假值：代號＋43 字）：保險，環境變數沒生效時也認得
        let short = format!("https://claude.ai/oauth/authorize?AbCd12{}", "x".repeat(43));
        assert_eq!(url_in_line(&short).as_deref(), Some(short.as_str()));
        assert!(url_in_line(&format!("{short}&login_hint=a%40b.c")).is_some());
        // 尾段是 URLSearchParams 的輸出：空白會變 +，也可能有 *
        assert!(url_in_line(&format!("{short}&scope=a+b*c&login_hint=x")).is_some());
        // 剛好 43 字（少了短代號）不收
        assert_eq!(url_in_line(&format!("https://claude.ai/oauth/authorize?{}", "x".repeat(43))), None);
        // 開頭段不能有 . ~ % 等字元
        assert_eq!(url_in_line(&format!("https://claude.ai/oauth/authorize?{}.x", "x".repeat(50))), None);
        // 縮短版的保險不放到別的網域、別的路徑，也不收太短（可能被截斷）或有怪字元的
        for bad in [
            format!("https://claude.com/oauth/authorize?{}", "x".repeat(50)),
            format!("https://www.claude.ai/oauth/authorize?{}", "x".repeat(50)),
            format!("https://claude.ai/oauth/authorizeX?{}", "x".repeat(50)),
            format!("https://claude.ai/settings?{}", "x".repeat(50)),
            "https://claude.ai/oauth/authorize?short".to_string(),
            format!("https://claude.ai/oauth/authorize?{}<x>", "x".repeat(50)),
        ] {
            assert_eq!(url_in_line(&bad), None, "{bad}");
        }
    }

    struct FakeCapture {
        r: RefCell<Result<(i32, String), String>>,
        seen: RefCell<Vec<Vec<String>>>,
    }
    impl CaptureRunner for FakeCapture {
        fn run(&self, _exe: &Path, args: &[&str], _t: Duration) -> Result<(i32, String), String> {
            self.seen.borrow_mut().push(args.iter().map(|s| s.to_string()).collect());
            self.r.borrow().clone()
        }
    }
    fn eng(fc: &FakeCapture) -> ClaudeLogin<'_> {
        ClaudeLogin { exe: PathBuf::from("claude.exe"), runner: fc }
    }
    fn mk(r: Result<(i32, String), String>) -> FakeCapture {
        FakeCapture { r: RefCell::new(r), seen: RefCell::new(vec![]) }
    }

    #[test]
    fn 登入後確認_結束碼與登入方式() {
        let fc = mk(Ok((0, r#"{"loggedIn":true,"authMethod":"claude.ai"}"#.into())));
        assert_eq!(eng(&fc).check_login(), Ok(true));
        assert_eq!(fc.seen.borrow()[0], vec!["auth".to_string(), "status".to_string()]);
        assert_eq!(eng(&mk(Ok((1, "".into())))).check_login(), Ok(false), "結束碼 1＝沒登入");
        assert_eq!(eng(&mk(Ok((0, r#"{"authMethod":"api_key"}"#.into())))).check_login(), Ok(false), "不是 claude.ai 的登入方式不算");
        assert!(eng(&mk(Ok((0, "Logged in".into())))).check_login().is_err(), "輸出不是 JSON：無法確認，不當成已登入");
        assert_eq!(eng(&mk(Ok((0, r#"{"loggedIn":false,"authMethod":"claude.ai"}"#.into())))).check_login(), Ok(false), "loggedIn 為 false 不算");
        assert_eq!(eng(&mk(Ok((0, r#"{"loggedIn":true}"#.into())))).check_login(), Ok(false), "沒寫登入方式不算");
        assert!(eng(&mk(Err("跑太久".into()))).check_login().is_err());
    }

    #[test]
    fn 登入指令固定_不用長效權杖的登入方式() {
        let fc = mk(Ok((0, String::new())));
        assert_eq!(eng(&fc).args(), vec!["auth", "login", "--claudeai"]);
        // 禁用清單：會印出或接收長效權杖的做法不能出現在這支引擎的正式程式碼
        let src = include_str!("claude_login_flow.rs");
        let body = &crate::settings::src_scan::prod_source(src);
        for banned in [["setup", "-token"].concat(), ["CLAUDE_CODE_", "OAUTH_TOKEN"].concat(), ["ANTHROPIC_", "API_KEY"].concat()] {
            assert!(!body.contains(&banned), "不能用 {banned}");
        }
    }

    struct FakeSig(Result<String, String>);
    impl SignatureCheck for FakeSig {
        fn signer(&self, _p: &Path) -> Result<String, String> {
            self.0.clone()
        }
    }

    #[test]
    fn 開始登入前先確認_claude_exe_是官方的() {
        let p = Path::new("claude.exe");
        assert!(precheck_exe(p, &FakeSig(Ok(EXPECTED_SIGNER.into()))).is_ok());
        assert!(precheck_exe(p, &FakeSig(Ok("Someone Else".into()))).unwrap_err().contains("沒有開始登入"));
        assert!(precheck_exe(p, &FakeSig(Err("沒有簽章".into()))).unwrap_err().contains("沒有開始登入"));
    }

    #[test]
    fn 授權碼無效的提示認得() {
        let fc = mk(Ok((0, String::new())));
        let e = eng(&fc);
        assert!(e.invalid_code_hint("OAuth error: Invalid code"));
        assert!(e.invalid_code_hint("code has EXPIRED"));
        assert!(e.invalid_code_hint("Login failed: Request failed with status code 400"));
        assert!(!e.invalid_code_hint("Opening browser"));
        assert!(e.incomplete_code_hint("That doesn't look like the full code. Copy all of it, including the # in the middle.").is_some());
        assert!(e.incomplete_code_hint("Paste code here if prompted > ").is_none());
    }

    #[test]
    fn _7943_真的_claude_2_1_358_沒登入成功時的每一句() {
        let fc = mk(Ok((0, String::new())));
        let e = eng(&fc);
        let wrong = "Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.";
        assert!(e.invalid_code_hint(wrong) && e.failure_words(wrong).is_none());
        for (said, want) in [
            ("Couldn't log in: getaddrinfo ENOTFOUND platform.claude.com", Some(NO_NETWORK)),
            ("Couldn't log in: connect ECONNREFUSED 127.0.0.1:1", Some(NO_NETWORK)),
            ("Couldn't log in: unable to verify the first certificate", Some(NO_NETWORK)),
            ("Couldn't log in: certificate has expired", Some(NO_NETWORK)),
            ("Couldn't log in: Request failed with status code 429", Some(SERVICE_BUSY)),
            ("Couldn't log in: Request failed with status code 500", Some(SERVICE_BUSY)),
            ("Couldn't log in: Request failed with status code 503", Some(SERVICE_BUSY)),
            ("Couldn't log in: Request failed with status code 403", None),
            ("Opening browser to sign in…", None),
        ] {
            assert_eq!(e.failure_words(said), want, "{said}");
            assert!(!e.invalid_code_hint(said), "不是授權碼的問題，不叫人再貼一次：{said}");
        }
    }
}

#[cfg(all(test, unix))]
#[path = "claude_login_flow/unix_tests.rs"]
mod unix_tests;
