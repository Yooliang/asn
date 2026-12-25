use crate::bridge::alert_key::AlertKey;
use crate::partner::id::{DisplayName, PartnerId};
use std::collections::HashMap;
use std::sync::Mutex;

pub(crate) const STUCK_AFTER_MS: u64 = 5 * 60_000;
pub(crate) const COOLDOWN_MS: u64 = 30 * 60_000;
pub(crate) const EXCERPT_MAX_LINES: usize = 15;
const LINE_MAX_CHARS: usize = 100;
pub(crate) const EXCERPT_MAX_CHARS: usize = 600;
const MIN_OPTIONS: usize = 2;
const OPTION_WINDOW: usize = 8;
const PROCEED: &str = "Do you want to proceed?";
const SWITCH_MODEL: &str = "Switch model?";
const PROMPTS: [&str; 2] = [PROCEED, SWITCH_MODEL];
const REDACTED: &str = "（這一行可能含密碼或憑證，已省略）";
const SECRET_WORDS: [&str; 13] = ["password", "passwd", "secret", "token", "api_key", "apikey", "authorization", "bearer ", "sk-", "-----begin", "ghp_", "gho_", "github_pat_"];
const SECRET_PREFIXES: [(&str, usize); 3] = [("AKIA", 12), ("AIza", 20), ("eyJ", 10)];
const SECRET_ENV_PARTS: [&str; 8] = ["KEY", "TOKEN", "SECRET", "PASS", "PWD", "CRED", "AUTH", "PRIVATE"];
const LONG_RUN: usize = 32;

pub(crate) const PARTNER_TEXT: &str = "你的視窗卡在確認框超過 5 分鐘，可能是子代理在等權限；可以停掉它，換只用編輯工具的方式重做。";
pub(crate) const PARTNER_SWITCH_TEXT: &str = "你的視窗卡在切換模型的確認框超過 5 分鐘，等本人回答要不要切換；ASN 不會代替本人按。";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StuckPrompt {
    pub name: String,
    pub excerpt: String,
    pub partner: Option<PartnerId>,
    pub switch_model: bool,
    pub screen_code: Option<&'static str>,
}

impl StuckPrompt {
    pub(crate) fn tells_partner(&self) -> bool {
        self.screen_code.is_none()
    }
}

#[path = "stuck_prompt_screens.rs"]
mod screens;

fn prompt_kind(line: &str) -> Option<bool> {
    let head = line_head(line);
    PROMPTS.iter().find(|p| head.starts_with(**p)).map(|p| *p == SWITCH_MODEL)
}

fn line_head(line: &str) -> &str {
    line.trim_start_matches(|c: char| c.is_whitespace() || "│┃║|⎿".contains(c))
}

/// 這一行是不是編號選項（`1. Yes`、`❯ 2. No`）
fn is_option_line(line: &str) -> bool {
    let h = line_head(line).trim_start_matches(|c: char| c == '❯' || c == '›' || c == '>' || c.is_whitespace());
    let digits = h.chars().take_while(char::is_ascii_digit).count();
    digits > 0 && digits <= 2 && h[digits..].starts_with(". ") && !h[digits + 2..].trim().is_empty()
}

/// 選項行上有 ❯ 游標（`❯ 1. Yes`）。`>` 不算：那是 markdown 引用
fn has_cursor(line: &str) -> bool {
    let h = line_head(line);
    (h.starts_with('❯') || h.starts_with('›')) && is_option_line(line)
}

fn is_key_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// 字首之後接著至少 `min` 個金鑰字元
fn has_prefixed_key(line: &str, prefix: &str, min: usize) -> bool {
    line.match_indices(prefix).any(|(i, _)| line[i + prefix.len()..].chars().take_while(|c| is_key_char(*c)).count() >= min)
}

/// `xoxb-`、`xoxp-` 之類（Slack）
fn has_slack_token(line: &str) -> bool {
    line.match_indices("xox").any(|(i, _)| {
        let mut it = line[i + 3..].chars();
        matches!((it.next(), it.next()), (Some(a), Some('-')) if a.is_ascii_alphabetic())
    })
}

/// `://帳號:密碼@主機`
fn has_url_credentials(line: &str) -> bool {
    line.match_indices("://").any(|(i, _)| {
        let rest = &line[i + 3..];
        let authority = rest.split(|c: char| c == '/' || c.is_whitespace()).next().unwrap_or("");
        authority.rfind('@').is_some_and(|at| authority[..at].contains(':'))
    })
}

/// `DB_PASS=值`：全大寫的名稱含 KEY／TOKEN／SECRET／PASS 等，等號後面有值
fn has_secret_assignment(line: &str) -> bool {
    line.split_whitespace().any(|tok| {
        let Some((name, value)) = tok.split_once('=') else { return false };
        let name = name.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
        let upper_name = !name.is_empty() && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
        upper_name && !value.is_empty() && SECRET_ENV_PARTS.iter().any(|p| name.contains(p))
    })
}

