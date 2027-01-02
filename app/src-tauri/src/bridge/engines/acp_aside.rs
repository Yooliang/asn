use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum Aside {
    Started { task: String, during: Option<String> },
    Timer { task: String, on: bool },
    Running(Option<String>),
    Said { task: String, text: String },
    Lost(Vec<String>),
    Left(Vec<String>),
    Step(super::acp_doing::Seen),
    Asked(Vec<super::acp_client::asked_back::Question>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Work {
    pub id: String,
    pub name: String,
    pub kind: String,
}

const KEEP: usize = 50;
const NAME_MAX: usize = 60;
const LIVE_MAX: usize = 200;

struct Live {
    task: String,
    telling: bool,
}

#[derive(Default)]
pub struct Talk {
    said: Vec<(String, String)>,
    turns: Vec<(String, String)>,
    now: String,
    scheduling: bool,
    live: Vec<Live>,
    named: Vec<Work>,
    asking: bool,
}

fn str_at<'a>(v: &'a Value, p: &str) -> &'a str {
    v.pointer(p).and_then(Value::as_str).unwrap_or("")
}

fn will_wake(params: &Value) -> bool {
    params.pointer("/update/will_wake").and_then(Value::as_bool).unwrap_or(false)
}

fn task_of(prompt: &str, text: &str) -> Option<String> {
    let named = prompt.strip_prefix("task-completed-").or_else(|| prompt.strip_prefix("subagent-completed-"));
    let quoted = || prompt.starts_with("notifications-").then(|| text.split_once("task_id=\"")?.1.split('"').next()).flatten();
    named.or_else(quoted).filter(|t| !t.is_empty()).map(String::from)
}

impl Talk {
    pub fn begin(&mut self) {
        let left = self.left();
        self.live.retain(|l| left.contains(&l.task));
        self.asking = true;
        let turns = &self.turns;
        self.said.retain(|(p, _)| turns.iter().any(|(t, _)| t == p));
        self.scheduling = false;
    }

    pub fn over(&mut self) {
        self.asking = false;
    }

    pub fn heard(&mut self, params: &Value) {
        let prompt = str_at(params, "/_meta/promptId");
        let text = str_at(params, "/update/content/text");
        match self.said.iter_mut().find(|(p, _)| p == prompt) {
            Some((_, s)) => s.push_str(text),
            None => self.said.push((prompt.into(), text.into())),
        }
    }

    pub fn acted(&mut self, update: &Value) {
        self.scheduling |= str_at(update, "/rawInput/variant") == "SchedulerCreate";
    }

    pub fn take_own(&mut self, own: Option<&str>) -> String {
        let turns = &self.turns;
        let (mine, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut self.said).into_iter().partition(|(p, _)| own == Some(p) || (own.is_none() || p.is_empty()) && !turns.iter().any(|(t, _)| t == p));
        self.said = rest;
        mine.into_iter().map(|(_, s)| s).collect()
    }

    fn turn_task(&self, prompt: &str) -> Option<String> {
        self.turns.iter().find(|(p, _)| p == prompt).map(|(_, t)| t.clone())
    }

    fn alive(&mut self, task: &str) {
        if task.is_empty() || self.live.iter().any(|l| l.task == task) {
            return;
        }
        if self.live.len() >= LIVE_MAX {
            self.live.remove(0);
        }
        self.live.push(Live { task: task.into(), telling: false });
    }

    fn gone(&mut self, task: &str) {
        self.live.retain(|l| l.task != task);
    }

    fn ended(&mut self, task: &str, will_wake: bool) {
        if will_wake {
            self.live.iter_mut().filter(|l| l.task == task).for_each(|l| l.telling = true);
        } else {
            self.gone(task);
        }
    }

    pub fn left(&self) -> Vec<String> {
        let idle = !self.asking && self.turn_task(&self.now).is_none();
        self.live.iter().filter(|l| !(idle && l.telling)).map(|l| l.task.clone()).collect()
    }

