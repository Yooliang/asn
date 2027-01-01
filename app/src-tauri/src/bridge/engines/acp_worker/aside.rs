use super::*;
use crate::bridge::engines::acp_aside::Aside;
use crate::bridge::engines::acp_client::asked_back::Question;
use crate::bridge::engines::acp_doing::board;

const TASKS_MAX: usize = 200;
pub const OLD_TIMER: &str = "timer:";

#[derive(Default)]
pub struct Asides {
    tasks: Vec<(String, Job)>,
    now: Option<Job>,
    unsaid: Option<Job>,
    open: Vec<String>,
    questions: Vec<Question>,
}

pub fn stopped_text(shown: &str) -> String {
    crate::i18n::text("zh-Hant", "partner.background_lost", &[("name", shown)])
}

impl Asides {
    fn asked(&self, task: &str) -> Option<Job> {
        self.tasks.iter().find(|(t, _)| t == task).map(|(_, j)| j.clone())
    }
    pub fn now(&self) -> Option<Job> {
        self.now.clone()
    }
    pub fn take_questions(&mut self) -> Vec<Question> {
        std::mem::take(&mut self.questions)
    }
    pub fn settle(&mut self, answered: bool) -> Option<Job> {
        self.unsaid.take().filter(|_| answered)
    }
}

impl super::St {
    pub(super) fn whose(&self) -> Option<Job> {
        self.asides.now().or_else(|| self.running_job.clone())
    }
}

impl Worker {
    pub(super) fn tell_stopped(&self, job: &Job) {
        let text = stopped_text(self.i.cfg.name.as_str());
        if self.i.events.send(EngineEvent::Later { from: self.i.cfg.name.clone(), id: job.id.clone(), text }).is_err() {
            self.log(format!("nobody was told that background work stopped id={}", job.id));
        }
    }

    fn tell_open(&self, id: &str, on: bool) {
        if self.i.events.send(EngineEvent::Background { id: id.into(), on }).is_err() {
            self.log(format!("unfinished background work was not noted down id={id} on={on}"));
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
                if s.asides.unsaid.as_ref().is_some_and(|j| j.id == job.id) {
                    s.asides.unsaid = None;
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
            Aside::Left(tasks) => {
                let mut open: Vec<String> = vec![];
                for j in tasks.iter().filter_map(|t| s.asides.asked(t)) {
                    if !j.no_reply && !open.contains(&j.id) {
                        open.push(j.id);
                    }
                }
                let before = std::mem::replace(&mut s.asides.open, open.clone());
                before.iter().filter(|id| !open.contains(id)).for_each(|id| self.tell_open(id, false));
                open.iter().filter(|id| !before.contains(id)).for_each(|id| self.tell_open(id, true));
                drop(s);
                if self.i.events.send(EngineEvent::RosterChanged("acp")).is_err() {
                    self.log("the number of background tasks changed but the roster was not told");
                }
            }
            Aside::Asked(all) => {
                self.log(format!("asked back {} questions id={}", all.len(), s.whose().map(|j| j.id).unwrap_or_default()));
                s.asides.questions.extend(all);
            }
            Aside::Step(seen) => {
                drop(s);
                if let Some(worker) = self.i.cfg.key() {
                    board().step(&worker, seen);
                }
            }
            Aside::Lost(tasks) => {
                let mut told: Vec<Job> = vec![];
                for j in tasks.iter().filter_map(|t| s.asides.asked(t)) {
                    if !j.no_reply && told.iter().all(|t| t.id != j.id) {
                        told.push(j);
                    }
                }
                s.asides.tasks.retain(|(t, _)| !tasks.contains(t));
                let (shut, open): (Vec<String>, Vec<String>) = std::mem::take(&mut s.asides.open).into_iter().partition(|id| told.iter().any(|j| j.id == *id));
                s.asides.open = open;
                let current = s.running_job.as_ref().map(|r| r.id.clone());
                let (mine, others): (Vec<Job>, Vec<Job>) = told.into_iter().partition(|j| Some(&j.id) == current.as_ref());
                s.asides.unsaid = mine.into_iter().next().or(s.asides.unsaid.take());
                drop(s);
                self.log(format!("background work ended with the process: {} tasks, {} other senders to tell", tasks.len(), others.len()));
                others.iter().for_each(|j| self.tell_stopped(j));
                shut.iter().for_each(|id| self.tell_open(id, false));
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
