//! 各家回應的解析：窗名與時間格式、Grok、MiniMax、agy 狀態列。
use super::*;

// ---------- 解析：全部是純函式，缺值一律不產生窗 ----------
pub(crate) fn window(name: &str, left: f64, resets_at: Option<String>, now_ms: i64) -> Option<Value> {
    if !left.is_finite() || !(0.0..=100.0).contains(&left) {
        return None;
    }
    Some(json!({ "name": name, "left_pct": left.round() as u8, "resets_at": resets_at, "read_at": iso_secs(now_ms) }))
}

pub(crate) fn iso_or_none(s: Option<&str>) -> Option<String> {
    s.and_then(parse_iso_flex).map(iso_secs)
}

/// 通用的 ISO 8601 時間（#1195）→ UTC 毫秒（小數秒捨去）。
/// 接受：日期與時間之間用 `T` 或空白；秒可省略；小數秒任意位數；結尾 `Z`、`±HH:MM`、`±HHMM` 或 `±HH`。
/// 沒有時區的不採用（不知道是哪一區，寧可沒有重置時間也不猜）。
pub(crate) fn parse_iso_flex(s: &str) -> Option<i64> {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() < 16 || !matches!(b[10], b'T' | b't' | b' ') {
        return None;
    }
    let (date, rest) = (s.get(0..10)?, s.get(11..)?);
    // 時區：結尾 Z，或最後一個 + / -（時間部分本身沒有負號）
    let (clock, off_min) = if let Some(c) = rest.strip_suffix('Z').or_else(|| rest.strip_suffix('z')) {
        (c, 0i64)
    } else {
        let i = rest.rfind(['+', '-'])?;
        let (c, tz) = rest.split_at(i);
        let sign = if tz.starts_with('-') { -1 } else { 1 };
        let digits: String = tz[1..].chars().filter(|c| *c != ':').collect();
        if !digits.bytes().all(|c| c.is_ascii_digit()) || !matches!(digits.len(), 2 | 4) || (tz[1..].contains(':') && tz.len() != 6) {
            return None;
        }
        let hh: i64 = digits.get(0..2)?.parse().ok()?;
        let mm: i64 = if digits.len() == 4 { digits.get(2..4)?.parse().ok()? } else { 0 };
        if hh > 23 || mm > 59 {
            return None;
        }
        (c, sign * (hh * 60 + mm))
    };
    // 時間：HH:MM、HH:MM:SS、HH:MM:SS.小數
    let (hms, frac) = match clock.split_once('.') {
        Some((h, f)) => (h, Some(f)),
        None => (clock, None),
    };
    if frac.is_some_and(|f| f.is_empty() || !f.bytes().all(|c| c.is_ascii_digit())) {
        return None;
    }
    let hms = match hms.len() {
        5 if frac.is_none() => format!("{hms}:00"),
        8 => hms.to_string(),
        _ => return None,
    };
    let utc = crate::quota_core::parse_iso_secs(&format!("{date}T{hms}Z"))?;
    Some(utc - off_min * 60_000)
}

/// 認不得的時間字串的「形狀」（給 log 用，不記原值）：數字→d、字母→a（T、Z 保留），標點與空白照留，其他→x；最多 40 字
pub(crate) fn iso_shape(s: &str) -> String {
    s.chars()
        .take(40)
        .map(|c| match c {
            '0'..='9' => 'd',
            'T' | 'Z' => c,
            c if c.is_ascii_alphabetic() => 'a',
            c if c.is_ascii_punctuation() || c == ' ' => c,
            _ => 'x',
        })
        .collect()
}

/// Grok 回應裡的重置時間有值、但格式認不得時，回它的形狀（給 log；#1195）
pub(crate) fn grok_reset_shape(v: &Value) -> Option<String> {
    let end = v["config"]["currentPeriod"]["end"].as_str()?;
    parse_iso_flex(end).is_none().then(|| iso_shape(end))
}

