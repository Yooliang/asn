use super::super::acp_worker::admin::LoadState;
use super::super::partner_queue::{remember, Req};
use super::*;
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(60);

pub struct Take<'a> {
    pub profile: &'a str,
    pub name: &'a str,
    pub cwd: &'a str,
    pub session_id: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Taken {
    pub remembered: bool,
}

impl AcpAdminImpl {
    pub(super) fn build_taken(&self, take: &Take) -> Result<(AdoptEnv, WorkerCfg), String> {
        let env = (self.adopt)().ok_or(NOT_RUNNING)?;
        let req = Req { profile: take.profile.into(), name: take.name.into(), cwd: take.cwd.into(), model: None, here: false };
        let mut cfg = (env.build)(&req)?;
        cfg.worker_id = super::super::new_worker_id();
        cfg.adopted_session = take.session_id.into();
        Ok((env, cfg))
    }

    pub(super) fn open_taken(&self, take: &Take) -> Result<Taken, String> {
        let (env, cfg) = self.build_taken(take)?;
        let cfg = Arc::new(cfg);
        env.store.set(&cfg, take.session_id);
        let w = (env.make)(cfg.clone());
        let slot = Slot::of(w.clone()).ok_or(NOT_RUNNING)?;
        let key = slot.key.clone();
        {
            let mut ws = self.workers.lock().unwrap();
            if ws.iter().any(|s| names_clash(&s.name, take.name)) {
                env.store.clear(&cfg);
                return Err(crate::i18n::text("zh-Hant", "partner.adopt_taken", &[("who", take.name)]));
            }
            ws.push(slot);
        }
        w.start();
        if let Err(e) = wait_loaded(&w, take.session_id) {
            w.stop();
            self.workers.lock().unwrap().retain(|s| s.key != key);
            env.store.clear(&cfg);
            return Err(e);
        }
        let saved = remember(&self.partners_file, take.name, take.profile, &cfg.cwd.to_string_lossy(), &cfg.worker_id, None);
        if let Err(e) = &saved {
            env.store.note(format!("acp: adopted partner not saved, it will not survive a restart: {e}"));
        }
        let _ = self.events.send(EngineEvent::RosterChanged("acp"));
        Ok(Taken { remembered: saved.is_ok() })
    }
}

fn wait_loaded(w: &WorkerHandle, session_id: &str) -> Result<(), String> {
    let until = Instant::now() + WAIT;
    loop {
        match w.load_state(session_id) {
            LoadState::Ready => return Ok(()),
            LoadState::Failed(e) => return Err(e),
            LoadState::Loading if Instant::now() > until => return Err(crate::i18n::text("zh-Hant", "partner.adopt_slow", &[])),
            LoadState::Loading => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}
