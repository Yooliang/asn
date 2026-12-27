//! 額度讀取器的設定：讀寫 quota-readers.json、各來源開關、MiniMax 金鑰清單、給畫面看的檢視。
use super::*;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    pub grok_usage: bool,
    pub agy_usage: bool,
    pub minimax: Vec<String>,
    pub extra_claude_usage: bool,
    /// 額外帳號快到期時自動換新（要先開上面那個；同一個帳號只能有一支程式在換）
    pub extra_claude_refresh: bool,
}

impl Default for Settings {
    fn default() -> Self {
        from_doc(QuotaReadersDoc::default())
    }
}

#[cfg(test)]
pub fn settings_path(home: &Path) -> PathBuf {
    home.join(".asn").join(FILE)
}

/// `~/.asn`（放 quota-readers.json 的資料夾）
pub(super) fn dir_of(home: &Path) -> PathBuf {
    home.join(".asn")
}

pub(super) fn from_doc(d: QuotaReadersDoc) -> Settings {
    Settings { grok_usage: d.grok_usage, agy_usage: d.agy_usage, minimax: d.minimax, extra_claude_usage: d.extra_claude_usage, extra_claude_refresh: d.extra_claude_refresh }
}

/// email 正規化與上限、「換新要先開讀取」在 `QuotaReadersDoc::normalize`
pub fn load_settings(home: &Path) -> Settings {
    from_doc(crate::settings::load_in::<QuotaReadersDoc>(&dir_of(home)).value)
}

/// 持鎖「讀、改、寫」（原子寫入、保留不認得的欄位）。寫不進去回錯誤字串（原本只有「無法寫入設定」一句，
/// 現在多了「檔案暫時讀不到、備份存不下來」的白話說明）。
///
/// 已知限制：只有行程內的鎖。asn-cli 與 Node 橋都不寫這個檔（已查），所以目前沒有跨行程的寫入者；
/// 將來若有，同時寫只能後寫的贏。
pub(super) fn update_settings(home: &Path, f: impl FnOnce(&mut Settings)) -> Result<(), String> {
    crate::settings::update_in::<QuotaReadersDoc, _>(&dir_of(home), |d| {
        let mut s = from_doc(d.clone());
        f(&mut s);
        d.grok_usage = s.grok_usage;
        d.agy_usage = s.agy_usage;
        d.minimax = s.minimax;
        d.extra_claude_usage = s.extra_claude_usage;
        d.extra_claude_refresh = s.extra_claude_refresh;
    })
    .map_err(|e| e.to_string())
}

/// 設定變了就加一：背景迴圈看到會把退避狀態清掉，換了 key 或重新打開不用等
pub(super) static CHANGES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(super) fn changed() {
    CHANGES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

pub fn set_source(home: &Path, source: &str, on: bool) -> Result<(), String> {
    let apply: Box<dyn FnOnce(&mut Settings)> = match source {
        "grok" => Box::new(move |s| s.grok_usage = on),
        "agy" => Box::new(move |s| s.agy_usage = on),
        "extra_claude" => Box::new(move |s| {
            s.extra_claude_usage = on;
            s.extra_claude_refresh = s.extra_claude_refresh && on;
        }),
        "extra_claude_refresh" => {
            if on && !load_settings(home).extra_claude_usage {
                return Err("要先打開讀取".into());
            }
            // 使用者自己重新打開：之前換新失敗的記號清掉，下一輪才會再試
            crate::claude_extra::clear_stops(home);
            Box::new(move |s| s.extra_claude_refresh = on)
        }
        _ => return Err("不認得的來源".into()),
    };
    update_settings(home, apply)?;
    changed();
    Ok(())
}

pub(super) fn clean_key(key: &str) -> Option<&str> {
    let k = key.trim();
    (!k.is_empty() && k.len() <= 512 && !k.chars().any(char::is_control)).then_some(k)
}

pub fn add_minimax(home: &Path, email: &str, key: &str) -> Result<(), String> {
    let email = normalize_email(email).ok_or("email 格式不對")?;
    let key = clean_key(key).ok_or("key 格式不對")?;
    let s = load_settings(home);
    if !s.minimax.contains(&email) && s.minimax.len() >= MAX_MINIMAX {
        return Err("帳號已滿".into());
    }
    store_minimax_key(home, &email, key)?;
    update_settings(home, |s| {
        if !s.minimax.contains(&email) {
            s.minimax.push(email.clone());
        }
    })?;
    set_failure(&format!("minimax:{email}"), None);
    changed();
    Ok(())
}

pub fn remove_minimax(home: &Path, email: &str) -> Result<(), String> {
    let email = normalize_email(email).ok_or("email 格式不對")?;
    delete_minimax_key(home, &email)?;
    update_settings(home, |s| s.minimax.retain(|e| *e != email))?;
    set_failure(&format!("minimax:{email}"), None);
    changed();
    Ok(())
}

pub fn view(home: &Path) -> Value {
    let mut v = view_with(home, minimax_supported(home), |e| has_minimax_key(home, e));
    v["grok_installed"] = json!(crate::agent_tools::resolve_binary("grok").is_some());
    v
}

pub(super) fn view_with(home: &Path, supported: bool, has_key: impl Fn(&str) -> bool) -> Value {
    let s = load_settings(home);
    let failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let minimax: Vec<Value> = s.minimax.iter().map(|e| json!({ "email": e, "has_key": has_key(e) })).collect();
    let extra: Vec<Value> = crate::claude_extra::dirs(home).into_iter().map(|(name, _)| json!({ "name": name, "status": failures.get(&format!("claude:{name}")) })).collect();
    json!({
        "grok": s.grok_usage, "agy": s.agy_usage, "minimax": minimax, "minimax_supported": supported,
        "extra_claude": s.extra_claude_usage, "extra_claude_refresh": s.extra_claude_refresh, "extra_claude_dirs": extra,
        "status": {
            "grok": failures.get("grok"), "agy": failures.get("agy"),
            "minimax": s.minimax.iter().filter_map(|e| failures.get(&format!("minimax:{e}")).map(|f| (e.clone(), json!(f)))).collect::<serde_json::Map<_, _>>(),
        },
    })
}
