//! 本機 Claude 帳號庫：把目前登入加入帳號庫、在帳號之間切換、刪除。
//! 全部只在本機搬檔，權杖不離開這台電腦、不進 log、不回給前端（前端只拿得到 email、方案）。
//! 帳號以 email 識別，不再讓使用者取名字。
//!
//! 位置（`home` 是家目錄，測試一律指到暫存資料夾）：
//! - 登入權杖：`<home>\.claude\.credentials.json`
//! - 帳號資訊：`<home>\.claude.json` 的頂層欄位 `oauthAccount`
//! - 帳號庫：`<home>\.asn\claude-accounts\<email 正規化>\{.credentials.json, account.json}`
//!   資料夾名由 email 轉小寫、不安全字元改成 `_xx`（見 `email_dir`）；舊版以名字存的資料夾，
//!   第一次讀到時自動改名成新格式（`migrate_legacy`）。
//! - 切換前備份：`<home>\.asn\claude-backup\`（只留最近一次）
//!
//! 紅線：本模組的函式一律吃 `home` 參數；只有 `claude_home()` 會決定真實家目錄，測試不得呼叫它。
use crate::nowin::NoWindow;
use serde::Serialize;
use std::fmt;
use std::path::{Path, PathBuf};

const CRED: &str = ".credentials.json";
const FRAG: &str = "account.json";
/// 切走時查不到帳號（逾時、連不上）的權杖先放這裡，跟正式那份同一個資料夾；切換不會拿它來用，切回這個帳號時再查一次
const QUAR: &str = ".credentials.unverified.json";
/// 「上次確認可用」（#1512 C）：切走前核對成功的時間（毫秒，十進位數字），單獨一個小檔。只有時間，不含任何權杖或帳號內容
const USABLE_AT: &str = "usable-at";
const KEY: &str = "oauthAccount";
/// 切換到「存的登入不完整」的帳號時回給使用者的話（本機與遠端切換同一句）
pub const INCOMPLETE_LOGIN_MSG: &str = "這個帳號存的登入不完整，請重新登入一次再加入";

/// 權杖檔裡有沒有非空的 `claudeAiOauth.refreshToken`。只回布林：權杖內容不複製、不回傳、不進 log。
/// 不是 JSON、缺欄位、不是字串、空字串（含只有空白）都算沒有。
pub fn has_refresh_token(cred: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(cred)
        .ok()
        .and_then(|v| v.pointer("/claudeAiOauth/refreshToken").and_then(|x| x.as_str()).map(|t| !t.trim().is_empty()))
        .unwrap_or(false)
}

#[derive(Debug, PartialEq)]
pub enum AccErr {
    BadEmail,
    NotFound,
    NoLogin,
    CurrentUnsaved,
    /// 帳號庫裡存的權杖沒有 refreshToken（缺欄位或空字串）：切過去馬上會被撤銷，整台的 Claude 都失效
    IncompleteLogin,
    Corrupt(&'static str),
    Io(String),
    /// 切換寫完之後讀回實際登入的帳號，不是要切去的那個（#1880）
    NotSwitched,
    /// 同上，而且把檔案還原回切換前也沒成功（#1927 一審）
    NotSwitchedRollbackFailed,
}

impl fmt::Display for AccErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AccErr::BadEmail => write!(f, "email 格式不對"),
            AccErr::NotFound => write!(f, "找不到這個帳號"),
            AccErr::NoLogin => write!(f, "這台電腦目前沒有 Claude 登入，請先登入再加入帳號"),
            AccErr::CurrentUnsaved => write!(f, "目前登入的帳號還沒加入帳號庫，切走會遺失；請等 ASN 自動加入（約一分鐘）後再切換"),
            AccErr::IncompleteLogin => write!(f, "{INCOMPLETE_LOGIN_MSG}"),
            AccErr::Corrupt(what) => write!(f, "{what}"),
            AccErr::Io(e) => write!(f, "檔案操作失敗：{e}"),
            AccErr::NotSwitched => write!(f, "{}", crate::claude_login::SWITCH_FAILED_TEXT),
            AccErr::NotSwitchedRollbackFailed => write!(f, "{}", crate::claude_login::SWITCH_ROLLBACK_FAILED_TEXT),
        }
    }
}
impl From<std::io::Error> for AccErr {
    fn from(e: std::io::Error) -> Self {
        AccErr::Io(e.kind().to_string())
    }
}
type R<T> = Result<T, AccErr>;

/// 介面看得到的欄位（沒有任何權杖）
#[derive(Serialize, Debug, PartialEq, Clone, Default)]
pub struct AccountInfo {
    pub email: String,
    pub plan: String,
    pub org: String,
    pub current: bool,
    /// 已經在帳號庫裡（`list` 一律 true；`current_login` 才可能是 false）
    pub saved: bool,
    /// 存的登入不完整（權杖檔沒有 refreshToken）：不能切換過去。只是布林，不含任何權杖內容
    pub login_incomplete: bool,
    /// 上次確認可用的時間（毫秒）：切走前核對成功時記下（#1512 C）。沒記過、讀不懂是 None。只是時間
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usable_at_ms: Option<i64>,
    /// `plan` 取自哪個欄位（只給記錄用，不上報、不進介面）：`PLAN_FROM_*` 之一，沒有值是 `PLAN_FROM_NONE`
    #[serde(skip)]
    pub plan_from: &'static str,
}

/// 方案取自哪裡的標記（既有讀取分支的結果，沒有新增任何讀取）
pub const PLAN_FROM_NONE: &str = "無";
const PLAN_FROM_CRED: &str = "credentials";
const PLAN_KEYS: [&str; 3] = ["subscriptionType", "organizationType", "billingType"];

