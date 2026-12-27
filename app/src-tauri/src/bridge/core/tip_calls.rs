use super::*;

impl Core {
    pub(super) async fn api_with_tips(&mut self, action: &str) -> Result<Value, String> {
        let asked = format!("{action}&tips=1");
        let res = self.relay.api(&asked, None).await?;
        let want = self.tip_texts.missing(&res);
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
        Ok(res)
    }

    pub(super) fn tips_section(&mut self, tips: Option<&Value>, engine_id: &str, plugin: bool) -> Option<String> {
        self.tip_texts.section(tips?, mail::tips::vendor_for(engine_id, plugin))
    }
}
