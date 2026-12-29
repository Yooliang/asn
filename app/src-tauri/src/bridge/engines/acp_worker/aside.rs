use super::*;
use crate::bridge::engines::acp_aside::Aside;
use crate::bridge::engines::acp_board::Live;

const TASKS_MAX: usize = 200;
pub const OLD_TIMER: &str = "timer:";

#[derive(Default)]
pub struct Asides {
    tasks: Vec<(String, Job)>,
    now: Option<Job>,
}

impl Asides {
    fn asked(&self, task: &str) -> Option<Job> {
        self.tasks.iter().find(|(t, _)| t == task).map(|(_, j)| j.clone())
    }
    fn owed(&self, left: &[Live]) -> Vec<(Job, Vec<String>)> {
        let mut out: Vec<(Job, Vec<String>)> = vec![];
        for l in left.iter().filter(|l| !l.timed) {
            let Some(job) = self.asked(&l.id).filter(|j| !j.no_reply && !j.id.starts_with(OLD_TIMER)) else { continue };
            match out.iter_mut().find(|(j, _)| j.id == job.id) {
                Some((_, names)) => names.push(l.name.clone()),
                None => out.push((job, vec![l.name.clone()])),
            }
        }
        out
    }
    pub fn now(&self) -> Option<Job> {
        self.now.clone()
    }
}

impl super::St {
    pub(super) fn whose(&self) -> Option<Job> {
        self.asides.now().or_else(|| self.running_job.clone())
    }
}

impl Worker {
    fn tell_owing(&self, left: &[Live]) {
        let mails = self.st.lock().unwrap().asides.owed(left).into_iter().map(|(j, names)| (j.id, names)).collect();
        if self.i.events.send(EngineEvent::Owing { worker_id: self.i.cfg.worker_id.clone(), mails }).is_err() {
            self.log("running background work was not recorded; its askers will not be told after an ASN restart");
        }
    }

    pub(super) fn aside(&self, a: Aside) {
        let mut s = self.st.lock().unwrap();
        match a {
            Aside::Started { task, during } => {
                let job = match during {
                    Some(t) => s.asides.asked(&t).or_else(|| Some(Job { id: format!("{OLD_TIMER}{t}"), text: String::new(), sender_node: String::new(), sender_agent: String::new(), no_reply: false, room: false })),
                    None => s.running_job.clone(),
                };
                let Some(job) = job.filter(|_| s.asides.asked(&task).is_none()) else { return };
                if s.asides.tasks.len() >= TASKS_MAX {
                    s.asides.tasks.remove(0);
                }
                s.asides.tasks.push((task, job));
                drop(s);
                self.tell_owing(&self.background());
            }
            Aside::Running(task) => {
                if task.is_none() && !s.running {
                    s.turn_grant.clear();
                }
                s.asides.now = task.and_then(|t| s.asides.asked(&t)).filter(|j| !j.id.starts_with(OLD_TIMER));
            }
            Aside::Timer { task, on } => {
                let asked_by = s.asides.asked(&task).map(|j| j.id).filter(|_| on);
                if on && asked_by.is_none() {
                    return;
                }
                if self.i.events.send(EngineEvent::Timer { task, asked_by }).is_err() {
                    self.log("定時工作是誰交代的沒有記到");
                }
            }
            Aside::Board => {
                drop(s);
                self.tell_owing(&self.background());
                if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
                    self.log("background work count changed, but the roster was not told");
                }
            }
            Aside::Lost(left) => {
                let told = s.asides.owed(&left);
                drop(s);
                self.tell_owing(&[]);
                self.log(format!("process ended with {} background jobs running; telling the senders of {} messages", left.len(), told.len()));
                for (job, names) in told {
                    let text = background_lost(&self.i.cfg.name, &names);
                    if self.i.events.send(EngineEvent::Later { from: self.i.cfg.name.clone(), id: job.id.clone(), text }).is_err() {
                        self.log(format!("background work stopped, but the sender was not told (mail {})", job.id));
                    }
                }
            }
            Aside::Said { task, text } => {
                let job = s.asides.asked(&task);
                drop(s);
                let text = text.trim();
                match job {
                    None => self.log(format!("背景工作 {task} 說的話對不上是哪封信交代的，沒有寄出（{} 字）", text.chars().count())),
                    Some(j) if j.no_reply || text.is_empty() => self.log(format!("背景工作 {task} 做完了，不寄（信 {}，{} 字）", j.id, text.chars().count())),
                    Some(j) => {
                        if self.i.events.send(EngineEvent::Later { from: self.i.cfg.name.clone(), id: j.id.clone(), text: text.to_string() }).is_err() {
                            self.log(format!("背景工作 {task} 的結果沒有送到收發室（信 {}）", j.id));
                        }
                    }
                }
            }
        }
    }
}
