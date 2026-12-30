use super::{read_mod_status, valid_sid, MOD_ENDED_DETAIL, MOD_FAILED_DETAIL, MOD_STATUS_MAX_BYTES};
use serde_json::Value;
use std::path::Path;

const SCREEN_OPEN_DETAIL: &str = "開著一個畫面，關掉才會處理來信";

pub(super) fn merge_state(seen: Option<String>, state: String, detail: Option<String>) -> (Option<String>, Option<String>) {
    if state == "idle" && seen.as_deref() == Some("waiting") {
        return (seen, Some(SCREEN_OPEN_DETAIL.into()));
    }
    (Some(state), detail)
}

pub const SUBMIT_MOD_MIN: [u64; 3] = [0, 3, 26];

pub fn mod_takes_submit(dir: &Path, sid: &str, now_ms: u64) -> bool {
    mod_takes_mail_at(dir, sid, now_ms, &SUBMIT_MOD_MIN)
}

fn mod_takes_mail_at(dir: &Path, sid: &str, now_ms: u64, min: &[u64; 3]) -> bool {
    if !valid_sid(sid) {
        return false;
    }
    let path = dir.join(format!("{sid}.json"));
    if read_mod_status(&path, sid, now_ms).is_none() {
        return false;
    }
    let Some(v) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return false };
    if v.get("state").and_then(Value::as_str) == Some("waiting_user") || v.get("waitingTool").is_some() {
        return false;
    }
    v.get("plugin")
        .and_then(Value::as_str)
        .and_then(|p| p.strip_prefix("asn@"))
        .and_then(|p| p.split('.').map(|n| n.parse::<u64>().ok()).collect::<Option<Vec<u64>>>())
        .is_some_and(|v| v.as_slice() >= min.as_slice())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitBlock {
    NoStatusFile,
    Stale,
    Waiting,
    PluginTooOld(String),
    NoChannel,
}

impl SubmitBlock {
    pub fn log_text(&self) -> String {
        match self {
            SubmitBlock::NoStatusFile => "外掛狀態檔不存在，這個視窗沒有載入 ASN 外掛".into(),
            SubmitBlock::Stale => "外掛狀態檔過期、已結束或讀不了".into(),
            SubmitBlock::Waiting => "視窗在等本人回應".into(),
            SubmitBlock::PluginTooOld(v) => format!("外掛版本 {v} 低於 {}", SUBMIT_MOD_MIN.map(|n| n.to_string()).join(".")),
            SubmitBlock::NoChannel => "橋沒有直送外掛的通道".into(),
        }
    }
}

pub fn mod_submit_block(dir: &Path, sid: &str, now_ms: u64) -> SubmitBlock {
    mod_submit_read(dir, sid, now_ms).0
}

pub fn mod_submit_reason(dir: &Path, sid: &str, now_ms: u64) -> String {
    let (block, v) = mod_submit_read(dir, sid, now_ms);
    let pick = |key: &str, strip: &str| -> String {
        let raw = v.as_ref().and_then(|v| v.get(key)).and_then(Value::as_str).unwrap_or("");
        let shown: String = raw.strip_prefix(strip).unwrap_or(raw).chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')).take(24).collect();
        if shown.is_empty() { "無".into() } else { shown }
    };
    format!("{}（狀態 {}、外掛版本 {}）", block.log_text(), pick("state", ""), pick("plugin", "asn@"))
}

