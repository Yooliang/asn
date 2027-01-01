use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(crate) fn grok_ready(&self, config: &LaunchConfig) -> Result<(), String> {
        if let Some(e) = super::win_term::panel_error(self.panel_service) {
            return Err(e.into());
        }
        resolve_command("grok", config)?;
        self.dir().map(|_| ())
    }

    pub(crate) fn resume_grok(&self, cwd: &str, session_id: &str, mode: Option<&'static str>, titles: &[String], config: &LaunchConfig) -> Result<String, String> {
        self.grok_ready(config)?;
        if !crate::bridge::engines::grok_adopt::valid_session_id(session_id) {
            return Err(crate::i18n::text("zh-Hant", "partner.adopt_bad_talk", &[]));
        }
        let title = self.free_title(titles);
        let argv: Vec<String> = std::iter::once(resolve_command("grok", config)?).chain(crate::bridge::engines::grok_adopt::resume_args(session_id, mode)).collect();
        let (id, _) = self.open("grok", authorize_cwd(config, cwd)?, &argv, None, &OpenExtra::default())?;
        if let Err(e) = self.rename(&id, &title) {
            elog!("adopt grok: terminal {id} opened but its title was not set: {e}");
        }
        Ok(title)
    }

    fn free_title(&self, titles: &[String]) -> String {
        let g = self.inner.lock().unwrap();
        let taken = |t: &String| self.own_rows(&g).any(|s| s.title == format!("ASN:{} {t}", s.id));
        titles.iter().find(|t| !taken(t)).or(titles.last()).cloned().unwrap_or_default()
    }
}

#[cfg(test)]
#[path = "grok_resume_tests.rs"]
mod tests;
