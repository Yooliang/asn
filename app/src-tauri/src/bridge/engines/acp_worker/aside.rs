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
            Aside::Said { task, text } => {
                let job = s.asides.asked(&task);
                drop(s);
                let text = text.trim();
                match job {
                    None => self.log(format!("背景工作 {task} 說的話對不上是哪封信交代的，沒有寄出（{} 字）", text.chars().count())),
                    Some(j) if j.no_reply || text.is_empty() => self.log(format!("背景工作 {task} 做完了，不寄（信 {}，{} 字）", j.id, text.chars().count())),
                    Some(j) => {
                        if self.i.events.send(EngineEvent::Later { from: self.i.cfg.name.clone(), id: j.id.clone(), text: clip_reply(text) }).is_err() {
                            self.log(format!("背景工作 {task} 的結果沒有送到收發室（信 {}）", j.id));
                        }
                    }
                }
            }
        }
    }
}

pub(super) fn clip_reply(text: &str) -> String {
    if text.chars().count() > MAX_REPLY_CHARS { format!("{}\n…（太長，已截斷）", text.chars().take(MAX_REPLY_CHARS).collect::<String>()) } else { text.to_string() }
}
