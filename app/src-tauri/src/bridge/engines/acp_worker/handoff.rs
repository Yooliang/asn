use super::*;
use crate::i18n;
use crate::bridge::engines::acp::STOPPED_AT_REFUSAL;
use crate::partner::id::DisplayName;
use std::time::Duration;

pub(super) const LANG: &str = "zh-Hant";

#[derive(Clone, Debug, PartialEq)]
pub struct NoHandoff {
    pub why: String,
    pub try_new_chat: bool,
}

impl NoHandoff {
    fn stay(why: impl Into<String>) -> NoHandoff {
        NoHandoff { why: why.into(), try_new_chat: false }
    }
    fn give_up(why: impl Into<String>) -> NoHandoff {
        NoHandoff { why: why.into(), try_new_chat: true }
    }
}

impl Worker {
    pub fn ready_to_hand_over(&self) -> Result<(), String> {
        if let Some(down) = self.down_reply() {
            return Err(down);
        }
        {
            let s = self.st.lock().unwrap();
            if s.admin_stopped {
                return Err(i18n::text(LANG, "handoff.closed_first", &[]));
            }
            Self::admin_busy(&s)?;
        }
        if self.i.store.get(&self.i.cfg).is_empty() {
            return Err(i18n::text(LANG, "handoff.nothing_yet", &[]));
        }
        Ok(())
    }

    pub fn hold_mail(self: &Arc<Self>, hold: bool) {
        self.st.lock().unwrap().held = hold;
        if !hold {
            self.pump();
        }
    }

    pub fn write_handoff(self: &Arc<Self>, ask: &str) -> Result<String, NoHandoff> {
        let job = Job { id: format!("handoff-{}", crate::rand_id::uuid_v4()), text: ask.to_string(), sender_node: String::new(), sender_agent: String::new(), no_reply: true, room: false };
        {
            let mut s = self.st.lock().unwrap();
            Self::free_to_swap(&s).map_err(NoHandoff::stay)?;
            s.running = true;
            s.running_job = Some(job.clone());
            s.turn_grant.clear();
            s.not_asked.clear();
        }
        self.roster_changed();
        let (me, (tx, rx)) = (self.clone(), std::sync::mpsc::channel());
        crate::rt::spawn(async move {
            let got = me.handoff_turn(&job).await;
            me.turn_over();
            me.roster_changed();
            if tx.send(got).is_err() {
                me.log("handoff written, but nobody is waiting for it");
            }
            me.pump();
        });
        rx.recv().unwrap_or_else(|_| Err(NoHandoff::stay(i18n::text(LANG, "handoff.cut_off", &[]))))
    }

    async fn handoff_turn(self: &Arc<Self>, job: &Job) -> Result<String, NoHandoff> {
        let before = self.i.store.get(&self.i.cfg);
        let r = self.run_turn(job).await;
        let same_talk = self.i.store.get(&self.i.cfg) == before;
        let res = match r {
            Ok(res) => res,
            Err(e) => {
                let e = self.apply_failure(e, None);
                self.log(format!("handoff failed code={}: {}", e.code, e.message));
                self.drop_broken_driver(e.code);
                let why = self.no_handoff_why(&e);
                let may_recover = matches!(e.code, "auth" | "quota" | "stopped" | halt::HALTED) || e.spawn_failed || e.may_be_offline();
                return Err(if !same_talk { NoHandoff::give_up(i18n::text(LANG, "handoff.lost_talk", &[])) } else if may_recover { NoHandoff::stay(why) } else { NoHandoff::give_up(why) });
            }
        };
        self.turn_went_well();
        let text = res.text.trim();
        if !same_talk {
            Err(NoHandoff::give_up(i18n::text(LANG, "handoff.lost_talk", &[])))
        } else if text.ends_with(STOPPED_AT_REFUSAL) {
            Err(NoHandoff::give_up(i18n::text(LANG, "handoff.stopped_halfway", &[])))
        } else if text.is_empty() {
            Err(NoHandoff::give_up(i18n::text(LANG, "handoff.wrote_nothing", &[])))
        } else {
            Ok(text.to_string())
        }
    }

