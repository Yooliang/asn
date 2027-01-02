use super::super::acp_worker::admin::LoadState;
use super::super::partner_queue::{remember, Req};
use super::*;
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(60);
const QUIT_AFTER: Duration = Duration::from_secs(3);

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
    pub(super) fn recorded(&self, shown: &str) -> Result<bool, String> {
        let b = self.books_to_adopt()?;
        let same = |n: &str| names_clash(n, shown);
        Ok(b.partners.iter().chain(&b.adopted).any(|r| same(&r.0)) || b.config.iter().any(|r| same(&r.0)))
    }

    fn away_on(&self, env: &AdoptEnv, session_id: &str) -> Result<Option<String>, String> {
        let b = self.books_to_adopt()?;
        let rows = b.partners.iter().chain(&b.adopted).map(|r| (&r.0, &r.3)).chain(b.config.iter().map(|r| (&r.0, &r.1)));
        let mut on_it = rows.filter(|(_, id)| WorkerKey::new(id).is_some_and(|k| env.store.talk_of(&k).as_deref() == Some(session_id)));
        Ok(on_it.next().map(|(shown, _)| shown.clone()))
    }

    pub(super) fn build_taken(&self, take: &Take) -> Result<(AdoptEnv, WorkerCfg), String> {
        let env = (self.adopt)().ok_or(NOT_RUNNING)?;
        let req = Req { profile: take.profile.into(), name: take.name.into(), cwd: take.cwd.into(), model: None, here: false };
        let mut cfg = (env.build)(&req)?;
        if let Some(holder) = self.away_on(&env, take.session_id)? {
            return Err(crate::i18n::text("zh-Hant", "partner.adopt_held_away", &[("holder", &holder)]));
        }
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
        if self.events.send(EngineEvent::RosterChanged("acp")).is_err() {
            env.store.note("acp: nobody is listening for roster changes, the adopted partner shows up on the next refresh".into());
        }
        Ok(Taken { remembered: saved.is_ok() })
    }
}

fn wait_loaded(w: &WorkerHandle, session_id: &str) -> Result<(), String> {
    let from = Instant::now();
    let mut seen_ready = false;
    loop {
        let now = w.load_state(session_id);
        let still_ready = seen_ready && now == LoadState::Ready;
        seen_ready = now == LoadState::Ready;
        match now {
            LoadState::Ready if still_ready => return Ok(()),
            LoadState::Failed(e) => return Err(e),
            LoadState::Stopped if from.elapsed() > QUIT_AFTER => return Err(crate::i18n::text("zh-Hant", "partner.adopt_quit", &[])),
            _ if from.elapsed() > WAIT => return Err(crate::i18n::text("zh-Hant", "partner.adopt_slow", &[])),
            _ => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}