/// 連續 32 字以上的 hex，或同時有大寫、小寫、數字的 base64／base64url 字串（只有小寫的長路徑、長單字不算）
fn has_long_secret_run(line: &str) -> bool {
    line.split(|c: char| !(c.is_ascii_alphanumeric() || "+/=_-".contains(c))).any(|run| {
        let run = run.trim_matches(|c: char| "=/-_+".contains(c));
        if run.chars().count() < LONG_RUN {
            return false;
        }
        let hex = run.chars().all(|c| c.is_ascii_hexdigit());
        let mixed = run.chars().any(|c| c.is_ascii_uppercase()) && run.chars().any(|c| c.is_ascii_lowercase()) && run.chars().any(|c| c.is_ascii_digit());
        hex || mixed
    })
}

/// 這一行是不是可能含密碼、憑證（寧可多擋，不可漏）
fn is_secret_line(line: &str) -> bool {
    let low = line.to_lowercase();
    let dashed = low.replace('-', "_");
    SECRET_WORDS.iter().any(|w| low.contains(w))
        // `api-key`、`api_key`、`apikey` 不分連字號與底線
        || dashed.contains("api_key")
        || SECRET_PREFIXES.iter().any(|(p, n)| has_prefixed_key(line, p, *n))
        || has_slack_token(line)
        || has_url_credentials(line)
        || has_secret_assignment(line)
        || has_long_secret_run(line)
}

fn shorten(line: &str) -> String {
    if line.chars().count() > LINE_MAX_CHARS {
        let mut s: String = line.chars().take(LINE_MAX_CHARS).collect();
        s.push('…');
        return s;
    }
    line.to_string()
}

pub(crate) fn excerpt_of(screen: &str) -> Option<String> {
    analyze(screen).map(|(e, _, _)| e)
}

fn detect(screen: &str) -> Option<(String, String, bool, Option<&'static str>)> {
    if let Some((excerpt, basis, switch_model)) = analyze(screen) {
        return Some((excerpt, basis, switch_model, None));
    }
    screens::detect(screen).map(|f| (f.excerpt, f.basis, false, Some(f.code)))
}

fn analyze(screen: &str) -> Option<(String, String, bool)> {
    let lines: Vec<&str> = screen.lines().collect();
    let idx = lines.iter().rposition(|l| prompt_kind(l).is_some())?;
    let switch_model = prompt_kind(lines[idx])?;
    let below = &lines[idx + 1..];
    let options = below.iter().take(OPTION_WINDOW).filter(|l| is_option_line(l)).count();
    let plain = super::claude_screen::classify(screen).is_some_and(|s| super::claude_screen::needs_arrows(&s));
    if !plain && (options < MIN_OPTIONS || !below.iter().take(OPTION_WINDOW).any(|l| has_cursor(l))) {
        return None;
    }
    if switch_model {
        let mut kept: Vec<String> = Vec::new();
        for l in std::iter::once(&lines[idx]).chain(below.iter().take(OPTION_WINDOW).filter(|l| is_option_line(l))) {
            let clean = super::claude_screen::strip_unsafe(l);
            let clean = clean.trim_end();
            kept.push(if is_secret_line(clean) { REDACTED.to_string() } else { shorten(clean) });
        }
        let text: String = kept.join("\n").chars().take(EXCERPT_MAX_CHARS).collect();
        return Some((text.clone(), text, true));
    }
    let start = idx.saturating_sub(EXCERPT_MAX_LINES - 6);
    let end = lines.len().min(start + EXCERPT_MAX_LINES);
    let mut kept: Vec<String> = Vec::new();
    // 命中機密的那一行，下一行也省略（長指令折行，值會跑到下一行）；提示字樣與選項不省略，使用者要看得到
    let mut prev_secret = false;
    for l in &lines[start..end] {
        let clean = super::claude_screen::strip_unsafe(l);
        let clean = clean.trim_end();
        let structural = prompt_kind(clean).is_some() || is_option_line(clean);
        let secret = is_secret_line(clean);
        kept.push(if secret || (prev_secret && !structural) { REDACTED.to_string() } else { shorten(clean) });
        prev_secret = secret;
    }
    while kept.last().is_some_and(|l| l.trim().is_empty()) {
        kept.pop();
    }
    // 超過字數上限就從最上面的行開始丟，提示字樣與選項（在下面）留著
    while kept.len() > 1 && kept.join("\n").chars().count() > EXCERPT_MAX_CHARS {
        kept.remove(0);
    }
    let text: String = kept.join("\n").chars().take(EXCERPT_MAX_CHARS).collect();
    let top = lines[..idx].iter().rposition(|l| l.trim_start().starts_with("──")).filter(|t| *t >= start);
    let basis = lines[top.unwrap_or(start)..end].iter().map(|l| super::claude_screen::strip_unsafe(l).trim_end().to_string()).collect::<Vec<_>>().join("\n");
    Some((text, super::claude_screen::without_countdown(&basis), switch_model))
}

struct Track {
    hash: String,
    since: u64,
    told: bool,
}

/// 已通知紀錄的存檔名（機器資料夾底下）。只存鍵（對話編號，沒有才用夥伴代號）、視窗名、畫面雜湊、時間，不存畫面文字。
/// 格式：`{"version":2,"sent":[{"key":"s:<對話編號>"|"p:<夥伴代號>","window":…,"hash":…,"at":…}]}`；
/// 以前用名字當鍵的紀錄讀進來就丟掉（#2479）
pub(crate) const STATE_FILE: &str = "stuck-prompt-state.json";

