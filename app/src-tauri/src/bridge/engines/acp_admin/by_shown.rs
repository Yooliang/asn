use super::{AcpAdmin, WorkerKey};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
pub struct ByShown(pub Arc<dyn AcpAdmin>);

impl ByShown {
    fn key(&self, shown: &str) -> WorkerKey {
        self.0.key_of(shown).unwrap_or_else(|| WorkerKey::new("test-no-such-worker").unwrap())
    }
    pub fn has_worker(&self, shown: &str) -> bool {
        self.0.has_worker(&self.key(shown))
    }
    pub fn info(&self, shown: &str) -> Option<Value> {
        self.0.info(&self.key(shown))
    }
    pub fn restart(&self, shown: &str) -> Result<Value, String> {
        self.0.restart(&self.key(shown))
    }
    pub fn stop(&self, shown: &str) -> Result<Value, String> {
        self.0.stop(&self.key(shown))
    }
    pub fn halt_turn(&self, shown: &str) -> Result<Value, String> {
        self.0.halt_turn(&self.key(shown))
    }
    pub fn set_model(&self, shown: &str, model: &str) -> Result<Value, String> {
        self.0.set_model(&self.key(shown), model)
    }
    pub fn set_effort(&self, shown: &str, level: &str) -> Result<Value, String> {
        self.0.set_effort(&self.key(shown), level)
    }
    pub fn remove(&self, shown: &str) -> Result<Value, String> {
        self.0.remove(&self.key(shown))
    }
    pub fn rename(&self, shown: &str, to: &str) -> Result<Value, String> {
        self.0.rename(&self.key(shown), to)
    }
    pub fn new_chat(&self, shown: &str, note: &str) -> Result<Value, String> {
        self.0.new_chat(&self.key(shown), note)
    }
    pub fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
        self.0.adopt(session_id, cwd)
    }
}