/// 使用中帳號方案變動的記錄狀態：記住上次的值，只有值變了才產生一行
#[derive(Default)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub struct PlanLog {
    last: Option<String>,
}

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
impl PlanLog {
    /// 觀察目前方案；第一次回「初始」行，之後只有值變了才回一行。行內只有方案值與欄位名，不含帳號與其他欄位
    pub fn observe(&mut self, plan: &str, from: &str) -> Option<String> {
        let new: String = plan.chars().filter(|c| !c.is_control()).take(30).collect();
        let shown = |s: &str| if s.is_empty() { "（空）".to_string() } else { s.to_string() };
        let from = if new.is_empty() { PLAN_FROM_NONE } else { from };
        let line = match &self.last {
            None => format!("Claude 使用中帳號的方案初始：{}（取自 {from}）", shown(&new)),
            Some(old) if *old == new => return None,
            Some(old) => format!("Claude 使用中帳號的方案：{} → {}（取自 {from}）", shown(old), shown(&new)),
        };
        self.last = Some(new);
        Some(line)
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SwitchOutcome {
    pub email: String,
    /// 固定提示：開著的 Claude 視窗還握著舊權杖
    pub notice: String,
}

/// 注入失敗點（測試用）：切換寫完 .credentials.json 之後、寫 .claude.json 之前失敗
#[derive(Clone, Copy, PartialEq)]
pub enum Fault {
    None,
    AfterCredentials,
}

/// 真實家目錄（可用 ASN_CLAUDE_HOME（舊名 IRORI_ASN_CLAUDE_HOME） 指到別處）；只有 Tauri 指令會呼叫，測試不碰
pub fn claude_home() -> PathBuf {
    crate::envc::get_os("ASN_CLAUDE_HOME").map(PathBuf::from).unwrap_or_else(crate::identity::home_dir)
}

// ---------- 路徑與名稱 ----------
pub(crate) fn cred_path(home: &Path) -> PathBuf {
    home.join(".claude").join(CRED)
}
fn cj_path(home: &Path) -> PathBuf {
    home.join(".claude.json")
}
fn store_root(home: &Path) -> PathBuf {
    home.join(".asn").join("claude-accounts")
}
fn backup_dir(home: &Path) -> PathBuf {
    home.join(".asn").join("claude-backup")
}

/// email 正規化：去頭尾空白、轉小寫；必須剛好一個 `@`、兩邊都有字、3～120 字，
/// 不含空白、控制字元或檔名禁用字元。不合格回 None。
pub fn normalize_email(s: &str) -> Option<String> {
    let t = s.trim().to_lowercase();
    let n = t.chars().count();
    let (user, host) = t.split_once('@')?;
    let ok = (3..=120).contains(&n)
        && !user.is_empty()
        && !host.is_empty()
        && !host.contains('@')
        && !t.chars().any(|c| c.is_control() || c.is_whitespace() || "/\\:*?\"<>|".contains(c));
    ok.then_some(t)
}
/// 帳號庫資料夾名：英數與 `@ . - +` 照留，其餘（含 `_` 本身、頭尾的句點）改成 `_` 加 UTF-8 十六進位，
/// 所以不同 email 一定對到不同資料夾，也不可能跳出帳號庫。
pub fn email_dir_name(email: &str) -> String {
    let n = email.chars().count();
    let mut out = String::new();
    for (i, c) in email.chars().enumerate() {
        let edge_dot = c == '.' && (i == 0 || i + 1 == n);
        if (c.is_ascii_alphanumeric() || "@-+".contains(c) || c == '.') && !edge_dot {
            out.push(c);
        } else {
            let mut b = [0u8; 4];
            for x in c.encode_utf8(&mut b).bytes() {
                out.push_str(&format!("_{x:02x}"));
            }
        }
    }
    out
}
fn account_dir(home: &Path, email: &str) -> R<PathBuf> {
    let e = normalize_email(email).ok_or(AccErr::BadEmail)?;
    let root = store_root(home);
    let d = root.join(email_dir_name(&e));
    if d.parent() != Some(root.as_path()) {
        return Err(AccErr::BadEmail);
    }
    Ok(d)
}

// ---------- 檔案：原子寫入、權限 ----------
use crate::settings::atomic;

/// 資料夾權限只給本人。Windows 用 icacls 拿掉繼承、只授權目前使用者；其他系統用 0700。
/// 盡力而為（失敗只印固定字串，不影響功能；帳號庫本來就在家目錄底下，不是共享位置）。
fn restrict_dir(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    #[cfg(windows)]
    {
        if let Some(user) = std::env::var_os("USERNAME") {
            let who = format!("{}:(OI)(CI)F", user.to_string_lossy());
            let ok = std::process::Command::new("icacls").no_window()
                .arg(dir)
                .args(["/inheritance:r", "/grant:r"])
                .arg(who)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if !ok {
                elog!("claude 帳號庫：無法限縮資料夾權限（沿用家目錄的權限）");
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
}
fn ensure_store(home: &Path) {
    let root = store_root(home);
    if !root.exists() {
        restrict_dir(&root);
    }
}

// ---------- .claude.json：只動 oauthAccount 這一段文字 ----------
fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && (b[i] as char).is_ascii_whitespace() {
        i += 1;
    }
    i
}
fn skip_string(b: &[u8], mut i: usize) -> Option<usize> {
    // b[i] == '"'；回傳結尾引號之後
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}
fn skip_value(b: &[u8], i: usize) -> Option<usize> {
    match *b.get(i)? {
        b'"' => skip_string(b, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut j = i;
            while j < b.len() {
                match b[j] {
                    b'"' => {
                        j = skip_string(b, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth = depth.checked_sub(1)?;
                        if depth == 0 {
                            return Some(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            None
        }
        _ => {
            let mut j = i;
            while j < b.len() && !matches!(b[j], b',' | b'}' | b']') && !(b[j] as char).is_ascii_whitespace() {
                j += 1;
            }
            Some(j)
        }
    }
}

struct Top {
    /// oauthAccount 值的文字範圍
    val: Option<(usize, usize)>,
    /// oauthAccount 鍵（含引號）起點
    key_at: Option<usize>,
    /// 第一個鍵的起點（偵測縮排用）
    first_key: Option<usize>,
    /// 最後一個 `}` 的位置
    close: usize,
    members: usize,
}
fn scan_top(text: &str) -> R<Top> {
    let b = text.as_bytes();
    let bad = || AccErr::Corrupt(".claude.json 不是合法的 JSON 物件，已停止（沒有改任何檔案）");
    let mut i = skip_ws(b, if text.starts_with('\u{feff}') { 3 } else { 0 });
    if b.get(i) != Some(&b'{') {
        return Err(bad());
    }
    i += 1;
    let mut t = Top { val: None, key_at: None, first_key: None, close: 0, members: 0 };
    loop {
        i = skip_ws(b, i);
        match b.get(i) {
            Some(b'}') => {
                t.close = i;
                return Ok(t);
            }
            Some(b'"') => {
                let ks = i;
                let ke = skip_string(b, i).ok_or_else(bad)?;
                i = skip_ws(b, ke);
                if b.get(i) != Some(&b':') {
                    return Err(bad());
                }
                i = skip_ws(b, i + 1);
                let ve = skip_value(b, i).ok_or_else(bad)?;
                t.first_key.get_or_insert(ks);
                t.members += 1;
                if &text[ks + 1..ke - 1] == KEY {
                    t.val = Some((i, ve));
                    t.key_at = Some(ks);
                }
                i = skip_ws(b, ve);
                if b.get(i) == Some(&b',') {
                    i += 1;
                }
            }
            _ => return Err(bad()),
        }
    }
}
fn line_indent(text: &str, at: usize) -> String {
    let ls = text[..at].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let pre = &text[ls..at];
    if pre.chars().all(|c| c == ' ' || c == '\t') {
        pre.to_string()
    } else {
        String::new()
    }
}

/// 取出 oauthAccount 的原文（連同換行與欄位順序），縮排拿掉鍵所在行的縮排
pub fn extract_fragment(cj: &str) -> R<Option<String>> {
    let t = scan_top(cj)?;
    let Some((s, e)) = t.val else { return Ok(None) };
    let ind = line_indent(cj, t.key_at.unwrap_or(s));
    let raw = &cj[s..e];
    let ded: Vec<String> = raw.split('\n').enumerate().map(|(n, l)| if n > 0 { l.strip_prefix(ind.as_str()).unwrap_or(l).to_string() } else { l.to_string() }).collect();
    Ok(Some(ded.join("\n")))
}

/// 只替換（或補上）oauthAccount；其餘文字一個字都不動
pub fn replace_fragment(cj: &str, frag: &str) -> R<String> {
    serde_json::from_str::<serde_json::Value>(frag).map_err(|_| AccErr::Corrupt("帳號庫裡的帳號資訊壞了"))?;
    let t = scan_top(cj)?;
    let reindent = |ind: &str| frag.split('\n').enumerate().map(|(n, l)| if n > 0 { format!("{ind}{l}") } else { l.to_string() }).collect::<Vec<_>>().join("\n");
    let out = if let Some((s, e)) = t.val {
        let ind = line_indent(cj, t.key_at.unwrap_or(s));
        format!("{}{}{}", &cj[..s], reindent(&ind), &cj[e..])
    } else {
        let before = cj[..t.close].trim_end().len();
        let multiline = t.first_key.map(|k| cj[..k].contains('\n')).unwrap_or(false);
        let ind = t.first_key.map(|k| line_indent(cj, k)).unwrap_or_else(|| "  ".into());
        let sep = if t.members > 0 { "," } else { "" };
        if multiline || t.members == 0 {
            format!("{}{}\n{}\"{}\": {}{}", &cj[..before], sep, ind, KEY, reindent(&ind), &cj[before..])
        } else {
            format!("{}{}\"{}\":{}{}", &cj[..before], sep, KEY, frag, &cj[before..])
        }
    };
    serde_json::from_str::<serde_json::Value>(out.trim_start_matches('\u{feff}')).map_err(|_| AccErr::Corrupt("替換後的 .claude.json 不合法，已停止"))?;
    Ok(out)
}

fn field(v: &serde_json::Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}
fn uuid_of_fragment(frag: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(frag).ok()?;
    v.get("accountUuid")?.as_str().filter(|s| !s.is_empty()).map(String::from)
}
/// 目前登入的 oauthAccount 原文與 accountUuid（檔案不存在、沒有這欄就是 None；檔案壞掉是錯誤）
fn current_fragment(home: &Path) -> R<Option<(String, String)>> {
    let Ok(text) = std::fs::read_to_string(cj_path(home)) else { return Ok(None) };
    Ok(extract_fragment(&text)?.and_then(|f| uuid_of_fragment(&f).map(|u| (f, u))))
}

// ---------- 帳號庫 ----------
struct Saved {
    /// 正規化後的 email（帳號的識別）
    email: String,
    dir: PathBuf,
    uuid: String,
    frag: String,
}
fn email_of_fragment(frag: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(frag).ok()?;
    normalize_email(v.get("emailAddress")?.as_str()?)
}

/// 舊版以「名字」當資料夾名：讀到就自動改名成 email 資料夾。目標已存在就不動（列表時會去重）。失敗略過，下次再試。
pub fn migrate_legacy(home: &Path) {
    let root = store_root(home);
    let Ok(rd) = std::fs::read_dir(&root) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let Some(email) = email_of_fragment(&frag) else { continue };
        let want = email_dir_name(&email);
        if name != want && !root.join(&want).exists() {
            let _ = std::fs::rename(e.path(), root.join(&want));
        }
    }
}

fn saved_accounts(home: &Path) -> Vec<Saved> {
    migrate_legacy(home);
    let mut v: Vec<Saved> = vec![];
    let Ok(rd) = std::fs::read_dir(store_root(home)) else { return v };
    for e in rd.flatten() {
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let (Some(uuid), Some(email)) = (uuid_of_fragment(&frag), email_of_fragment(&frag)) else { continue };
        // 同一個 email 只留資料夾名正確的那份（舊名字資料夾沒搬成時，不重複列出）
        let canonical = e.file_name().to_string_lossy() == email_dir_name(&email).as_str();
        if let Some(i) = v.iter().position(|s| s.email == email) {
            if canonical {
                v[i] = Saved { email, dir: e.path(), uuid, frag };
            }
            continue;
        }
        v.push(Saved { email, dir: e.path(), uuid, frag });
    }
    v.sort_by(|a, b| a.email.cmp(&b.email));
    v
}

/// 目前登入的 email（只看 .claude.json 裡的 oauthAccount.emailAddress，不碰任何權杖檔）；沒登入回 None
pub fn current_email(home: &Path) -> Option<String> {
    let (frag, _) = current_fragment(home).ok().flatten()?;
    email_of_fragment(&frag)
}

/// 目前登入帳號的身分：(正規化 email, accountUuid)，只看 .claude.json 的 oauthAccount，不碰任何權杖檔；沒登入回 None（#1184）
pub fn current_identity(home: &Path) -> Option<(String, String)> {
    let (frag, uuid) = current_fragment(home).ok().flatten()?;
    Some((email_of_fragment(&frag)?, uuid))
}

/// 一份 `.claude.json` 文字裡 oauthAccount 的 (accountUuid, 正規化 email)：只取這兩個欄位，兩個都要有才算；沒登入、壞掉、缺 email 都是 None。
/// 兩個值來自同一份文字（同一份 oauthAccount）。額度歸屬用它（#1185 之後不再拿 uuid 去查帳號庫）。
pub fn identity_in_text(text: &str) -> Option<(String, String)> {
    let frag = extract_fragment(text).ok().flatten()?;
    Some((uuid_of_fragment(&frag)?, email_of_fragment(&frag)?))
}

/// 帳號庫有沒有存錯的警示（唯讀檢查，只給 log 用；不影響額度記到哪個帳號、也不影響切換與帳號庫的寫入）。
/// 給「現在這個視窗登入的」(email, uuid)，數帳號庫（`claude-accounts`）裡有幾個資料夾「uuid 一樣但 email 不一樣」或「email 一樣但 uuid 不一樣」
/// （同一個 uuid 出現在多個資料夾，除了正確的那個以外的都算）。沒有可疑的回 None。只讀每個資料夾的 account.json（只取 accountUuid 與 emailAddress）。
pub fn library_suspect(home: &Path, email: &str, uuid: &str) -> Option<usize> {
    let rd = std::fs::read_dir(store_root(home)).ok()?;
    let mut n = 0usize;
    for e in rd.flatten() {
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let (Some(u), Some(m)) = (uuid_of_fragment(&frag), email_of_fragment(&frag)) else { continue };
        if (u == uuid) != (m == email) {
            n += 1;
        }
    }
    (n > 0).then_some(n)
}

/// 目前登入的 email 與方案（方案只取權杖檔的 subscriptionType 這一個字串欄位）；沒登入回 None
pub fn current_login(home: &Path) -> Option<AccountInfo> {
    let (frag, uuid) = current_fragment(home).ok().flatten()?;
    let email = email_of_fragment(&frag)?;
    let saved = saved_accounts(home).into_iter().any(|s| s.uuid == uuid || s.email == email);
    let mut info = info_of(&frag, &email, &cred_path(home), true);
    info.saved = saved;
    Some(info)
}

fn info_of(frag: &str, email: &str, cred_file: &Path, current: bool) -> AccountInfo {
    let a: serde_json::Value = serde_json::from_str(frag).unwrap_or_default();
    let (plan, plan_from) = PLAN_KEYS.iter().map(|k| (field(&a, k), *k)).find(|(p, _)| !p.is_empty()).unwrap_or_else(|| {
        // 方案也可能只在權杖檔的 subscriptionType；只取這一個字串欄位，其餘不讀出來
        let p = std::fs::read_to_string(cred_file)
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|v| v.pointer("/claudeAiOauth/subscriptionType").and_then(|x| x.as_str().map(String::from)))
            .unwrap_or_default();
        let from = if p.is_empty() { PLAN_FROM_NONE } else { PLAN_FROM_CRED };
        (p, from)
    });
    let login_incomplete = !std::fs::read(cred_file).map(|b| has_refresh_token(&b)).unwrap_or(false);
    AccountInfo { email: email.to_string(), plan, org: field(&a, "organizationName"), current, saved: true, login_incomplete, usable_at_ms: None, plan_from }
}

/// 帳號庫裡這個帳號的「上次確認可用」：只讀那個小檔，內容要是合理的毫秒數（1 到 13 位數字）才算
fn read_usable_at(dir: &Path) -> Option<i64> {
    let t = std::fs::read_to_string(dir.join(USABLE_AT)).ok()?;
    let t = t.trim();
    if t.is_empty() || t.len() > 13 || !t.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    t.parse::<i64>().ok().filter(|v| *v > 0)
}

/// 記下「上次確認可用」：只寫時間。寫不成功不影響任何事（呼叫端不看結果）
fn write_usable_at(dir: &Path, now_ms: i64) -> std::io::Result<()> {
    atomic::write(&dir.join(USABLE_AT), now_ms.to_string().as_bytes(), atomic::SETTINGS)
}

pub fn list(home: &Path) -> Vec<AccountInfo> {
    let cur = current_fragment(home).ok().flatten();
    saved_accounts(home)
        .into_iter()
        .map(|s| {
            let is_cur = cur.as_ref().is_some_and(|(f, u)| *u == s.uuid || email_of_fragment(f).as_deref() == Some(s.email.as_str()));
            let mut info = info_of(&s.frag, &s.email, &s.dir.join(CRED), is_cur);
            info.usable_at_ms = read_usable_at(&s.dir);
            info
        })
        .collect()
}

fn read_cred(home: &Path) -> R<Option<Vec<u8>>> {
    match std::fs::read(cred_path(home)) {
        Ok(b) => {
            serde_json::from_slice::<serde_json::Value>(&b).map_err(|_| AccErr::Corrupt("目前的 .credentials.json 不是合法的 JSON"))?;
            Ok(Some(b))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// 把目前登入加入帳號庫（以 email 識別；已經在庫裡就用最新的權杖更新那一份）
pub fn save_current(home: &Path) -> R<AccountInfo> {
    let cred = read_cred(home)?.ok_or(AccErr::NoLogin)?;
    let (frag, _) = current_fragment(home)?.ok_or(AccErr::NoLogin)?;
    let email = email_of_fragment(&frag).ok_or(AccErr::Corrupt("目前登入的帳號資訊裡沒有 email，無法加入"))?;
    let dir = account_dir(home, &email)?;
    ensure_store(home);
    migrate_legacy(home);
    std::fs::create_dir_all(&dir)?;
    atomic::write(&dir.join(CRED), &cred, atomic::SETTINGS)?;
    atomic::write(&dir.join(FRAG), frag.as_bytes(), atomic::SETTINGS)?;
    list(home).into_iter().find(|a| a.email == email).ok_or(AccErr::NotFound)
}

pub fn delete(home: &Path, email: &str) -> R<()> {
    let e = normalize_email(email).ok_or(AccErr::BadEmail)?;
    migrate_legacy(home);
    let dir = account_dir(home, &e)?;
    if !dir.is_dir() {
        return Err(AccErr::NotFound);
    }
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

// ---------- 切走前核對：這份權杖到底是哪個帳號 ----------
/// 向 Anthropic 查權杖所屬帳號的端點。寫死、只走 HTTPS、只連 Anthropic 自己的網域，不能從設定或環境變數改
pub(crate) const PROFILE_URL: &str = "https://api.anthropic.com/api/oauth/profile";
const PROFILE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// 查詢結果（不含權杖）
#[derive(Debug, PartialEq, Clone)]
pub enum Lookup {
    Account { uuid: String, email: String },
    /// 401：權杖已失效。只記下來，不刷新、不改寫登入檔（通知使用者交給登入失效通知那件）
    Unauthorized,
    Timeout,
    /// 其他失敗（沒有權杖、連不上、回應看不懂）
    Failed,
}

/// 正式的查詢：只在切走那一刻呼叫一次。測試不連外，一律當查詢失敗
pub fn profile_lookup(cred: &[u8]) -> Lookup {
    #[cfg(test)]
    {
        let _ = cred;
        Lookup::Failed
    }
    #[cfg(not(test))]
    {
        fetch_profile(PROFILE_URL, cred, PROFILE_TIMEOUT)
    }
}

fn access_token(cred: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(cred).ok()?;
    v.pointer("/claudeAiOauth/accessToken")?.as_str().filter(|t| !t.trim().is_empty()).map(String::from)
}

fn parse_profile(v: &serde_json::Value) -> Lookup {
    let uuid = v.pointer("/account/uuid").and_then(|x| x.as_str()).unwrap_or("").to_string();
    match v.pointer("/account/email").and_then(|x| x.as_str()).and_then(normalize_email) {
        Some(email) => Lookup::Account { uuid, email },
        None => Lookup::Failed,
    }
}

/// 一次 GET 查詢失敗的類別。只有類別，不帶對方回應內容與錯誤原文（權杖不進 log、不進錯誤訊息）
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum HttpFail {
    /// 401：權杖已失效
    Unauthorized,
    /// 429：查太頻繁
    RateLimited,
    /// 5xx（附狀態碼，只給除錯命令印）
    Server(u16),
    /// 其他非成功的狀態碼（附狀態碼）
    Status(u16),
    Timeout,
    /// 其他（連不上、被轉址、其他狀態碼、回應看不懂）
    Other,
}

/// 拿現成的 access token 向 Anthropic 的唯讀端點 GET 一次（另開執行緒跑，呼叫端可能在非同步環境裡）。
/// 權杖只放在請求標頭（Bearer）；只讀 access token，沒有任何換新（refresh）的路徑；不跟隨轉址；
/// 錯誤一律轉成 `HttpFail` 的類別，不帶原始錯誤訊息。查帳號（`fetch_profile`）與查額度（claude_quota.rs）共用這一支。
pub(crate) fn fetch_json(url: &str, cred: &[u8], timeout: std::time::Duration) -> Result<serde_json::Value, HttpFail> {
    let Some(tok) = access_token(cred) else { return Err(HttpFail::Other) };
    let url = url.to_string();
    let t = std::thread::spawn(move || -> Result<serde_json::Value, HttpFail> {
        let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return Err(HttpFail::Other) };
        rt.block_on(async move {
            let Ok(c) = reqwest::Client::builder().timeout(timeout).redirect(reqwest::redirect::Policy::none()).build() else { return Err(HttpFail::Other) };
            match c.get(&url).bearer_auth(&tok).header("anthropic-beta", "oauth-2025-04-20").send().await {
                Err(e) if e.is_timeout() => Err(HttpFail::Timeout),
                Err(_) => Err(HttpFail::Other),
                Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => Err(HttpFail::Unauthorized),
                Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => Err(HttpFail::RateLimited),
                Ok(r) if r.status().is_server_error() => Err(HttpFail::Server(r.status().as_u16())),
                Ok(r) if !r.status().is_success() => Err(HttpFail::Status(r.status().as_u16())),
                Ok(r) => match r.json::<serde_json::Value>().await {
                    Ok(v) => Ok(v),
                    Err(e) if e.is_timeout() => Err(HttpFail::Timeout),
                    Err(_) => Err(HttpFail::Other),
                },
            }
        })
    });
    t.join().unwrap_or(Err(HttpFail::Other))
}

/// 拿權杖查一次帳號資料（走 `fetch_json`）。權杖只放在請求標頭，錯誤一律轉成 `Lookup` 的類別，不帶原始錯誤訊息；不跟隨轉址
fn fetch_profile(url: &str, cred: &[u8], timeout: std::time::Duration) -> Lookup {
    match fetch_json(url, cred, timeout) {
        Ok(v) => parse_profile(&v),
        Err(HttpFail::Unauthorized) => Lookup::Unauthorized,
        Err(HttpFail::Timeout) => Lookup::Timeout,
        Err(_) => Lookup::Failed,
    }
}

/// 查額度那邊要用：帳號資料回應 → (email, uuid)；沒有 email 就是 None
pub(crate) fn account_of_profile(v: &serde_json::Value) -> Option<(String, String)> {
    match parse_profile(v) {
        Lookup::Account { uuid, email } => Some((email, uuid)),
        _ => None,
    }
}

/// 帳號資料回應裡跟訂閱有關的兩個欄位（#1646 拆項 C）。不是個資，可以存、可以寫 log。
/// 值只來自第三方專案的程式碼，沒有真實樣本；所以只存原值（去頭尾空白，空字串算沒有），判斷交給 `subscription_state`。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OrgInfo {
    /// `organization.organization_type`
    pub organization_type: Option<String>,
    /// `organization.subscription_status`
    pub subscription_status: Option<String>,
}

/// 從「同一份」帳號資料回應取訂閱欄位（沿用現有那次查詢，不另打 API）。拿不到、型別不對、空字串都是 None
pub(crate) fn org_of_profile(v: &serde_json::Value) -> OrgInfo {
    let get = |k: &str| {
        let t = v.pointer(&format!("/organization/{k}"))?.as_str()?.trim();
        (!t.is_empty()).then(|| t.chars().filter(|c| !c.is_control()).take(40).collect::<String>())
    };
    OrgInfo { organization_type: get("organization_type"), subscription_status: get("subscription_status") }
}

/// 訂閱狀態
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Sub {
    /// 正常
    Active,
    /// 失效（降成免費方案，或訂閱已取消）
    Lapsed,
    /// 不明（兩個欄位都拿不到）：絕不能當成失效
    Unknown,
}

/// 判斷訂閱狀態（純函式，比對不分大小寫）：
/// - 方案類型是 `claude_free` 或 `free`，或訂閱狀態是 `canceled` → 失效
/// - 兩個欄位都拿不到（None 或空字串）→ 不明
/// - 其他（至少拿到一個值、但不符合失效條件）→ 正常。
///   連看不懂的方案類型（例如 `claude_foo`）也算正常：不認得的付費方案不能誤報失效，只認寫死的失效值。
pub fn subscription_state(org_type: Option<&str>, sub_status: Option<&str>) -> Sub {
    let norm = |x: Option<&str>| x.map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty());
    let (t, st) = (norm(org_type), norm(sub_status));
    if matches!(t.as_deref(), Some("claude_free" | "free")) || st.as_deref() == Some("canceled") {
        Sub::Lapsed
    } else if t.is_none() && st.is_none() {
        Sub::Unknown
    } else {
        Sub::Active
    }
}

/// 訂閱狀態變動的記錄狀態（比照 `PlanLog`）：只有狀態改變才產生一行。第一次若是正常或不明都不記（沒有變動可言），
/// 第一次就失效、或之後從別的狀態變成不明／失效／恢復正常才記。
/// 行內只有方案類型與訂閱狀態的值，不含 email、uuid、權杖
#[derive(Default)]
pub struct SubLog {
    last: Option<Sub>,
}

impl SubLog {
    pub fn observe(&mut self, org: &OrgInfo) -> Option<String> {
        let (t, st) = (org.organization_type.as_deref(), org.subscription_status.as_deref());
        let now = subscription_state(t, st);
        let prev = self.last.replace(now);
        if prev == Some(now) || (prev.is_none() && now != Sub::Lapsed) {
            return None;
        }
        let shown = |x: Option<&str>| x.unwrap_or("（無）").to_string();
        Some(match now {
            Sub::Lapsed => format!("使用中的 Claude 帳號訂閱失效（方案類型 {}、訂閱狀態 {}）", shown(t), shown(st)),
            Sub::Unknown => "帳號訂閱狀態不明（查不到方案欄位）".to_string(),
            Sub::Active => format!("使用中的 Claude 帳號訂閱恢復正常（方案類型 {}、訂閱狀態 {}）", shown(t), shown(st)),
        })
    }
}

/// 查到的帳號是不是庫裡這一份（uuid 相同或 email 相同）；回 log 用的結果類別
fn verdict(l: &Lookup, owner_uuid: &str, owner_email: &str) -> (bool, String) {
    match l {
        Lookup::Account { uuid, email } if (!uuid.is_empty() && uuid == owner_uuid) || email == owner_email => (true, "相符".into()),
        Lookup::Account { email, .. } => (false, format!("不符（權杖其實是 {email}）")),
        Lookup::Unauthorized => (false, "401".into()),
        Lookup::Timeout => (false, "逾時".into()),
        Lookup::Failed => (false, "查詢失敗".into()),
    }
}

pub fn switch_to(home: &Path, email: &str) -> R<SwitchOutcome> {
    // 只看家目錄，不讀真實環境變數（紅線：函式吃路徑參數）；真正入口 `local_switch` 會明確傳環境變數
    switch_verified(home, email, None, std::time::Duration::ZERO)
}

/// 切換，並在寫完後讀回實際登入的帳號比對（#1880）：對不上就把這次寫過的檔還原成切換前，再回失敗，不報成功。
/// 只信讀回來的帳號，不信「剛寫過」。呼叫端要自己持有 `LOCK`。
pub fn switch_verified(home: &Path, email: &str, cfg_env: Option<std::ffi::OsString>, settle: std::time::Duration) -> R<SwitchOutcome> {
    let out = switch_impl(home, email, Fault::None, &profile_lookup)?;
    let retry = std::time::Duration::from_millis(150);
    let check = check_switched(home, &out.email, &cfg_env, retry);
    let seq = switch_seq(home);
    let out = finish_switch(home, out, check)?; // 立即讀回對不上：照舊回滾
    if settle.is_zero() {
        return Ok(out);
    }
    std::thread::sleep(settle);
    recheck_switched(home, out, seq, &cfg_env, retry)
}

/// 切換成功後隔一下的「再讀一次」。這時才發現被寫回舊帳號，**不還原**：開著的 Claude 視窗可能已經換發新權杖，
/// 拿切換前的舊備份蓋回去會讓登入失效；只回報「切換沒有成功」並寫 log（#1927 二審）。
/// `seq`＝切換當下的序號；之後又有別次切換（備份已是那一次的）就什麼都不做，那一次自己會讀回確認。呼叫端要持有 `LOCK`
pub fn recheck_switched(home: &Path, out: SwitchOutcome, seq: u64, cfg_env: &Option<std::ffi::OsString>, retry: std::time::Duration) -> R<SwitchOutcome> {
    if switch_seq(home) != seq {
        crate::claude_login::log(&format!("切換到 {} 之後又有另一次切換，這次不再重讀", out.email));
        return Ok(out);
    }
    match check_switched(home, &out.email, cfg_env, retry) {
        Ok(()) => Ok(out),
        Err(why) => {
            crate::claude_login::log(&format!("切換到 {} 後又變回別的帳號：{}；登入檔不動（開著的視窗可能已換發新權杖）", out.email, why_text(why)));
            Err(AccErr::NotSwitched)
        }
    }
}

fn why_text(why: crate::claude_login::NotSwitched) -> String {
    match why {
        crate::claude_login::NotSwitched::Other(Some(e)) => format!("實際登入的是 {e}"),
        crate::claude_login::NotSwitched::Other(None) => "讀回來沒有登入的帳號".to_string(),
        crate::claude_login::NotSwitched::Unreadable(r) => format!("讀不到登入的帳號：{r}"),
    }
}

/// 讀回實際登入的帳號（不改任何檔）
pub fn check_switched(home: &Path, email: &str, cfg_env: &Option<std::ffi::OsString>, retry: std::time::Duration) -> Result<(), crate::claude_login::NotSwitched> {
    crate::claude_login::verify_switched(&crate::claude_login::live_json_path(home, cfg_env.clone()), email, retry)
}

/// 讀回結果出來之後收尾：對得上就通知額度重查；對不上就還原檔案（只動切換本來就會寫的兩個檔）、寫 log、回失敗
pub fn finish_switch(home: &Path, out: SwitchOutcome, check: Result<(), crate::claude_login::NotSwitched>) -> R<SwitchOutcome> {
    let Err(why) = check else {
        crate::claude_quota::kick(); // 切換之後額度要立刻查一次（claude_quota.rs）
        return Ok(out);
    };
    // 原因只進 log：實際讀到的帳號（或讀不到的原因）；不放檔案內容
    let what = why_text(why);
    match undo_last_switch(home) {
        Ok(_) => {
            crate::claude_login::log(&format!("切換到 {} 沒有成功：{what}；登入檔已還原成切換前", out.email));
            Err(AccErr::NotSwitched)
        }
        Err(e) => {
            crate::claude_login::log(&format!("切換到 {} 沒有成功：{what}；還原登入檔也失敗：{e}", out.email));
            Err(AccErr::NotSwitchedRollbackFailed)
        }
    }
}

/// 帳號正在切換、加入、刪除（或背景同步正在動登入檔）：額度查詢這一輪不查，免得把「切到一半」的登入記到錯的帳號。
/// 只看一眼，不佔著鎖。
pub(crate) fn switch_busy() -> bool {
    LOCK.try_lock().is_err()
}

/// `who`：查這份權杖是哪個帳號（正式是 `profile_lookup`，測試傳假的）。查不到或對不上只是「不回存」，切換照常
pub fn switch_impl(home: &Path, email: &str, fault: Fault, who: &dyn Fn(&[u8]) -> Lookup) -> R<SwitchOutcome> {
    let email = normalize_email(email).ok_or(AccErr::BadEmail)?;
    migrate_legacy(home);
    let dir = account_dir(home, &email)?;
    let tgt_cred = std::fs::read(dir.join(CRED)).map_err(|_| AccErr::NotFound)?;
    let tgt_frag = std::fs::read_to_string(dir.join(FRAG)).map_err(|_| AccErr::NotFound)?;
    serde_json::from_slice::<serde_json::Value>(&tgt_cred).map_err(|_| AccErr::Corrupt("帳號庫裡的權杖檔壞了"))?;
    uuid_of_fragment(&tgt_frag).ok_or(AccErr::Corrupt("帳號庫裡的帳號資訊壞了"))?;
    // 0. 存的登入沒有 refreshToken 就在動到任何檔案（回存、備份、換權杖）之前拒絕：
    //    切過去會立刻被撤銷，整台的 Claude 都會失效（10-30 工作機事故）。本機「切換」與遠端切換都經過這裡。
    if !has_refresh_token(&tgt_cred) {
        return Err(AccErr::IncompleteLogin);
    }

    // 1. 先把目前的權杖回存到它所屬的帳號（權杖會自動換新，庫裡的舊副本可能已失效）。
    //    回存前先查這份權杖真的是那個帳號：登入檔可能被別的程式換過（10-31 Orca 事故），對不上或查不到就不存
    let old_cred = read_cred(home)?;
    let old_cj = std::fs::read_to_string(cj_path(home)).ok();
    let cur = current_fragment(home)?;
    match (&old_cred, &cur) {
        (Some(c), Some((frag, uuid))) => {
            let cur_email = email_of_fragment(frag);
            let owner = saved_accounts(home).into_iter().find(|s| &s.uuid == uuid || Some(&s.email) == cur_email.as_ref()).ok_or(AccErr::CurrentUnsaved)?;
            let l = who(c);
            let (ok, what) = verdict(&l, &owner.uuid, &owner.email);
            if ok {
                atomic::write(&owner.dir.join(CRED), c, atomic::SETTINGS)?;
                atomic::write(&owner.dir.join(FRAG), frag.as_bytes(), atomic::SETTINGS)?;
                let _ = std::fs::remove_file(owner.dir.join(QUAR)); // 已有核對過的新權杖，舊的隔離檔沒用了
                // 上次確認可用（#1512 C）：只記時間；寫失敗不影響切換（不用 ?，不改切換的流程）
                let _ = write_usable_at(&owner.dir, crate::auth::now_ms() as i64);
                elog!("切走前核對 {}：{what}，已回存", owner.email);
            } else if matches!(l, Lookup::Timeout | Lookup::Failed) {
                // 查不到不代表不對：先隔離，切回這個帳號時再查（#591）
                atomic::write(&owner.dir.join(QUAR), c, atomic::SETTINGS)?;
                elog!("切走前核對 {}：{what}，先存成隔離檔，切回時再核對", owner.email);
            } else {
                elog!("切走前核對 {}：{what}，這次不回存", owner.email);
            }
        }
        (Some(_), None) => return Err(AccErr::CurrentUnsaved),
        _ => {}
    }

    // 1b. 要切去的帳號有隔離檔：切回這一刻查一次。相符就改用它（切換成功後才轉正）；不符或 401 刪掉；查不到留著下次再查
    let mut tgt_cred = tgt_cred;
    let mut quar_done: Option<bool> = None; // Some(true)＝轉正、Some(false)＝刪掉
    if let Ok(q) = std::fs::read(dir.join(QUAR)) {
        let tgt_uuid = uuid_of_fragment(&tgt_frag).unwrap_or_default();
        let l = if has_refresh_token(&q) { who(&q) } else { Lookup::Unauthorized };
        let (ok, what) = verdict(&l, &tgt_uuid, &email);
        if ok {
            tgt_cred = q;
            quar_done = Some(true);
            elog!("切回 {email} 前核對隔離檔：{what}，改用隔離檔");
        } else if matches!(l, Lookup::Timeout | Lookup::Failed) {
            elog!("切回 {email} 前核對隔離檔：{what}，留著下次再查");
        } else {
            quar_done = Some(false);
            elog!("切回 {email} 前核對隔離檔：{what}，刪掉");
        }
    }

    // 2. 先算好新的 .claude.json（算不出來就在動手前停下）
    let new_cj = match &old_cj {
        Some(t) => replace_fragment(t, &tgt_frag)?,
        None => format!("{{\n  \"{KEY}\": {}\n}}\n", tgt_frag.split('\n').collect::<Vec<_>>().join("\n  ")),
    };

    // 3. 備份（記憶體一份、磁碟一份；磁碟那份在只給本人的資料夾）
    ensure_store(home);
    let bk = backup_dir(home);
    if !bk.exists() {
        restrict_dir(&bk);
    }
    for f in ["credentials.json", "claude.json", ABSENT_CRED, ABSENT_CJ] {
        let _ = std::fs::remove_file(bk.join(f));
    }
    // 每個檔各記一個切換前的狀態：本來有就存內容，本來沒有就留一個空的記號（還原時刪掉新寫的那份）
    match &old_cred {
        Some(c) => atomic::write(&bk.join("credentials.json"), c, atomic::SETTINGS)?,
        None => atomic::write(&bk.join(ABSENT_CRED), b"", atomic::SETTINGS)?,
    }
    match &old_cj {
        Some(t) => atomic::write(&bk.join("claude.json"), t.as_bytes(), atomic::SETTINGS)?,
        None => atomic::write(&bk.join(ABSENT_CJ), b"", atomic::SETTINGS)?,
    }
    bump_switch_seq(home);

    // 4. 原子寫入；任何一步失敗就還原
    let apply = || -> std::io::Result<()> {
        atomic::write(&cred_path(home), &tgt_cred, atomic::SETTINGS)?;
        if fault == Fault::AfterCredentials {
            return Err(std::io::Error::other("injected"));
        }
        atomic::write(&cj_path(home), new_cj.as_bytes(), atomic::SETTINGS)
    };
    if let Err(e) = apply() {
        let gone_ok = |r: std::io::Result<()>| match r {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
        let r1 = match &old_cred {
            Some(c) => atomic::write(&cred_path(home), c, atomic::SETTINGS),
            None => gone_ok(std::fs::remove_file(cred_path(home))),
        };
        let r2 = match &old_cj {
            Some(t) => atomic::write(&cj_path(home), t.as_bytes(), atomic::SETTINGS),
            None => gone_ok(std::fs::remove_file(cj_path(home))),
        };
        return Err(if r1.is_err() || r2.is_err() {
            AccErr::Corrupt("切換失敗，而且還原也沒成功；備份在 .asn\\claude-backup 資料夾")
        } else {
            AccErr::from(e)
        });
    }
    match quar_done {
        Some(true) => {
            atomic::write(&dir.join(CRED), &tgt_cred, atomic::SETTINGS)?;
            let _ = std::fs::remove_file(dir.join(QUAR));
        }
        Some(false) => {
            let _ = std::fs::remove_file(dir.join(QUAR));
        }
        None => {}
    }
    mark_own_write(home);
    Ok(SwitchOutcome { email, notice: "切換好了，開著的 Claude 視窗不用重開。".into() })
}

/// 還原到最近一次切換之前：把切換前的備份（`.asn\\claude-backup`，只留最近一次）寫回去。
/// 沒有備份就什麼都不動。只給本機畫面的「還原」按鈕用，遠端指令碰不到這個入口。
pub fn undo_last_switch(home: &Path) -> R<String> {
    let bk = backup_dir(home);
    let no_backup = || AccErr::Corrupt("沒有可以還原的備份（只有切換過才有）");
    let gone_ok = |r: std::io::Result<()>| match r {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(AccErr::from(e)),
        _ => Ok(()),
    };
    // 登入檔：本來有就寫回內容；本來沒有（有「不存在」記號）就刪掉切換新寫的那份，算還原成功
    match std::fs::read(bk.join("credentials.json")) {
        Ok(cred) => atomic::write(&cred_path(home), &cred, atomic::SETTINGS)?,
        Err(_) if bk.join(ABSENT_CRED).exists() => gone_ok(std::fs::remove_file(cred_path(home)))?,
        Err(_) => return Err(no_backup()),
    }
    match std::fs::read(bk.join("claude.json")) {
        Ok(t) => atomic::write(&cj_path(home), &t, atomic::SETTINGS)?,
        Err(_) if bk.join(ABSENT_CJ).exists() => gone_ok(std::fs::remove_file(cj_path(home)))?,
        Err(_) => {}
    }
    mark_own_write(home);
    Ok("已還原到切換前的帳號，開著的 Claude 視窗不用重開。".into())
}

static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// 切換序號：每次切換寫完備份就加一。「隔一下再讀」期間若又有一次切換，備份已經是那一次的，不能拿來還原這一次（#1927 複審）
/// 以家目錄分開記（不同家目錄的切換互不相干）
static SWITCH_SEQ: std::sync::Mutex<Vec<(PathBuf, u64)>> = std::sync::Mutex::new(Vec::new());
pub fn switch_seq(home: &Path) -> u64 {
    SWITCH_SEQ.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(p, _)| p == home).map_or(0, |(_, n)| *n)
}
fn bump_switch_seq(home: &Path) {
    let mut v = SWITCH_SEQ.lock().unwrap_or_else(|e| e.into_inner());
    match v.iter_mut().find(|(p, _)| p == home) {
        Some((_, n)) => *n += 1,
        None => v.push((home.to_path_buf(), 1)),
    }
}
/// 切換前本來沒有的檔，在備份資料夾留的空記號
const ABSENT_CRED: &str = "credentials.absent";
const ABSENT_CJ: &str = "claude.absent";

// ---------- 自動加入／回存（背景每分鐘一次） ----------
/// 自動同步的結果（前端只拿得到 email，沒有權杖）
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(tag = "kind", content = "email", rename_all = "lowercase")]
pub enum AutoOutcome {
    /// 沒有登入、已是最新、或讀不全：什麼都沒做
    Nothing,
    /// 目前登入的帳號原本不在帳號庫，已加入
    Added(String),
    /// 已在帳號庫，但權杖自動換新過：已回存最新一份（Claude 不再每分鐘回存，只剩 Grok 用）
    Updated(String),
    /// 登入檔被別的程式（不是 ASN）換成另一個帳號：內容是權杖實際所屬的帳號（認不出來就用 .claude.json 寫的）
    External(String),
}

/// 做一次：目前登入不在庫就加入；已在庫就什麼都不做；沒登入什麼都不動。
/// 不再每分鐘回存：權杖和 .claude.json 可能被別的程式各換一半，配錯對存進庫裡會把別人的權杖存在這個帳號名下；
/// 回存只在切走那一刻、先核對過才做（見 `switch_impl`）。
/// 呼叫端要自己持有 `LOCK`（見 `auto_tick`），避免和切換同時寫檔。只比對與寫入檔案，權杖不進 log。
pub fn auto_sync(home: &Path) -> R<AutoOutcome> {
    let Some(_) = read_cred(home)? else { return Ok(AutoOutcome::Nothing) };
    let Some((frag, uuid)) = current_fragment(home)? else { return Ok(AutoOutcome::Nothing) };
    let Some(email) = email_of_fragment(&frag) else { return Ok(AutoOutcome::Nothing) };
    if saved_accounts(home).into_iter().any(|s| s.uuid == uuid || s.email == email) {
        return Ok(AutoOutcome::Nothing);
    }
    save_current(home)?;
    Ok(AutoOutcome::Added(email))
}

// ---------- 登入檔被別的程式改寫（像 Orca）：回報實際是哪個帳號 ----------
fn fingerprint(home: &Path) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    std::fs::read(cred_path(home)).ok().hash(&mut h);
    std::fs::read(cj_path(home)).ok().hash(&mut h);
    h.finish()
}
/// ASN 自己（切換、還原）寫進登入檔的是哪個帳號（以家目錄分開記）。不記指紋：Claude 開著時常改寫 .claude.json，
/// 切完到下一次背景檢查之間檔案多半已經不一樣了；只要帳號是 ASN 寫的那個、權杖也沒對到別的帳號，就不是別的程式換的
static OWN_WRITE: std::sync::Mutex<Vec<(PathBuf, Option<String>)>> = std::sync::Mutex::new(Vec::new());
fn mark_own_write(home: &Path) {
    let email = current_email(home);
    let mut v = OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    v.retain(|(p, _)| p != home);
    v.push((home.to_path_buf(), email));
}
/// 這次看到的帳號是不是 ASN 剛寫進去的那個；是就消掉這筆紀錄（只抵銷一次帳號變動）
fn take_own_write(home: &Path, claimed: &Option<String>) -> bool {
    let mut v = OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(i) = v.iter().position(|(p, e)| p == home && e == claimed) else { return false };
    v.remove(i);
    true
}
/// 目前的權杖檔和庫裡哪一個帳號存的那份一模一樣（只在本機比對位元組，不連外）
fn cred_owner(home: &Path) -> Option<String> {
    let cur = std::fs::read(cred_path(home)).ok()?;
    saved_accounts(home).into_iter().find(|s| std::fs::read(s.dir.join(CRED)).map(|b| b == cur).unwrap_or(false)).map(|s| s.email)
}

/// 外部改寫的偵測結果（只有 email，沒有權杖）
#[derive(Debug, PartialEq, Clone)]
pub struct ExternalChange {
    /// 權杖實際所屬的帳號（和庫裡某份權杖一模一樣才認得出來）
    pub actual: Option<String>,
    /// .claude.json 寫的帳號
    pub claimed: Option<String>,
}

/// 記著上一次看到的登入檔。只在本機比對檔案，不連外、不寫檔
#[derive(Default)]
pub struct Watch {
    fp: Option<u64>,
    email: Option<String>,
}
impl Watch {
    /// 登入檔和上次不同、不是 ASN 自己寫的，而且換了帳號（.claude.json 的帳號變了，或權杖其實是另一個帳號）才回報；
    /// Claude 自己換新權杖（帳號沒變、權杖認不出來）不算。第一次看到只記下來
    pub fn check(&mut self, home: &Path) -> Option<ExternalChange> {
        let fp = fingerprint(home);
        let claimed = current_email(home);
        let prev = self.fp.replace(fp);
        let prev_email = std::mem::replace(&mut self.email, claimed.clone());
        if prev.is_none() {
            // 第一次看到：ASN 在這之前切過的紀錄已經沒有可抵銷的對象，清掉免得之後少報一次
            OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| p != home);
            return None;
        }
        if prev == Some(fp) {
            return None;
        }
        let actual = cred_owner(home);
        let mismatch = actual.is_some() && actual != claimed;
        if !mismatch && prev_email != claimed && take_own_write(home, &claimed) {
            return None; // ASN 自己切的（之後 Claude 又改寫過 .claude.json 也一樣）
        }
        (prev_email != claimed || mismatch).then_some(ExternalChange { actual, claimed })
    }
}
impl ExternalChange {
    /// log 用的一句話（只有 email）
    pub fn line(&self) -> String {
        let c = self.claimed.as_deref().unwrap_or("（沒有帳號資訊）");
        match &self.actual {
            Some(a) if Some(a) == self.claimed.as_ref() => format!("登入檔被其他程式換過：現在是 {a}"),
            Some(a) => format!("登入檔被其他程式換過：權杖其實是 {a}，.claude.json 寫的是 {c}"),
            None => format!("登入檔被其他程式換過：.claude.json 寫的是 {c}，權杖認不出是哪個帳號"),
        }
    }
    pub fn outcome(&self) -> AutoOutcome {
        AutoOutcome::External(self.actual.clone().or_else(|| self.claimed.clone()).unwrap_or_default())
    }
}

/// 拿著 `lock` 做一次 `auto_sync`（背景工作傳進和切換、加入、刪除共用的那把 `LOCK`）
pub fn auto_tick(lock: &std::sync::Mutex<()>, home: &Path) -> R<AutoOutcome> {
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());
    auto_sync(home)
}

/// 防「登入到一半」誤存：Claude 登入新帳號時權杖檔和 .claude.json 不是同時寫好的，
/// 只在連續兩次檢查看到完全相同的內容時才動作（指紋只留在記憶體）。
#[derive(Default)]
pub struct Steady(Option<u64>);
impl Steady {
    pub fn settled(&mut self, home: &Path) -> bool {
        let now = Some(fingerprint(home));
        let ok = self.0 == now;
        self.0 = now;
        ok
    }
}

/// 背景工作：先等 `first`，之後每 `every` 看一次 asn-me.json 的開關，開著就同步一次；有動作就叫 `on_event`
pub async fn auto_loop(data_dir: PathBuf, first: std::time::Duration, every: std::time::Duration, on_event: impl Fn(&AutoOutcome) + Send + 'static) {
    tokio::time::sleep(first).await;
    let mut state = (Steady::default(), Watch::default());
    loop {
        let dd = data_dir.clone();
        let (mut steady_in, mut watch_in) = std::mem::take(&mut state);
        let r = tokio::task::spawn_blocking(move || {
            // 固定開啟（擁有者 10-24：不再有開關，asn-me.json 寫什麼都當開）；經共用層唯讀讀取，不搬檔
            let on = crate::settings::me_flags(&dd).auto_add_claude;
            if !on {
                return (vec![], (steady_in, watch_in));
            }
            let home = claude_home();
            let mut outs = vec![];
            if steady_in.settled(&home) {
                let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(x) = watch_in.check(&home) {
                    elog!("{}", x.line());
                    outs.push(x.outcome());
                }
                drop(_g);
                match auto_tick(&LOCK, &home) {
                    Ok(AutoOutcome::Nothing) | Err(_) => {}
                    Ok(o) => outs.push(o),
                }
            }
            (outs, (steady_in, watch_in))
        })
        .await;
        if let Ok((outs, st)) = r {
            state = st;
            for out in &outs {
                if let AutoOutcome::Added(e) = out {
                    elog!("已自動加入 {e}");
                }
                on_event(out);
            }
        }
        tokio::time::sleep(every).await;
    }
}

// ---------- Tauri 指令（前端只拿得到 AccountInfo） ----------

// 這幾支都會讀寫帳號檔、拿 LOCK（切換時最多再等 5 秒網路查帳號）：一律在背景執行緒跑，不佔畫面那條執行緒（todo-next-191）。
// 同步的 Tauri 指令跑在主執行緒，記憶體吃緊、磁碟在換頁時一卡幾秒，Windows 就判定「沒有回應」（11-03 asn.exe 被關、收發室跟著斷）。
// 改成非同步後可能同時跑兩支：讀寫一律在同一把 LOCK 底下，照舊排隊。
// 背景執行緒出錯（panic）不能吞掉：吞掉的話畫面會顯示「沒有任何帳號」，看起來像帳號全不見了。記 log、回一句人話給畫面
const READ_FAILED: &str = "暫時讀不到帳號，請稍後再試";
async fn off_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| {
        elog!("帳號指令的背景工作失敗：{e}");
        READ_FAILED.to_string()
    })
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_accounts_list() -> Result<Vec<AccountInfo>, String> {
    off_main(|| {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        list(&claude_home())
    })
    .await
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_current() -> Result<Option<AccountInfo>, String> {
    off_main(|| {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let home = claude_home();
        // 檔案在、卻讀不出帳號：回錯誤讓畫面寫「讀不到」，不當成沒登入（#1880）
        let path = crate::claude_login::live_json_path(&home, std::env::var_os("CLAUDE_CONFIG_DIR"));
        if let crate::claude_login::Login::Unreadable(why) = crate::claude_login::read_login_retry(&path, std::time::Duration::from_millis(150)) {
            crate::claude_login::log(&format!("{}：{why}", crate::claude_login::UNREADABLE_TEXT));
            return Err(crate::claude_login::UNREADABLE_TEXT.to_string());
        }
        Ok(current_login(&home))
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_save() -> Result<AccountInfo, String> {
    off_main(|| {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        save_current(&claude_home()).map_err(|e| e.to_string())
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_switch(email: String) -> Result<SwitchOutcome, String> {
    off_main(move || local_switch(&email)).await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_delete(email: String) -> Result<(), String> {
    off_main(move || {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        delete(&claude_home(), &email).map_err(|e| e.to_string())
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_undo() -> Result<String, String> {
    off_main(|| {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        undo_last_switch(&claude_home()).map_err(|e| e.to_string())
    })
    .await?
}
/// 本機切換（Tauri 指令與遠端切換共用同一個入口，同一把鎖）。
/// 「隔一下再讀一次」（擋開著的視窗晚一步把舊帳號寫回去）在鎖外面睡，不擋設定頁與背景同步；再讀時重新拿鎖，對不上就還原
pub fn local_switch(email: &str) -> Result<SwitchOutcome, String> {
    let home = claude_home();
    let cfg = std::env::var_os("CLAUDE_CONFIG_DIR");
    let (out, seq) = {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let out = switch_verified(&home, email, cfg.clone(), std::time::Duration::ZERO).map_err(|e| e.to_string())?;
        (out, switch_seq(&home))
    };
    std::thread::sleep(std::time::Duration::from_secs(2));
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    recheck_switched(&home, out, seq, &cfg, std::time::Duration::from_millis(150)).map_err(|e| e.to_string())
}
/// 帳號庫清單（遠端回報用）
pub fn local_list() -> Vec<AccountInfo> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    list(&claude_home())
}

#[cfg(test)]
mod tests;
