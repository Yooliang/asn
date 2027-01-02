use super::*;

impl Worker {
    pub fn background(&self) -> Vec<crate::bridge::engines::acp_aside::Work> {
        let driver = self.st.lock().unwrap().driver.clone();
        driver.map(|d| d.background()).unwrap_or_default()
    }

    pub fn spent(&self) -> Option<(String, Spent)> {
        let talk = self.session_id();
        let driver = self.st.lock().unwrap().driver.clone();
        if let Some(n) = driver.filter(|d| !talk.is_empty() && d.session_id() == talk).and_then(|d| d.take_spent()) {
            self.i.store.spend(&self.i.cfg, &talk, n);
        }
        self.i.store.spent(&self.i.cfg)
    }

    pub fn compacted(&self) -> Option<Compacted> {
        self.st.lock().unwrap().driver.as_ref().filter(|d| d.alive())?.compacted()
    }

    pub fn flush_compactions(&self, driver: &Arc<dyn Driver>) {
        let id = driver.session_id();
        if !id.is_empty() {
            if let Some(n) = driver.compactions() {
                self.i.store.set_compactions(&self.i.cfg, &id, n);
            }
        }
    }
}