    fn no_handoff_why(&self, e: &WorkerError) -> String {
        let minutes = |ms: u64| ((ms as f64 / 60000.0).round() as u64).to_string();
        match e.code {
            "auth" => i18n::text(LANG, "handoff.sign_in", &[]),
            "quota" => i18n::text(LANG, "handoff.no_quota", &[]),
            "timeout" => i18n::text(LANG, "handoff.silent", &[("minutes", &minutes(self.i.cfg.turn_timeout_ms))]),
            "turn-too-long" => i18n::text(LANG, "handoff.too_long", &[("minutes", &minutes(self.i.cfg.turn_max_ms))]),
            "stopped" | halt::HALTED => i18n::text(LANG, "handoff.halted", &[]),
            "crash" if e.spawn_failed => i18n::text(LANG, "handoff.no_start", &[]),
            "crash" => i18n::text(LANG, "handoff.crashed", &[]),
            "violation" => i18n::text(LANG, "handoff.not_allowed", &[]),
            _ if e.may_be_offline() => i18n::text(LANG, "handoff.offline", &[]),
            _ => i18n::text(LANG, "handoff.failed", &[]),
        }
    }

    fn free_to_swap(s: &St) -> Result<(), String> {
        if s.admin_stopped || s.stopping {
            return Err(i18n::text(LANG, "handoff.closed", &[]));
        }
        if s.running {
            return Err(i18n::text(LANG, "handoff.busy", &[]));
        }
        if s.starting {
            return Err(i18n::text(LANG, "handoff.starting", &[]));
        }
        Ok(())
    }

    pub fn take_over(self: &Arc<Self>, first_words: &str, wait: Duration) -> Result<u32, String> {
        self.fresh_talk(first_words, wait, "handover", Self::free_to_swap)
    }

    pub fn admin_new_chat(self: &Arc<Self>, note: &str, wait: Duration) -> Result<u32, String> {
        let first_words = admin::handover_prompt(&DisplayName::new(&self.i.cfg.name), note, &self.history(None));
        self.fresh_talk(&first_words, wait, "new chat", Self::admin_busy)
    }

    pub(super) fn fresh_talk(self: &Arc<Self>, first_words: &str, wait: Duration, what: &str, free: fn(&St) -> Result<(), String>) -> Result<u32, String> {
        let already_held = {
            let mut s = self.st.lock().unwrap();
            free(&s)?;
            std::mem::replace(&mut s.held, true)
        };
        let r = self.swap_talk(first_words, wait, what);
        if !already_held {
            self.hold_mail(false);
        }
        r
    }

    fn swap_talk(self: &Arc<Self>, first_words: &str, wait: Duration, what: &str) -> Result<u32, String> {
        let cfg = &self.i.cfg;
        let old_id = self.i.store.get(cfg);
        let (d, was) = {
            let mut s = self.st.lock().unwrap();
            let was = (s.need_preamble, s.handover.replace(first_words.to_string()), s.admin_stopped);
            s.need_preamble = true;
            s.start_error.clear();
            (s.driver.take(), was)
        };
        let pid = d.as_ref().filter(|d| d.alive()).map_or(0, |d| d.pid());
        if let Some(d) = d {
            d.stop();
        }
        let spent = self.i.store.spent(cfg);
        self.i.store.clear(cfg);
        self.i.store.set_intro(cfg, first_words);
        self.log(format!("remote op: {what}, ended pid={pid}, starting a new session"));
        self.revive_after_admin_stop();
        self.warm();
        let opened = self.wait_started(wait).and_then(|()| if self.st.lock().unwrap().driver.is_some() { Ok(()) } else { Err(i18n::text(LANG, "handoff.slow_start", &[])) });
        if let Err(why) = opened {
            self.log(format!("{what}: new session did not start, back to the old one: {why}"));
            let (need_preamble, handover, stopped) = was;
            self.back_to_old_talk(cfg, &old_id, need_preamble, handover, spent);
            self.st.lock().unwrap().admin_stopped = stopped;
            return Err(why);
        }
        Ok(pid)
    }

    fn roster_changed(&self) {
        if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
            self.log("roster was not refreshed");
        }
    }
}