#[derive(serde::Serialize, serde::Deserialize)]
struct SentRec {
    #[serde(default)]
    key: String,
    window: String,
    hash: String,
    at: u64,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct SentFile {
    #[serde(default)]
    version: u64,
    #[serde(default)]
    sent: Vec<SentRec>,
}

/// 一筆通知紀錄
struct Sent {
    hash: String,
    at: u64,
    /// 當時的視窗名（只存檔給人看，不當鍵）
    window: String,
}

/// 這個視窗在紀錄裡的鍵（改名不影響）；兩樣都認不出就沒有鍵
pub(crate) fn key_for(partner: Option<&PartnerId>, session_id: Option<&str>) -> Option<AlertKey> {
    AlertKey::of(partner, session_id)
}

/// 認不出鍵的視窗寫進 log 的那一行（純函式，#2479）：只有終端編號，不放名字與畫面
pub(crate) fn unkeyed_line(term_id: &str) -> String {
    format!("保底通知：終端第 {term_id} 號窗格還沒認到是哪位夥伴、也沒有對話編號，先不計時")
}

/// 每扇視窗的「這段畫面從何時起沒變」與通知紀錄。純邏輯（存檔只在呼叫 `save_if_dirty` 時動）
#[derive(Default)]
pub(crate) struct StuckWatch {
    /// 鍵（見 key_for）→ 這段畫面的計時
    tracks: HashMap<AlertKey, Track>,
    /// 鍵 → 上次通知的（畫面雜湊, 時間）：框消失又出現時，冷卻內同一段不重寄；重啟 ASN 後也一樣（存檔）
    sent: HashMap<AlertKey, Sent>,
    file: Option<std::path::PathBuf>,
    dirty: bool,
    /// 認不出鍵（沒代號也沒對話編號）、已經寫過 log 的終端編號：每扇視窗只寫一次（#2479）。
    /// 只增不減，每扇視窗一筆、量很小
    unkeyed_logged: Vec<String>,
}

impl StuckWatch {
    /// 讀存檔：沒有或壞了當空；超過冷卻的舊紀錄丟掉。之後有新的通知紀錄就能存回這個檔
    pub(crate) fn load(file: &std::path::Path, now: u64) -> StuckWatch {
        let parsed: SentFile = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let version = Some(parsed.version);
        let sent = parsed
            .sent
            .into_iter()
            .filter(|r| now.saturating_sub(r.at) < COOLDOWN_MS)
            .filter_map(|r| Some((AlertKey::from_file(version, &r.key)?, Sent { hash: r.hash, at: r.at, window: r.window })))
            .collect();
        StuckWatch { sent, file: Some(file.to_path_buf()), ..Default::default() }
    }

    /// 有新的通知紀錄才寫檔（原子寫入）；寫失敗回錯誤給呼叫端記 log，記憶體裡的紀錄照常有效
    pub(crate) fn save_if_dirty(&mut self) -> Result<(), String> {
        let Some(file) = self.file.as_ref().filter(|_| self.dirty) else { return Ok(()) };
        self.dirty = false;
        let sent = self.sent.iter().map(|(k, s)| SentRec { key: k.as_str().to_string(), window: s.window.clone(), hash: s.hash.clone(), at: s.at }).collect();
        let body = SentFile { version: crate::bridge::alert_key::FILE_VERSION, sent };
        let text = serde_json::to_string(&body).map_err(|e| e.to_string())?;
        crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }

    /// 沒有對話編號的版本（代號照視窗名固定給一個）；正式碼一律用 [`Self::observe_session`]，這個只留給測試
    #[cfg(test)]
    pub(crate) fn observe(&mut self, shown: &DisplayName, screen: Option<&str>, now: u64) -> Option<StuckPrompt> {
        self.observe_session(shown, Some(&crate::bridge::alert_key::test_partner(&shown.to_string())), None, screen, now)
    }

    pub(crate) fn observe_session(&mut self, shown: &DisplayName, partner: Option<&PartnerId>, session_id: Option<&str>, screen: Option<&str>, now: u64) -> Option<StuckPrompt> {
        let key = key_for(partner, session_id)?;
        let Some((excerpt, basis, switch_model, screen_code)) = screen.and_then(detect) else {
            self.tracks.remove(&key);
            return None;
        };
        let hash = crate::term_remote::hash_hex(&basis);
        let track = self.tracks.entry(key.clone()).or_insert_with(|| Track { hash: hash.clone(), since: now, told: false });
        if track.hash != hash {
            // 畫面變了：重新算
            *track = Track { hash: hash.clone(), since: now, told: false };
        }
        if track.told || now.saturating_sub(track.since) < STUCK_AFTER_MS {
            return None;
        }
        if screen_code.is_some() && partner.is_some_and(|p| crate::perm_remote::asked(&p.to_string())) {
            return None;
        }
        track.told = true;
        if self.sent.get(&key).is_some_and(|s| s.hash == hash && now.saturating_sub(s.at) < COOLDOWN_MS) {
            return None;
        }
        self.sent.retain(|_, s| now.saturating_sub(s.at) < COOLDOWN_MS);
        self.sent.insert(key, Sent { hash, at: now, window: shown.to_string() });
        self.dirty = true;
        Some(StuckPrompt { name: shown.to_string(), excerpt, partner: partner.cloned(), switch_model, screen_code })
    }

