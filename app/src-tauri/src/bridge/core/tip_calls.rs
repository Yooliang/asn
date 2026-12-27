use super::*;

impl Core {
    pub(super) async fn api_with_tips(&mut self, action: &str) -> Result<Value, String> {
        let asked = format!("{action}&tips=1");
        let res = self.relay.api(&asked, None).await?;
        let want = self.tip_texts.missing(&res, self.now);
        if want.is_empty() {
            return Ok(res);
        }
        let list = want.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
        let got = match self.relay.api(&format!("{asked}&tip_texts={list}"), None).await {
            Ok(got) => got,
            Err(e) => {
                self.log.line(&format!("tip texts {list} not fetched: {e}"));
                return Ok(res);
            }
        };
        for why in self.tip_texts.keep(&got) {
            self.log.line(&format!("tip texts: {why}"));
        }
        if got.get("tip_texts").is_none() {
            self.log.line(&format!("tip texts {list} not given; mails with them go without tips"));
        }
        Ok(res)
    }

    pub(super) async fn renew_held_tips(&mut self, ids: &[String]) {
        let old = |it: &HeldItem| it.mail.tips.as_ref().is_some_and(|t| mail::tips::grown_old(t, self.now));
        if !ids.iter().any(|id| self.held_items.get(id.as_str()).is_some_and(old)) {
            return;
        }
        let res = match self.api_with_tips("inbox").await {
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