    fn name(&mut self, id: &str, said: &str, kind: &str) {
        let one: String = said.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).collect();
        self.named.retain(|w| w.id != id);
        if self.named.len() >= LIVE_MAX {
            self.named.remove(0);
        }
        self.named.push(Work { id: id.into(), name: crate::text_clip::clip_chars(&one, NAME_MAX), kind: kind.into() });
    }

    pub fn children(&mut self, told: &Value) {
        let members = told.pointer("/snapshot/members").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        let running: Vec<&Value> = members.iter().filter(|m| ["running", "waiting"].iter().any(|s| str_at(m, "/status").starts_with(s))).collect();
        self.live.retain(|l| running.iter().any(|m| str_at(m, "/sessionId") == l.task));
        for m in running {
            self.alive(str_at(m, "/sessionId"));
            self.name(str_at(m, "/sessionId"), str_at(m, "/task"), "subagent");
        }
    }

    pub fn running(&self) -> Vec<Work> {
        let named = |id: String| self.named.iter().find(|w| w.id == id).cloned().unwrap_or(Work { id, name: String::new(), kind: String::new() });
        self.left().into_iter().map(named).collect()
    }

    pub fn lost(&mut self) -> Vec<String> {
        let left = self.left();
        self.live.clear();
        left
    }

    pub fn note(&mut self, method: &str, params: &Value) -> Vec<Aside> {
        let started = |task: &str, during: Option<String>| if task.is_empty() { vec![] } else { vec![Aside::Started { task: task.into(), during }] };
        match (method.trim_start_matches('_'), str_at(params, "/update/sessionUpdate")) {
            ("x.ai/queue/changed", _) => {
                let prompt = str_at(params, "/runningPromptId");
                if prompt.is_empty() || prompt == self.now {
                    return vec![];
                }
                self.now = prompt.into();
                let task = task_of(prompt, str_at(params, "/runningText"));
                if let Some(t) = &task {
                    if self.turns.len() >= KEEP {
                        self.turns.remove(0);
                    }
                    self.turns.push((prompt.into(), t.clone()));
                }
                vec![Aside::Running(task)]
            }
            (_, "scheduled_task_created") if !std::mem::take(&mut self.scheduling) => vec![],
            (_, "scheduled_task_created") if !str_at(params, "/update/task_id").is_empty() => {
                let task = str_at(params, "/update/task_id");
                [started(task, self.turn_task(&self.now)), vec![Aside::Timer { task: task.into(), on: true }]].concat()
            }
            (_, "scheduled_task_deleted") => vec![Aside::Timer { task: str_at(params, "/update/task_id").into(), on: false }],
            (_, "task_backgrounded") => {
                let task = str_at(params, "/update/task_id");
                self.alive(task);
                started(task, self.turn_task(&self.now))
            }
            (_, "background_tasks") => {
                let live: Vec<&str> = self.live.iter().map(|l| l.task.as_str()).collect();
                self.named.retain(|w| live.contains(&w.id.as_str()));
                for t in params.pointer("/update/tasks").and_then(Value::as_array).into_iter().flatten().take(LIVE_MAX) {
                    self.name(str_at(t, "/task_id"), str_at(t, "/description"), str_at(t, "/kind"));
                }
                vec![]
            }
            (_, "task_completed") => {
                self.ended(str_at(params, "/update/task_snapshot/task_id"), will_wake(params));
                vec![]
            }
            (_, "subagent_finished") => {
                self.ended(str_at(params, "/update/subagent_id"), will_wake(params));
                vec![]
            }
            (_, "scheduled_task_fired") => started(str_at(params, "/update/subagent_id"), Some(str_at(params, "/update/task_id").into())),
            (_, "subagent_spawned") => match str_at(params, "/update/parent_prompt_id") {
                "" => vec![],
                parent => {
                    let task = str_at(params, "/update/subagent_id");
                    self.alive(task);
                    self.name(task, str_at(params, "/update/description"), "subagent");
                    started(task, self.turn_task(parent))
                }
            },
            (_, "turn_completed") => {
                let prompt = str_at(params, "/update/prompt_id");
                let Some(task) = self.turn_task(prompt) else { return vec![] };
                self.turns.retain(|(p, _)| p != prompt);
                if !prompt.starts_with("notifications-") {
                    self.gone(&task);
                }
                let text = self.said.iter().position(|(p, _)| p == prompt).map(|i| self.said.remove(i).1).unwrap_or_default();
                vec![Aside::Said { task, text }, Aside::Running(None)]
            }
            _ => vec![],
        }
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod running_tests;