    #[cfg(test)]
    pub(crate) fn tick(&mut self, shown: &DisplayName, screen: Option<&str>, now: u64, note: &dyn Fn(&str)) {
        self.tick_session("t", shown, Some(&crate::bridge::alert_key::test_partner(&shown.to_string())), None, screen, now, note);
    }

    /// 背景讀畫面每讀到一次就呼叫一次（term.rs 的接縫）：該通知就放進佇列、記一行說明、把已寄紀錄存檔。
    /// 抽成這個函式是為了能用假畫面與假時鐘從頭走到寄出（串接測試）。`term_id`＝終端編號（只拿來記 log，不當鍵）。
    ///
    /// 沒代號也沒對話編號的視窗認不出是誰，不能計時（`observe_session` 會直接略過），這一類每扇視窗只記一行。
    /// 這種視窗是還沒進到對話、在等本人按第一次確認的視窗：由 awaiting 路徑（launch/awaiting.rs）負責，
    /// 它在名單上標「視窗開著，但在等你按確認」、寄信時回覆原因，不走這裡的 5 分鐘通知；
    /// 認到代號或進了對話之後才開始計時
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn tick_session(&mut self, term_id: &str, shown: &DisplayName, partner: Option<&PartnerId>, session_id: Option<&str>, screen: Option<&str>, now: u64, note: &dyn Fn(&str)) {
        if key_for(partner, session_id).is_none() && !self.unkeyed_logged.iter().any(|t| t == term_id) {
            self.unkeyed_logged.push(term_id.to_string());
            note(&unkeyed_line(term_id));
        }
        if let Some(p) = self.observe_session(shown, partner, session_id, screen, now) {
            note(&format!("夥伴「{}」的畫面停在{}超過 5 分鐘，已排通知", p.name, p.screen_code.unwrap_or("確認框")));
            push_pending(p);
            if let Err(e) = self.save_if_dirty() {
                note(&format!("保底通知的已寄紀錄存不進檔案，重啟後可能重寄：{e}"));
            }
        }
    }

