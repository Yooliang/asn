use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(crate) fn grok_ready(&self, config: &LaunchConfig) -> Result<(), String> {
        if let Some(e) = super::win_term::panel_error(self.panel_service) {
            return Err(e.into());
        }
        resolve_command("grok", config)?;
        self.dir().map(|_| ())
    }

    pub(crate) fn resume_grok(&self, cwd: &str, session_id: &str, mode: Option<&str>, titles: &[String], config: &LaunchConfig) -> Result<String, String> {
        self.grok_ready(config)?;
        if !crate::bridge::engines::grok_adopt::valid_session_id(session_id) {
            return Err(crate::i18n::fixed("zh-Hant", "grok_adopt.bad_id").into());
        }
        if mode.is_some_and(|m| !crate::bridge::engines::grok_args::strict_mode(m)) {
            return Err(crate::i18n::fixed("zh-Hant", "grok_adopt.bad_mode").into());
        }
        let title = self.free_title(titles).ok_or_else(|| crate::i18n::fixed("zh-Hant", "grok_adopt.no_name"))?;
        let argv: Vec<String> = std::iter::once(resolve_command("grok", config)?).chain(crate::bridge::engines::grok_adopt::resume_args(session_id, mode)).collect();
        let (id, _) = self.open("grok", authorize_cwd(config, cwd)?, &argv, None, &OpenExtra::default())?;
        if let Err(e) = self.rename(&id, &title) {
            elog!("接手 Grok：終端 {id} 開好了，但標題沒改成「{title}」：{e}");
        }
        Ok(title)
    }

    fn free_title(&self, titles: &[String]) -> Option<String> {
        let g = self.inner.lock().unwrap();
        let taken = |t: &String| g.sessions.iter().any(|s| s.title == format!("ASN:{} {t}", s.id));
        titles.iter().find(|t| !taken(t)).or(titles.last()).cloned()
    }
}

#[cfg(test)]
#[path = "grok_resume_tests.rs"]
mod tests;
