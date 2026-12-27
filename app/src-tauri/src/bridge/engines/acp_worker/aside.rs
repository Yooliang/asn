use super::*;
use crate::bridge::engines::acp_aside::Aside;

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
                if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
                    self.log("背景工作的件數變了，名單沒有通知到");
                }
            }
            Aside::Lost(left) => {
                let mut told: Vec<(Job, Vec<String>)> = vec![];
                for l in left.iter().filter(|l| !l.timed) {
                    let Some(job) = s.asides.asked(&l.id).filter(|j| !j.no_reply && !j.id.starts_with(OLD_TIMER)) else { continue };
                    match told.iter_mut().find(|(j, _)| j.id == job.id) {
                        Some((_, names)) => names.push(l.name.clone()),
                        None => told.push((job, vec![l.name.clone()])),
                    }
                }
                drop(s);
                self.log(format!("程序結束時還有 {} 件背景工作在跑，要告訴 {} 封信的寄件人", left.len(), told.len()));
                for (job, names) in told {
                    let text = background_lost(&self.i.cfg.name, &names);
                    if self.i.events.send(EngineEvent::Later { from: self.i.cfg.name.clone(), id: job.id.clone(), text }).is_err() {
                        self.log(format!("背景工作停了，沒有告訴到寄件人（信 {}）", job.id));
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
