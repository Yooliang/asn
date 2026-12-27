use std::future::pending;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::watch;

pub(crate) const MAIL_SLOW: Duration = Duration::from_secs(600);
pub(crate) const LIST_SLOW: Duration = Duration::from_secs(300);
pub(crate) const COMMAND_SLOW_TIMES: u32 = 2;
pub(crate) const TELL_EVERY: Duration = Duration::from_secs(60);
pub(crate) const TELL_GOOD_FOR: Duration = Duration::from_secs(150);
pub(crate) const SLOWED: &str = "保底輪詢放慢：即時連線正常";
pub(crate) const RESTORED: &str = "保底輪詢回到原節奏";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Health {
    Well,
    Lost,
    Away,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Poll {
    Mail,
    Command,
}

impl Poll {
    pub(crate) fn every(self, base: Duration, slow: bool) -> Duration {
        match self {
            _ if !slow => base,
            Poll::Mail => base.max(MAIL_SLOW),
            Poll::Command => base * COMMAND_SLOW_TIMES,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Tempo {
    slow: bool,
    bell: bool,
    refills: u64,
}

pub(crate) struct PollPace {
    tempo: watch::Sender<Tempo>,
    unpushed: AtomicBool,
}

impl Default for PollPace {
    fn default() -> PollPace {
        PollPace { tempo: watch::channel(Tempo::default()).0, unpushed: AtomicBool::new(false) }
    }
}

impl PollPace {
    pub(crate) fn note_push(&self, on: bool) {
        self.unpushed.store(!on, Ordering::Relaxed);
    }

    pub(crate) fn set(&self, health: Health, allowed: impl FnOnce() -> bool) -> Option<&'static str> {
        let slow = health == Health::Well && !self.unpushed.load(Ordering::Relaxed) && allowed();
        let turned = self.tempo.send_if_modified(|t| {
            if t.slow == slow {
                return false;
            }
            t.slow = slow;
            t.refills += u64::from(!slow && health != Health::Away);
            true
        });
        turned.then_some(if slow { SLOWED } else { RESTORED })
    }

    pub(crate) fn bell(&self, up: bool) {
        self.tempo.send_if_modified(|t| std::mem::replace(&mut t.bell, up) != up);
    }

    pub(crate) fn watch(&self) -> PollWatch {
        PollWatch::of(self.tempo.subscribe())
    }

    pub(crate) fn screen_stale(&self, base: Duration) -> Duration {
        if self.tempo.borrow().slow { base + MAIL_SLOW } else { base }
    }
}

pub struct PollWatch {
    rx: watch::Receiver<Tempo>,
    refills: u64,
}

impl PollWatch {
    fn of(rx: watch::Receiver<Tempo>) -> PollWatch {
        let refills = rx.borrow().refills;
        PollWatch { rx, refills }
    }

    pub(crate) fn still() -> PollWatch {
        PollWatch::of(watch::channel(Tempo::default()).1)
    }

    fn look(&mut self) -> (Tempo, bool) {
        let now = *self.rx.borrow_and_update();
        let refill = std::mem::replace(&mut self.refills, now.refills) != now.refills;
        (now, refill)
    }

    pub(crate) async fn turned(&mut self) {
        if self.rx.changed().await.is_err() {
            pending().await
        }
    }

    pub(crate) fn every(&self, poll: Poll, base: Duration) -> Duration {
        poll.every(base, self.rx.borrow().slow)
    }

    pub(crate) fn is_slow(&self) -> bool {
        self.rx.borrow().slow
    }

    pub(crate) async fn refill(&mut self) {
        while !self.look().1 {
            self.turned().await;
        }
    }

    pub(crate) async fn due(&mut self, poll: Poll, base: Duration, from: Instant) {
        loop {
            let (now, refill) = self.look();
            if refill {
                return;
            }
            tokio::select! {
                _ = tokio::time::sleep_until((from + poll.every(base, now.slow)).into()) => return,
                _ = self.turned() => {}
            }
        }
    }

    pub(crate) async fn tell(mut self, screen: impl Fn(serde_json::Value)) {
        let mut told = false;
        loop {
            let (Tempo { slow, bell, .. }, refill) = self.look();
            if slow {
                let mut pace = serde_json::json!({ "mail_ms": MAIL_SLOW.as_millis() as u64, "for_ms": TELL_GOOD_FOR.as_millis() as u64, "pull": false });
                if bell {
                    pace["list_ms"] = serde_json::json!(LIST_SLOW.as_millis() as u64);
                }
                screen(pace);
            } else if told {
                screen(serde_json::json!({ "mail_ms": null, "for_ms": 0, "pull": refill }));
            }
            told = slow;
            tokio::select! {
                _ = self.turned() => {}
                _ = tokio::time::sleep(TELL_EVERY), if slow => {}
            }
        }
    }
}
