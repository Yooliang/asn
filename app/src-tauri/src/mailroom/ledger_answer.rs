use serde_json::{json, Value};
use std::io::ErrorKind;

pub(crate) type Answer<T> = Result<T, Value>;

pub(crate) fn refuse(code: &str) -> Value {
    json!({"error": code})
}

pub(crate) fn failed(what: &str, e: std::io::Error) -> Value {
    elog!("[ledger] {what}: {e}");
    refuse("io")
}

pub(crate) fn lock_failed(what: &str, e: std::io::Error) -> Value {
    elog!("[ledger] cannot lock {what}: {e}");
    refuse(if e.kind() == ErrorKind::Unsupported { "lock_unsupported" } else { "io" })
}

pub(crate) fn flat(answer: Answer<Value>) -> Value {
    answer.unwrap_or_else(|e| e)
}

#[cfg(test)]
pub(crate) fn passed(answer: Value) -> Answer<Value> {
    if answer["error"].is_null() { Ok(answer) } else { Err(answer) }
}