fn mod_submit_read(dir: &Path, sid: &str, now_ms: u64) -> (SubmitBlock, Option<Value>) {
    let path = dir.join(format!("{sid}.json"));
    if !valid_sid(sid) || !path.exists() {
        return (SubmitBlock::NoStatusFile, None);
    }
    let small = std::fs::metadata(&path).is_ok_and(|m| m.len() <= MOD_STATUS_MAX_BYTES);
    let v = small.then(|| std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())).flatten();
    if read_mod_status(&path, sid, now_ms).is_none() {
        return (SubmitBlock::Stale, v);
    }
    let Some(doc) = v.as_ref() else { return (SubmitBlock::Stale, None) };
    if doc.get("state").and_then(Value::as_str) == Some("waiting_user") || doc.get("waitingTool").is_some() {
        return (SubmitBlock::Waiting, v);
    }
    let plugin = doc.get("plugin").and_then(Value::as_str).unwrap_or("");
    if mod_takes_mail_at(dir, sid, now_ms, &SUBMIT_MOD_MIN) {
        return (SubmitBlock::NoChannel, v);
    }
    let shown: String = plugin.strip_prefix("asn@").unwrap_or("").chars().filter(|c| c.is_ascii_digit() || *c == '.').take(24).collect();
    (SubmitBlock::PluginTooOld(if shown.is_empty() { "不明".into() } else { shown }), v)
}

pub fn mod_reads_frame(dir: &Path, sid: &str) -> bool {
    if !valid_sid(sid) || !dir.join(format!("{sid}.json")).exists() {
        return true;
    }
    status_doc(dir, sid).ok().flatten().is_some_and(|v| v["mailFormat"] == 2)
}

