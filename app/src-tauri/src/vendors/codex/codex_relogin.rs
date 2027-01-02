use super::{login_required, Inner};
use serde_json::{json, Value};
use std::path::Path;
use std::time::SystemTime;

pub(super) fn login_written(home: &Path) -> Option<SystemTime> {
    std::fs::metadata(home.join("auth.json")).and_then(|m| m.modified()).ok()
}

impl Inner {
    pub(super) async fn account(&self, for_mail: bool) -> Result<Value, String> {
        let ask = || self.request("account/read", json!({ "refreshToken": false }));
        let said = ask().await?;
        if login_required(&said) && self.drop_reader(for_mail).await {
            return ask().await;
        }
        Ok(said)
    }

    async fn drop_reader(&self, even_if_unchanged: bool) -> bool {
        let mut reader = self.reader.lock().await;
        let same = *self.reader_login.lock().unwrap() == login_written(&self.home);
        if same && !even_if_unchanged {
            return false;
        }
        if let Some(r) = reader.take() {
            r.stop();
        }
        true
    }
}
