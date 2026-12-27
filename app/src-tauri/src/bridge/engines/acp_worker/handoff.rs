use super::*;
use crate::bridge::engines::acp::STOPPED_AT_REFUSAL;
use crate::partner::id::DisplayName;
use std::time::Duration;

const NOTHING_TO_HAND: &str = "它還沒有聊過，沒有東西可以交接";
const LOST_TALK: &str = "它原本的對話接不回來了，寫不出交接";
const WROTE_NOTHING: &str = "它沒有寫出交接";
const STOPPED_HALFWAY: &str = "它想做的事沒有放行，交接沒寫完";
pub(super) const WRITING: &str = "它正在寫交接，寫完會自己換班；不想等就先按「停下這一輪」";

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
                return Err("這個工作者已經關閉了，先「重開」再換班".into());
            }
            Self::admin_busy(&s)?;
        }
        if self.i.store.get(&self.i.cfg).is_empty() {
            return Err(NOTHING_TO_HAND.into());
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
                me.log("交接寫完了，但等的人已經不在");
            }
            me.pump();
        });
        rx.recv().unwrap_or_else(|_| Err(NoHandoff::stay("寫交接的那一輪中斷了")))
    }

    async fn handoff_turn(self: &Arc<Self>, job: &Job) -> Result<String, NoHandoff> {
        let before = self.i.store.get(&self.i.cfg);
        let r = self.run_turn(job).await;
        let same_talk = self.i.store.get(&self.i.cfg) == before;
        let res = match r {
            Ok(res) => res,
            Err(e) => {
                let e = self.apply_failure(e, None);
                self.log(format!("寫交接失敗 code={}：{}", e.code, e.message));
                self.drop_broken_driver(e.code);
                let why = self.no_handoff_why(&e);
                let may_recover = matches!(e.code, "auth" | "quota" | "stopped" | halt::HALTED) || e.spawn_failed || e.may_be_offline();
                return Err(if !same_talk { NoHandoff::give_up(LOST_TALK) } else if may_recover { NoHandoff::stay(why) } else { NoHandoff::give_up(why) });
            }
        };
        self.turn_went_well();
        let text = res.text.trim();
        if !same_talk {
            Err(NoHandoff::give_up(LOST_TALK))
        } else if text.ends_with(STOPPED_AT_REFUSAL) {
            Err(NoHandoff::give_up(STOPPED_HALFWAY))
        } else if text.is_empty() {
            Err(NoHandoff::give_up(WROTE_NOTHING))
        } else {
            Ok(text.to_string())
        }
    }

    fn no_handoff_why(&self, e: &WorkerError) -> String {
        let minutes = |ms: u64| (ms as f64 / 60000.0).round() as u64;
        match e.code {
            "auth" => "它要先登入".into(),
            "quota" => "它的額度用完了（或被限流）".into(),
            "timeout" => format!("它太久沒有動靜（超過 {} 分鐘），沒寫完交接", minutes(self.i.cfg.turn_timeout_ms)),
            "turn-too-long" => format!("它寫交接超過 {} 分鐘，已中止", minutes(self.i.cfg.turn_max_ms)),
            "stopped" | halt::HALTED => "寫交接的時候被停下來了".into(),
            "crash" if e.spawn_failed => "它的程式開不起來".into(),
            "crash" => "它的程式中途結束了，沒寫完交接".into(),
            "violation" => "它想做不被允許的事，已中止，沒寫完交接".into(),
            _ if e.may_be_offline() => "它那邊的服務暫時連不上".into(),
            _ => "寫交接的時候出錯了".into(),
        }
    }

    fn free_to_swap(s: &St) -> Result<(), String> {
        if s.admin_stopped || s.stopping {
            return Err("這個工作者已經關閉了".into());
        }
        if s.running {
            return Err("工作者正在處理信件，等它做完再試".into());
        }
        if s.starting {
            return Err("工作者正在啟動，稍後再試".into());
        }
        Ok(())
    }

    pub fn take_over(self: &Arc<Self>, first_words: &str, wait: Duration) -> Result<u32, String> {
        self.fresh_talk(first_words, wait, "換班接手", Self::free_to_swap)
    }

    pub fn admin_new_chat(self: &Arc<Self>, note: &str, wait: Duration) -> Result<u32, String> {
        let first_words = admin::handover_prompt(&DisplayName::new(&self.i.cfg.name), note, &self.history(None));
        self.fresh_talk(&first_words, wait, "開新對話", Self::admin_busy)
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
        self.i.store.clear(cfg);
        self.i.store.set_intro(cfg, first_words);
        self.log(format!("遠端管理：{what}（結束程序 pid={pid}，換一段新的對話）"));
        self.revive_after_admin_stop();
        self.warm();
        let opened = self.wait_started(wait).and_then(|()| if self.st.lock().unwrap().driver.is_some() { Ok(()) } else { Err("等了很久還沒開起來".into()) });
        if let Err(why) = opened {
            self.log(format!("{what}：新的對話開不起來，換回原本那一段：{why}"));
            let (need_preamble, handover, stopped) = was;
            self.back_to_old_talk(cfg, &old_id, need_preamble, handover);
            self.st.lock().unwrap().admin_stopped = stopped;
            return Err(why);
        }
        Ok(pid)
    }

    fn roster_changed(&self) {
        if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
            self.log("名單沒有馬上更新");
        }
    }
}
