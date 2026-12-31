use super::{token_count, Arc, DriverArgs, Ordering, Shared, Value};
use crate::usage::FileTokens;

fn tokens_of_step(s: &Value) -> Result<Option<FileTokens>, ()> {
    if s.get("state").and_then(Value::as_str) != Some("DONE") {
        return Ok(None);
    }
    let Some(usage) = s.get("usage").filter(|u| !u.is_null()) else { return Ok(None) };
    let field = |key: &str| if usage.get(key).is_some() { token_count(usage, key).ok_or(()) } else { Ok(0) };
    let t = FileTokens { input: field("input_tokens")?, output: field("output_tokens")?, cache_creation: 0, cache_read: field("cache_read_tokens")? };
    Ok((t != FileTokens::default()).then_some(t))
}

pub(super) fn count_step(sh: &Arc<Shared>, a: &DriverArgs, s: &Value) {
    let t = match tokens_of_step(s) {
        Ok(Some(t)) => t,
        Ok(None) => return,
        Err(()) => {
            if !sh.usage_told.swap(true, Ordering::SeqCst) {
                (a.log)(crate::i18n::text("zh-Hant", "err.agy_step_usage", &[]));
            }
            return;
        }
    };
    let sid = sh.sid.lock().unwrap().clone();
    let conv = s.get("conversation_id").and_then(Value::as_str).filter(|c| !c.is_empty()).unwrap_or(&sid).to_string();
    let step = s.get("step_index").map(|v| v.to_string()).unwrap_or_default();
    let is_sub = conv != sid;
    if sid.is_empty() || !sh.cur.lock().unwrap().as_mut().is_some_and(|c| c.counted.insert(format!("{conv} {step}"))) {
        return;
    }
    crate::bridge::usage_totals::agy::add(&sid, t, is_sub);
}