    /// 已經不在名單上的視窗：計時拿掉。`keys`＝還在名單上的視窗的鍵（用 [`key_for`] 算）
    pub(crate) fn retain_windows(&mut self, keys: &[AlertKey]) {
        self.tracks.retain(|k, _| keys.contains(k));
        // 通知紀錄不跟著名單拿掉：剛重啟時名單還沒配對好，拿掉就等於冷卻作廢；過期的在 observe 裡丟
    }
}

/// 背景讀畫面放進來、收發室取走（只在記憶體）
static PENDING: Mutex<Vec<StuckPrompt>> = Mutex::new(Vec::new());
/// 測試用：會動到全域佇列的測試（這個檔與 bridge 的串接測試）一次只跑一個
#[cfg(test)]
pub(crate) static QUEUE_TEST_LOCK: Mutex<()> = Mutex::new(());
/// 佇列最多放幾筆（收發室一直取不走時不無限長）
const PENDING_MAX: usize = 50;

pub(crate) fn push_pending(p: StuckPrompt) {
    if let Ok(mut g) = PENDING.lock() {
        if g.len() < PENDING_MAX {
            g.push(p);
        }
    }
}

pub(crate) fn take_pending() -> Vec<StuckPrompt> {
    PENDING.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: u64 = 1_800_000_000_000;
    const BOX: &str = "● 好的\n──────\n Bash command\n   cd x && rm y\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";

    fn watch_once(w: &mut StuckWatch, screen: &str, now: u64) -> Option<StuckPrompt> {
        w.observe(&shown("甲"), Some(screen), now)
    }

    fn shown(text: &str) -> DisplayName {
        DisplayName::new(text)
    }

    #[test]
    fn 有提示字樣加編號選項_滿五分鐘才通知() {
        let mut w = StuckWatch::default();
        assert_eq!(watch_once(&mut w, BOX, T), None, "剛出現");
        assert_eq!(watch_once(&mut w, BOX, T + STUCK_AFTER_MS - 1), None, "差一毫秒");
        let p = watch_once(&mut w, BOX, T + STUCK_AFTER_MS).expect("滿五分鐘");
        assert_eq!(p.name, "甲");
        assert!(p.excerpt.contains("Do you want to proceed?") && p.excerpt.contains("1. Yes") && p.excerpt.contains("2. No"));
    }

    #[test]
    fn 切換模型框_滿五分鐘通知_標明是切換模型() {
        let above = (1..=10).map(|i| format!("上方內容 {i}\n")).collect::<String>();
        for explanation in [
            " This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n",
            " This conversation is cached for the current model. Switching to Sonnet means the full\n history gets re-read.\n",
        ] {
            let screen = format!("{above}──────\n Switch model?\n Your next response will be slower and use more tokens\n\n{explanation}\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n");
            let mut w = StuckWatch::default();
            assert_eq!(watch_once(&mut w, &screen, T), None, "剛出現");
            let p = watch_once(&mut w, &screen, T + STUCK_AFTER_MS).expect("滿五分鐘");
            assert!(p.switch_model);
            assert_eq!(p.excerpt, " Switch model?\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back");
            assert!(!p.excerpt.contains(REDACTED) && !p.excerpt.contains("tokens") && !p.excerpt.contains("上方內容"), "擷取只取標題與選項：{}", p.excerpt);
        }
        assert!(PARTNER_SWITCH_TEXT.contains("切換模型") && PARTNER_SWITCH_TEXT.contains("不會代替本人按"));
        let secret_before = "──────\n export API_KEY=1 \\\n Switch model?\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n";
        let excerpt = excerpt_of(secret_before).expect("切換模型框");
        assert!(!excerpt.contains("API_KEY"), "機密行要省略：{excerpt}");
        assert!(excerpt.contains("Switch model?") && excerpt.contains("1. Yes, switch to Sonnet") && excerpt.contains("2. No, go back"), "切換模型標題與選項是結構行，不跟著機密行省略：{excerpt}");
    }

    #[test]
    fn 畫面有兩種提示字樣_照最後出現的框標記() {
        let proceed = " Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
        let switch = " Switch model?\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n";
        for (screen, expected) in [(format!("{proceed}{switch}"), true), (format!("{switch}{proceed}"), false)] {
            let mut w = StuckWatch::default();
            assert_eq!(watch_once(&mut w, &screen, T), None, "剛出現：{screen}");
            let p = watch_once(&mut w, &screen, T + STUCK_AFTER_MS).expect("滿五分鐘");
            assert_eq!(p.switch_model, expected, "{screen}");
        }
    }

    #[test]
    fn 沒有提示字樣_或沒有編號選項_不通知() {
        let mut w = StuckWatch::default();
        for s in ["", "隨便一段畫面\n❯ 1. Yes\n  2. No", "我問你：Do you want to proceed?\n好", "Do you want to proceed?\n(沒有選項)", "Do you want to proceed?\n 1. 只有一條", "Switch model?\n(沒有選項)", "● Switch model?\n  1. 好\n  2. 不好"] {
            watch_once(&mut w, s, T);
            assert_eq!(watch_once(&mut w, s, T + 10 * STUCK_AFTER_MS), None, "{s}");
        }
    }

    #[test]
    fn 行中夾著切換模型字樣的問句選單_不算切換模型框_改算認不出的選單() {
        let mut w = StuckWatch::default();
        let quoted = "我問你：Switch model?\n❯ 1. Yes\n  2. No";
        watch_once(&mut w, quoted, T);
        let p = watch_once(&mut w, quoted, T + STUCK_AFTER_MS).expect("問句加可選的編號選單");
        assert!(!p.switch_model && p.screen_code == Some("attention") && !p.tells_partner(), "{p:?}");
    }

    #[test]
    fn 一般對話夾一句提示字樣不算_行首是_ai_回覆或使用者打的字() {
        let mut w = StuckWatch::default();
        let chat = "● Do you want to proceed?\n  1. 好\n  2. 不好\n> Do you want to proceed?\n 1. a\n 2. b\n";
        watch_once(&mut w, chat, T);
        assert_eq!(watch_once(&mut w, chat, T + 10 * STUCK_AFTER_MS), None);
    }

    #[test]
    fn 畫面變了重新算_同一段只通知一次() {
        let mut w = StuckWatch::default();
        let other = BOX.replace("rm y", "rm z");
        watch_once(&mut w, BOX, T);
        assert_eq!(watch_once(&mut w, &other, T + STUCK_AFTER_MS - 1), None, "換了一個框，從頭算");
        assert_eq!(watch_once(&mut w, &other, T + STUCK_AFTER_MS), None, "新的框才過一毫秒");
        assert!(watch_once(&mut w, &other, T + 2 * STUCK_AFTER_MS - 1).is_some());
        assert_eq!(watch_once(&mut w, &other, T + 3 * STUCK_AFTER_MS), None, "同一次卡住只通知一次");
        assert_eq!(watch_once(&mut w, &other, T + 50 * STUCK_AFTER_MS), None, "放再久也不重寄");
    }

    #[test]
    fn 框之外的畫面一直在變_不影響計時() {
        let mut w = StuckWatch::default();
        let at = |n: u64| format!("✻ Working… ({n}s · esc to interrupt)\n{BOX}");
        watch_once(&mut w, &at(1), T);
        assert!(watch_once(&mut w, &at(301), T + STUCK_AFTER_MS).is_some(), "計時器在跑，框沒動");
    }

    #[test]
    fn 框消失就重置_冷卻內同一段不重寄_冷卻後可以再寄() {
        let mut w = StuckWatch::default();
        watch_once(&mut w, BOX, T);
        assert!(watch_once(&mut w, BOX, T + STUCK_AFTER_MS).is_some());
        let t1 = T + STUCK_AFTER_MS;
        assert_eq!(w.observe(&shown("甲"), Some("一般畫面"), t1 + 1000), None, "框消失");
        // 冷卻內又出現同一段：滿五分鐘也不寄
        let t2 = t1 + 60_000;
        watch_once(&mut w, BOX, t2);
        assert_eq!(watch_once(&mut w, BOX, t2 + STUCK_AFTER_MS), None, "冷卻內同一段不重寄");
        // 超過冷卻又出現：滿五分鐘再寄
        w.observe(&shown("甲"), Some("一般畫面"), t1 + COOLDOWN_MS);
        let t3 = t1 + COOLDOWN_MS + 1000;
        watch_once(&mut w, BOX, t3);
        assert!(watch_once(&mut w, BOX, t3 + STUCK_AFTER_MS).is_some(), "冷卻過了");
    }

    #[test]
    fn 視窗結束也重置_兩扇視窗各算各的() {
        let mut w = StuckWatch::default();
        w.observe(&shown("甲"), Some(BOX), T);
        w.observe(&shown("乙"), Some(BOX), T + 1000);
        assert_eq!(w.observe(&shown("甲"), None, T + 2000), None, "視窗結束");
        assert_eq!(w.observe(&shown("甲"), Some(BOX), T + STUCK_AFTER_MS), None, "甲重新算");
        assert!(w.observe(&shown("乙"), Some(BOX), T + 1000 + STUCK_AFTER_MS).is_some(), "乙照原本的時間");
    }

    #[test]
    fn 擷取只取提示字樣附近_最多十五行_去掉控制字元() {
        let mut s = String::new();
        for i in 0..40 {
            s.push_str(&format!("前面第 {i} 行\n"));
        }
        s.push_str("──────\n echo \u{1b}[31m紅\u{202E}反\u{7}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n");
        for i in 0..40 {
            s.push_str(&format!("後面第 {i} 行\n"));
        }
        // 後面還有很多行時，最後一個提示字樣仍在中間：擷取範圍固定在附近
        let e = excerpt_of(&s).unwrap();
        assert!(e.lines().count() <= EXCERPT_MAX_LINES, "{e}");
        assert!(e.contains("Do you want to proceed?") && e.contains("2. No"));
        assert!(!e.contains("前面第 0 行") && !e.contains("後面第 39 行"), "不帶整個畫面：{e}");
        assert!(!e.contains('\u{1b}') && !e.contains('\u{202E}') && !e.contains('\u{7}'), "控制字元要去掉：{e:?}");
    }

    #[test]
    fn 擷取有字數上限_長行截斷_機密字樣整行省略() {
        let long = "長".repeat(500);
        let s = format!("{long}\n curl -H 'Authorization: Bearer abc.def' x\n export API_KEY=1\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n");
        let e = excerpt_of(&s).unwrap();
        assert!(e.chars().count() <= EXCERPT_MAX_CHARS, "{}", e.chars().count());
        assert!(!e.contains("abc.def") && !e.contains("API_KEY"), "{e}");
        assert!(e.contains(REDACTED));
        assert!(e.contains("Do you want to proceed?") && e.contains("2. No"), "上限內留下提示字樣與選項：{e}");
    }

    fn with_line(line: &str) -> String {
        format!("──────\n {line}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n")
    }

    #[test]
    fn 各種金鑰樣式整行省略() {
        let b64 = "Zm9vYmFyQmF6MTIzNDU2Nzg5MEFiQ2RFZkdoSWo";
        let hex = "0123456789abcdef0123456789abcdef";
        let bad: Vec<String> = vec![
            "echo ghp_abcdefghijklmnopqrstuvwxyz0123".into(),
            "echo gho_abcdefghijklmnopqrstuvwxyz0123".into(),
            "echo github_pat_11ABCDEFG0abcdef".into(),
            "aws --key AKIAIOSFODNN7EXAMPLE".into(),
            "curl 'https://x/?key=AIzaSyA-abcdefghijklmnopqrstuvwxyz'".into(),
            "echo xoxb-1234-5678-abcdef".into(),
            "echo xoxp-1234".into(),
            "echo eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9".into(),
            "curl -H 'api-key: abc'".into(),
            "curl -H 'X-API-KEY: abc'".into(),
            "curl --apikey abc".into(),
            "git clone https://user:pw1234@github.com/a/b".into(),
            "DB_PASS=hunter2 ./run".into(),
            "export MY_KEY=abc".into(),
            "GH_TOKEN=abc gh pr list".into(),
            "APP_SECRET=abc node a.js".into(),
            format!("echo {hex}"),
            format!("echo {b64}"),
        ];
        for line in &bad {
            let e = excerpt_of(&with_line(line)).unwrap();
            assert!(e.contains(REDACTED), "要省略：{line} → {e}");
            assert!(e.contains("Do you want to proceed?") && e.contains("2. No"), "提示字樣與選項要留著：{e}");
        }
    }

    #[test]
    fn 一般指令不被誤擋() {
        let good = [
            "docker compose config -q 2>&1 | head -5",
            "git clone https://github.com/a/b",
            "git clone git@github.com:a/b.git",
            "curl https://example.com/api/v1/items?page=2",
            "cd /home/user/projects/some-very-long-directory-name/sub-directory-name && ls",
            "echo xoxo hello",
            "AKIA",
            "PORT=8080 node server.js",
            "LOAN_WATCH_STATE_PATH=/app/data/state.json",
            "pnpm exec vue-tsc -b",
        ];
        for line in good {
            let e = excerpt_of(&with_line(line)).unwrap();
            assert!(!e.contains(REDACTED), "不該省略：{line} → {e}");
            assert!(e.contains(line), "{line}");
        }
    }

    #[test]
    fn 命中那一行的下一行也省略_折行的值不外洩() {
        let s = "──────\n curl -H 'Authorization: Bearer\n   abc.def.ghi' https://x\n 這行不相關\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
        let e = excerpt_of(s).unwrap();
        assert!(!e.contains("abc.def.ghi"), "折到下一行的值要省略：{e}");
        assert!(e.contains("這行不相關"), "只多省略一行：{e}");
        // 命中的行緊貼著提示字樣時，提示字樣與選項仍留著
        let t = "──────\n export API_KEY=1 \\\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
        let e = excerpt_of(t).unwrap();
        assert!(e.contains("Do you want to proceed?") && e.contains("1. Yes") && e.contains("2. No"), "{e}");
    }

    #[test]
    fn ai_回覆裡縮排的提示字樣加編號清單_沒有游標不是確認框() {
        let mut w = StuckWatch::default();
        for s in [
            // 兩格縮排的 markdown 清單（前面沒有 ●）
            "  Do you want to proceed?\n  1. 好\n  2. 不好\n",
            // 程式碼區塊裡
            "```\nDo you want to proceed?\n1. Yes\n2. No\n```\n",
            // markdown 引用的 > 不算游標
            "Do you want to proceed?\n> 1. Yes\n  2. No\n",
        ] {
            assert_eq!(excerpt_of(s), None, "{s}");
            watch_once(&mut w, s, T);
            assert_eq!(watch_once(&mut w, s, T + 10 * STUCK_AFTER_MS), None, "{s}");
        }
    }

    #[test]
    fn 真的權限框畫面照樣判成確認框() {
        macro_rules! fx {
            ($n:literal) => {
                (include_str!(concat!("../../tests/fixtures/term-screens/", $n, ".txt")).replace("\r\n", "\n"), $n)
            };
        }
        // 另一張（捲動後「↑ 10 more lines」）是真實畫面的節錄；不放進 term-screens 樣本資料夾，免得動到黃金檔
        let scrolled = "    command: [\"sh\", \"-c\", \"while true; do sleep\n$${LOAN_WATCH_INTERVAL:-600}; done\"]\n\ngrep -n \"once\" bot/__main__.py | head -3; docker compose config -q 2>&1 | head -5\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n│ Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal.\n│ Read the command, and don't go ahead if you can't tell what it does.\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n↑ 10 more lines\nEsc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents\n──────────────────────── 夥伴-1 ─\n".to_string();
        for (text, name) in [fx!("claude-permission-bash"), fx!("claude-permission-long-bash"), (scrolled, "捲動後的框（沒有縮排）")] {
            let e = excerpt_of(&text).unwrap_or_else(|| panic!("{name} 要判成確認框"));
            assert!(e.contains("Do you want to proceed?"), "{name}");
        }
    }

    #[test]
    fn _8005_沒有編號的權限框卡太久也會提醒_平常的對話不會() {
        let plain = include_str!("../../tests/fixtures/plain-permission/claude-2.1.358-auto-mode.txt").replace("\r\n", "\n");
        let e = excerpt_of(&plain).expect("要判成確認框");
        assert!(e.contains("Do you want to proceed?") && e.contains("touch /tmp/w/fkr/pp2"), "{e}");
        assert_eq!(excerpt_of(&plain.replace(" ❯ No", "   No")), None);
    }

    /// 寄過一次並存檔，回存檔路徑與寄出的時間
    fn sent_and_saved(dir: &std::path::Path) -> (std::path::PathBuf, u64) {
        let file = dir.join(STATE_FILE);
        let mut w = StuckWatch::load(&file, T);
        watch_once(&mut w, BOX, T);
        let at = T + STUCK_AFTER_MS;
        assert!(watch_once(&mut w, BOX, at).is_some());
        w.save_if_dirty().unwrap();
        (file, at)
    }

    #[test]
    fn 重啟後冷卻內同一段不重寄_只存雜湊與時間() {
        let d = tempfile::tempdir().unwrap();
        let (file, at) = sent_and_saved(d.path());
        let saved = std::fs::read_to_string(&file).unwrap();
        assert!(!saved.contains("Do you want") && !saved.contains("rm y"), "不存畫面文字：{saved}");
        // 重啟（新的 StuckWatch 從檔案讀）：10 分鐘後同一段又出現，滿五分鐘也不寄
        let t = at + 10 * 60_000;
        let mut w = StuckWatch::load(&file, t);
        watch_once(&mut w, BOX, t);
        assert_eq!(watch_once(&mut w, BOX, t + STUCK_AFTER_MS), None, "冷卻內（重啟前才寄過）");
        // 另一段畫面不受影響
        let other = BOX.replace("rm y", "rm z");
        watch_once(&mut w, &other, t);
        assert!(watch_once(&mut w, &other, t + STUCK_AFTER_MS).is_some());
    }

    #[test]
    fn 重啟時視窗名單還沒配對好_紀錄不被清掉() {
        let d = tempfile::tempdir().unwrap();
        let (file, at) = sent_and_saved(d.path());
        let mut w = StuckWatch::load(&file, at + 1000);
        w.retain_windows(&[]);
        watch_once(&mut w, BOX, at + 2000);
        assert_eq!(watch_once(&mut w, BOX, at + 2000 + STUCK_AFTER_MS), None);
    }

    #[test]
    fn 重啟後超過冷卻的舊紀錄丟掉_會再寄() {
        let d = tempfile::tempdir().unwrap();
        let (file, at) = sent_and_saved(d.path());
        let t = at + COOLDOWN_MS;
        let mut w = StuckWatch::load(&file, t);
        assert!(w.sent.is_empty(), "載入時就丟掉過期的");
        watch_once(&mut w, BOX, t);
        assert!(watch_once(&mut w, BOX, t + STUCK_AFTER_MS).is_some(), "冷卻過了");
    }

    #[test]
    fn 存檔壞了或不存在_當空_寫不進去只回錯誤不中斷() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(STATE_FILE);
        for bad in [None, Some(""), Some("{壞"), Some("[1,2]"), Some("{\"sent\":\"x\"}")] {
            if let Some(b) = bad {
                std::fs::write(&file, b).unwrap();
            }
            let mut w = StuckWatch::load(&file, T);
            watch_once(&mut w, BOX, T);
            assert!(watch_once(&mut w, BOX, T + STUCK_AFTER_MS).is_some(), "壞檔當空：{bad:?}");
        }
        // 寫失敗（路徑的上層是個檔案）：回錯誤、記憶體裡的冷卻照常
        let blocker = d.path().join("擋住");
        std::fs::write(&blocker, "x").unwrap();
        let mut w = StuckWatch::load(&blocker.join(STATE_FILE), T);
        watch_once(&mut w, BOX, T);
        assert!(watch_once(&mut w, BOX, T + STUCK_AFTER_MS).is_some());
        assert!(w.save_if_dirty().is_err());
        assert!(w.save_if_dirty().is_ok(), "同一筆只報一次");
    }

