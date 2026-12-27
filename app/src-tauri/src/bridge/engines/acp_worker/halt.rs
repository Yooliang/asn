use super::*;
use std::future::Future;
use std::time::{Duration, Instant};
use tokio::sync::watch;

pub(super) const HALTED: &str = "halted";
const HALT_GRACE: Duration = Duration::from_secs(3);
const HALT_WAIT: Duration = Duration::from_secs(8);

pub(super) struct Halt(watch::Sender<bool>);

impl Default for Halt {
    fn default() -> Halt {
        Halt(watch::channel(false).0)
    }
}

impl Halt {
    pub(super) fn is_pressed(&self) -> bool {
        *self.0.borrow()
    }
    pub(super) fn reset(&self) {
        self.0.send_replace(false);
    }
    fn press(&self) {
        self.0.send_replace(true);
    }
    async fn pressed(&self) {
        let mut rx = self.0.subscribe();
        let closed = rx.wait_for(|on| *on).await.is_err();
        if closed {
            std::future::pending::<()>().await;
        }
    }
}

fn halted() -> WorkerError {
    WorkerError::new(HALTED, "這一輪被停止")
}

impl Worker {
    pub(super) async fn unless_halted<T>(&self, work: impl Future<Output = T>) -> Result<T, WorkerError> {
        tokio::select! {
            biased;
            () = self.halt.pressed() => Err(halted()),
            v = work => Ok(v),
        }
    }

    pub(super) async fn driver_for_turn(self: &Arc<Self>, full_access: bool) -> Result<Arc<dyn Driver>, WorkerError> {
        let me = self.clone();
        let opening = crate::rt::spawn(async move { me.ensure_driver(full_access).await });
        self.unless_halted(opening).await?.map_err(|e| WorkerError::new("crash", e.to_string()))?
    }

    pub(super) async fn drive(&self, d: &Arc<dyn Driver>, text: String) -> Result<TurnResult, WorkerError> {
        if self.halt.is_pressed() {
            return Err(halted());
        }
        let mut turn = d.turn(text, self.i.cfg.turn_timeout_ms, self.i.cfg.turn_max_ms);
        tokio::select! {
            biased;
            r = &mut turn => return if self.halt.is_pressed() { Err(halted()) } else { r },
            () = self.halt.pressed() => {}
        }
        let kept = d.interrupt() && tokio::time::timeout(HALT_GRACE, &mut turn).await.is_ok() && d.alive();
        if !kept {
            self.let_go(d);
        }
        self.log(if kept { "這一輪停下來了，程式沒有關" } else { "這一輪停下來了，程式已結束，下一封會接回同一段對話" });
        Err(halted())
    }

    fn let_go(&self, d: &Arc<dyn Driver>) {
        {
            let mut s = self.st.lock().unwrap();
            if s.driver.as_ref().is_some_and(|now| Arc::ptr_eq(now, d)) {
                s.driver = None;
            }
        }
        d.stop();
    }

    pub(super) fn drop_unfinished_start(&self) {
        let left = {
            let mut s = self.st.lock().unwrap();
            s.driver_gen += 1;
            [s.driver.take(), s.pending.take()]
        };
        for d in left.into_iter().flatten() {
            d.stop();
        }
    }

    pub fn halt_turn(&self) -> Result<bool, String> {
        let id = {
            let s = self.st.lock().unwrap();
            if s.admin_stopped || s.stopping {
                return Ok(false);
            }
            let Some(job) = s.running_job.as_ref() else { return Ok(false) };
            self.halt.press();
            job.id.clone()
        };
        self.cancel_approvals();
        self.log(format!("停止這一輪 id={id}"));
        let t0 = Instant::now();
        while t0.elapsed() < HALT_WAIT {
            if self.st.lock().unwrap().running_job.as_ref().is_none_or(|j| j.id != id) {
                if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
                    self.log("停下來了，但名單沒有馬上更新");
                }
                return Ok(true);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err("還沒停下來，稍後再看一次名單".into())
    }
}
