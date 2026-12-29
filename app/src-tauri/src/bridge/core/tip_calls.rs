use super::*;

impl Core {
    pub(super) async fn api_with_tips(&mut self, action: &str) -> Result<Value, String> {
        self.ask_with_tips(action, None).await
    }

    pub(super) async fn post_with_tips(&mut self, action: &str, body: Value) -> Result<Value, String> {
        self.ask_with_tips(action, Some(body)).await
    }

    async fn ask_with_tips(&mut self, action: &str, body: Option<Value>) -> Result<Value, String> {
        let mut said = vec![];
        let res = self.tip_texts.fetch(&*self.relay, action, body, self.now, &mut |l: &str| said.push(l.to_string())).await;
        said.iter().for_each(|l| self.log.line(l));
        res
    }

    pub(super) async fn renew_held_tips(&mut self, ids: &[String]) {
        let old = |it: &HeldItem| it.mail.tips.as_ref().is_some_and(|t| mail::tips::grown_old(t, self.now));
        if !ids.iter().any(|id| self.held_items.get(id.as_str()).is_some_and(old)) {
            return;
        }
        let res = match self.api_with_tips(&crate::relay::inbox_action(&self.relay.active_names())).await {
            Ok(res) => res,
            Err(e) => {
                self.log.line(&format!("held mails keep their first tips: {e}"));
                return;
            }
        };
        for m in res.get("messages").and_then(Value::as_array).into_iter().flatten() {
            let (Some(id), Some(tips)) = (m["id"].as_str(), m.get("tips").filter(|t| t.is_object())) else { continue };
            if let Some(it) = ids.iter().any(|x| x == id).then(|| self.held_items.get_mut(id)).flatten() {
                it.mail.tips = Some(tips.clone());
                if let Some(raw) = it.raw.as_mut() {
                    raw["tips"] = tips.clone();
                }
            }
        }
    }

    pub(super) fn tips_section(&mut self, tips: Option<&Value>, engine_id: &str, plugin: bool) -> Option<String> {
        self.tip_texts.section(tips?, mail::tips::vendor_for(engine_id, plugin))
    }
}