    const S1: &str = "sess-0001-aaaa";

    fn watch_sid(w: &mut StuckWatch, name: &str, sid: Option<&str>, now: u64) -> Option<StuckPrompt> {
        w.observe_session(&shown(name), Some(&crate::bridge::alert_key::test_partner(name)), sid, Some(BOX), now)
    }

    #[test]
    fn _2479_新格式讀寫_鍵是對話編號_帶版本_不存畫面文字() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(STATE_FILE);
        let mut w = StuckWatch::load(&file, T);
        watch_sid(&mut w, "甲", Some(S1), T);
        assert!(watch_sid(&mut w, "甲", Some(S1), T + STUCK_AFTER_MS).is_some());
        w.save_if_dirty().unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v["version"], serde_json::json!(2));
        assert_eq!(v["sent"][0]["key"], serde_json::json!(format!("s:{S1}")));
        assert_eq!(v["sent"][0]["window"], serde_json::json!("甲"), "名字只是附註");
        // 讀回後冷卻內同一段不重寄
        let t = T + STUCK_AFTER_MS + 60_000;
        let mut b = StuckWatch::load(&file, t);
        watch_sid(&mut b, "甲", Some(S1), t);
        assert_eq!(watch_sid(&mut b, "甲", Some(S1), t + STUCK_AFTER_MS), None);
    }

    #[test]
    fn _2479_以前用名字當鍵的紀錄讀進來就丟掉() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(STATE_FILE);
        std::fs::write(&file, serde_json::json!({ "version": 2, "sent": [{ "key": "n:甲", "window": "甲", "hash": "x", "at": T }, { "window": "乙", "hash": "y", "at": T }] }).to_string()).unwrap();
        assert!(StuckWatch::load(&file, T + 1).sent.is_empty());
    }

    #[test]
    fn _2479_改名後不重複通知_有沒有對話編號都一樣() {
        let who = crate::bridge::alert_key::test_partner("舊名");
        for sid in [Some(S1), None] {
            let mut w = StuckWatch::default();
            let seen = |w: &mut StuckWatch, label: &str, screen: &str, now: u64| w.observe_session(&shown(label), Some(&who), sid, Some(screen), now);
            seen(&mut w, "舊名", BOX, T);
            assert!(seen(&mut w, "舊名", BOX, T + STUCK_AFTER_MS).is_some());
            // 框消失、改名、冷卻內同一段又出現：不重寄
            seen(&mut w, "舊名", "一般畫面", T + STUCK_AFTER_MS + 1000);
            let t = T + STUCK_AFTER_MS + 60_000;
            seen(&mut w, "新名", BOX, t);
            assert_eq!(seen(&mut w, "新名", BOX, t + STUCK_AFTER_MS), None, "改名不影響已通知紀錄：{sid:?}");
        }
    }

    #[test]
    fn 佇列放進去取走一次() {
        let _g = QUEUE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = take_pending();
        push_pending(StuckPrompt { name: "甲".into(), excerpt: "x".into(), partner: None, switch_model: false, screen_code: None });
        assert_eq!(take_pending().len(), 1);
        assert!(take_pending().is_empty());
    }

    // #2479：認不出鍵的視窗只記一行（測試放在 launch/stuck_prompt_unkeyed_tests.rs，共用上面的 T／BOX）
    include!("stuck_prompt_unkeyed_tests.rs");
}