pub fn mod_status_loaded(dir: &Path, sid: &str, now_ms: u64) -> bool {
    valid_sid(sid) && read_mod_status(&dir.join(format!("{sid}.json")), sid, now_ms).is_some()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FlightView {
    Answered(bool, String),
    Waiting(String),
    Torn,
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Torn;

fn status_doc(dir: &Path, sid: &str) -> Result<Option<Value>, Torn> {
    if !valid_sid(sid) {
        return Ok(None);
    }
    let path = dir.join(format!("{sid}.json"));
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(_) => return if path.exists() { Err(Torn) } else { Ok(None) },
    };
    if text.len() as u64 > MOD_STATUS_MAX_BYTES {
        return Ok(None);
    }
    let v = serde_json::from_str::<Value>(&text).map_err(|_| Torn)?;
    Ok(Some(v).filter(|v| v.get("sessionId").and_then(Value::as_str) == Some(sid)))
}

fn has_ended(v: &Value) -> bool {
    v.get("detail").and_then(Value::as_str).map(str::trim) == Some(MOD_ENDED_DETAIL)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModTurn {
    pub state: String,
    pub turn: String,
    pub at: u64,
    pub ended: bool,
    pub failed: bool,
}

pub fn mod_turn(dir: &Path, sid: &str) -> Result<Option<ModTurn>, Torn> {
    let own = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    Ok(status_doc(dir, sid)?.map(|v| ModTurn { state: own(&v, "state"), turn: own(&v, "turnId"), at: v.get("at").and_then(Value::as_u64).unwrap_or(0), ended: has_ended(&v), failed: own(&v, "detail").trim() == MOD_FAILED_DETAIL }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LetterStep {
    In,
    Over,
    Fail(u64),
    Lost,
}

pub fn mod_letter(dir: &Path, sid: &str, id: &str) -> Result<Option<LetterStep>, Torn> {
    let Some(doc) = status_doc(dir, sid)? else { return Ok(None) };
    let mark = doc.get("letters").and_then(Value::as_array).and_then(|l| l.iter().rev().find(|m| m.get("id").and_then(Value::as_str) == Some(id)).cloned());
    Ok(mark.and_then(|m| match m.get("step").and_then(Value::as_str) {
        Some("in") => Some(LetterStep::In),
        Some("over") => Some(LetterStep::Over),
        Some("fail") => Some(LetterStep::Fail(m.get("at").and_then(Value::as_u64).unwrap_or(0))),
        Some("lost") => Some(LetterStep::Lost),
        _ => None,
    }))
}

pub fn mod_flight_view(dir: &Path, sid: &str, id: &str) -> FlightView {
    let v = match status_doc(dir, sid) {
        Err(Torn) => return FlightView::Torn,
        Ok(Some(v)) => v,
        Ok(None) => return FlightView::Gone,
    };
    match v.get("control").filter(|c| c.get("id").and_then(Value::as_str) == Some(id)) {
        Some(c) => FlightView::Answered(c.get("ok").and_then(Value::as_bool).unwrap_or(false), c.get("detail").and_then(Value::as_str).unwrap_or("").to_string()),
        None if has_ended(&v) => FlightView::Gone,
        None => FlightView::Waiting(v.get("state").and_then(Value::as_str).unwrap_or("").to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 這一輪是哪一輪_讀不到與讀到一半分開講_別的視窗的檔不算() {
        let dir = tempfile::tempdir().unwrap();
        let put = |sid: &str, text: String| std::fs::write(dir.path().join(format!("{sid}.json")), text).unwrap();
        put("s1", json!({ "sessionId": "s1", "state": "idle", "turnId": "t2", "at": 9, "detail": "" }).to_string());
        put("s2", json!({ "sessionId": "s2", "state": "idle", "at": 9, "detail": MOD_ENDED_DETAIL }).to_string());
        put("s3", json!({ "sessionId": "s1", "state": "idle", "turnId": "t2", "at": 9 }).to_string());
        put("s4", "{\"sessionId\":\"s4\",".into());
        let of = |sid: &str| mod_turn(dir.path(), sid);
        assert_eq!(of("s1"), Ok(Some(ModTurn { state: "idle".into(), turn: "t2".into(), at: 9, ended: false, failed: false })));
        assert_eq!(of("s2"), Ok(Some(ModTurn { state: "idle".into(), turn: String::new(), at: 9, ended: true, failed: false })));
        assert_eq!(of("s3"), Ok(None));
        assert!(of("s4").is_err());
        assert_eq!((of("s5"), of("../s1")), (Ok(None), Ok(None)));
        for (word, failed) in [("出錯", true), ("中斷", false), ("背景工作 1 件", false)] {
            put("s6", json!({ "sessionId": "s6", "state": "idle", "turnId": "t2", "at": 9, "detail": word }).to_string());
            assert_eq!(of("s6").unwrap().map(|t| t.failed), Some(failed), "{word}");
        }
        let hook = include_str!("../../../../../plugins/claude-mod/hooks/status.ts");
        assert!(hook.contains(&format!("reason === 'error') return {{ state: 'idle', detail: '{MOD_FAILED_DETAIL}' }}")), "外掛寫的字和這裡認的是同一個");
    }

    #[test]
    fn _5162_外掛逐封說的那幾種_和外掛寫的是同一份樣本_讀到一半分開講() {
        let vector: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/letter-report.json")).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (sid, id) = (vector["claude"]["sid"].as_str().unwrap(), vector["pi"]["id"].as_str().unwrap());
        let put = |text: String| std::fs::write(dir.path().join(format!("{sid}.json")), text).unwrap();
        for case in vector["claude"]["marks"].as_array().unwrap() {
            let mut doc = json!({ "sessionId": sid, "state": "busy", "at": 9 });
            if case["letters"].is_array() {
                doc["letters"] = case["letters"].clone();
            }
            put(doc.to_string());
            let want = match case["reads"].as_str() {
                Some("in") => Some(LetterStep::In),
                Some("over") => Some(LetterStep::Over),
                Some("fail") => Some(LetterStep::Fail(case["letters"][0]["at"].as_u64().unwrap())),
                Some("lost") => Some(LetterStep::Lost),
                _ => None,
            };
            assert_eq!(mod_letter(dir.path(), sid, id), Ok(want), "{}", case["name"]);
        }
        put("{\"sessionId\":".into());
        assert_eq!(mod_letter(dir.path(), sid, id), Err(Torn));
        assert_eq!(mod_letter(dir.path(), "no-such", id), Ok(None));
    }
}
