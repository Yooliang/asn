use super::super::acp_effort::{switch, Effort, ModelLevels, Thinking};
use super::super::acp_worker::Driver;
use super::super::BoxFut;
use super::AcpDriver;

impl Thinking for AcpDriver {
    fn effort(&self) -> Option<Effort> {
        let sid = self.session_id();
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).and_then(|c| c.effort(&sid))
    }
    fn model_efforts(&self) -> Vec<ModelLevels> {
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).map(|c| c.model_efforts()).unwrap_or_default()
    }
    fn set_effort(&self, level: String) -> BoxFut<'_, Result<(), String>> {
        Box::pin(async move {
            let client = self.sh.client.lock().unwrap().clone().filter(|c| c.alive()).ok_or_else(|| crate::i18n::text("zh-Hant", "acp.effort_not_running", &[]))?;
            switch(&client, &self.session_id(), &level, &self.a.log).await
        })
    }
}
