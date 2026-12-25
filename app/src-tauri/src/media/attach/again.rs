use serde_json::Value;
use std::sync::Mutex;

pub const KEEP: usize = 20;
pub static UPLOADED: Uploaded = Uploaded::new();

pub struct Uploaded(Mutex<Vec<(String, String)>>);

impl Uploaded {
    pub const fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    fn list(&self) -> std::sync::MutexGuard<'_, Vec<(String, String)>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn of(&self, key: &str) -> Option<String> {
        self.list().iter().find(|(k, _)| k == key).map(|(_, id)| id.clone())
    }

    pub fn keep(&self, key: &str, id: &str) {
        let mut l = self.list();
        l.retain(|(k, _)| k != key);
        l.push((key.to_string(), id.to_string()));
        let extra = l.len().saturating_sub(KEEP);
        l.drain(..extra);
    }

    pub fn settle(&self, key: Option<&str>, sent: Result<Value, String>) -> Result<Value, String> {
        if !matches!(&sent, Err(e) if crate::relay::is_transient_api_err(e)) {
            self.list().retain(|(k, _)| Some(k.as_str()) != key);
        }
        sent
    }
}