/// auth.json → (email, key)。有好幾筆取 create_time 最新的；欄位不齊回 None。回傳值不得寫進 log。
pub fn grok_login(bytes: &[u8]) -> Option<(String, String)> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let email = crate::grok_accounts::email_of_auth(bytes)?;
    let key = v.as_object()?.values().find(|e| e.get("email").and_then(Value::as_str).and_then(normalize_email).as_deref() == Some(email.as_str()))?.get("key")?.as_str()?;
    (!key.is_empty()).then(|| (email, key.to_string()))
}

/// Grok 用量回應 → 每週窗。用量是已用 %，這裡轉成剩餘；欄位是 null 就沒有窗。
pub fn parse_grok(v: &Value, now_ms: i64) -> Vec<Value> {
    let cfg = &v["config"];
    let Some(used) = cfg["creditUsagePercent"].as_f64() else { return vec![] };
    let reset = iso_or_none(cfg["currentPeriod"]["end"].as_str());
    window("weekly", 100.0 - used, reset, now_ms).into_iter().collect()
}

/// MiniMax 用量回應 → 窗。`base_resp.status_code` 不是 0 回 Err（HTTP 永遠 200）；週額度只採用 status 1、2。
pub fn parse_minimax(v: &Value, now_ms: i64) -> Result<Vec<Value>, Failure> {
    if v["base_resp"]["status_code"].as_i64() != Some(0) {
        return Err(Failure::Other("回傳失敗狀態".into()));
    }
    let list = v["model_remains"].as_array().ok_or(Failure::Other("缺少額度欄位".into()))?;
    let row = list.iter().find(|m| m["model_name"] == "general").ok_or(Failure::Other("缺少額度欄位".into()))?;
    let ms_iso = |k: &str| row[k].as_i64().filter(|ms| *ms > 0).map(iso_secs);
    let mut out = vec![];
    if let Some(left) = row["current_interval_remaining_percent"].as_f64() {
        out.extend(window("five_hour", left, ms_iso("end_time"), now_ms));
    }
    if matches!(row["current_weekly_status"].as_i64(), Some(1 | 2)) {
        if let Some(left) = row["current_weekly_remaining_percent"].as_f64() {
            out.extend(window("weekly", left, ms_iso("weekly_end_time"), now_ms));
        }
    }
    Ok(out)
}

/// `agy -p /quota --output-format json` 的輸出 → 狀態列格式，交給 gemini_quota 同一套解析與新舊判斷。
/// 不是內建指令的回應（`/quota` 被當成提示詞）回 None。
pub fn agy_statusline(stdout: &str, email: &str) -> Option<String> {
    let v: Value = serde_json::from_str(stdout.trim_start_matches('\u{feff}').trim()).ok()?;
    if v["status"] != "SUCCESS" {
        return None;
    }
    let data = v.get("command")?.get("data")?;
    let group = data["groups"].as_array()?.iter().find(|g| g["name"] == AGY_GROUP)?;
    let mut quota = serde_json::Map::new();
    for b in group["buckets"].as_array()? {
        let key = match b["window"].as_str() {
            Some("5h") => "gemini-5h",
            Some("weekly") => "gemini-weekly",
            _ => continue,
        };
        quota.insert(key.into(), b.clone());
    }
    Some(json!({ "email": email, "quota": quota }).to_string())
}

/// agy 的 `/quota` 輪詢要查哪個帳號：**一律不查**（#1266）。
/// `/quota` 的回應不帶帳號，也找不到可信的帳號來源——原本用的「ASN 開的 agy 視窗最近記下的帳號」切過帳號後會對錯；
/// `~/.gemini/google_accounts.json` 的 `active` 實測是空的、檔案從 7 月就沒再寫過，agy 不會寫這個檔。
/// 照「帳號不可信就不收」處理：Gemini 的額度只靠 agy 視窗狀態列帶的 email 那條路徑更新（gemini_quota.rs）。
/// 輪詢的程式（`read_agy`、`agy_statusline`）與設定、開關都保留，之後 agy 開始回帳號時，只要讓這個函式回那個帳號就能接回去。
pub(super) fn agy_poll_account(_home: &Path) -> Option<String> {
    None
}
