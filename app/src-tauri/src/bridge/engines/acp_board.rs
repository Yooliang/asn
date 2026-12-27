use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub struct Live {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub timed: bool,
    telling: bool,
}

const NAME_MAX: usize = 60;
const FIRED_MAX: usize = 50;

#[derive(Default)]
pub struct Board {
    live: Vec<Live>,
    fired: Vec<String>,
}

fn text(v: &Value, p: &str) -> String {
    v.pointer(p).and_then(Value::as_str).unwrap_or("").to_string()
}

fn one_line(s: &str) -> String {
    let plain: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).collect();
    crate::text_clip::clip_chars(&plain, NAME_MAX)
}

impl Board {
    pub fn list(&self) -> Vec<Live> {
        self.live.clone()
    }

    pub fn take(&mut self) -> Vec<Live> {
        std::mem::take(&mut self.live)
    }

    fn put(&mut self, id: String, said: &str, kind: &str) {
        if id.is_empty() || self.live.iter().any(|l| l.id == id) {
            return;
        }
        let timed = self.fired.contains(&id);
        self.live.push(Live { id, name: one_line(said), kind: kind.into(), timed, telling: false });
    }

    fn done(&mut self, id: &str, will_wake: bool) {
        if will_wake {
            self.live.iter_mut().filter(|l| l.id == id).for_each(|l| l.telling = true);
        } else {
            self.live.retain(|l| l.id != id);
        }
    }

    pub fn children(&mut self, told: &Value) -> bool {
        let Some(members) = told.pointer("/snapshot/members").and_then(Value::as_array) else { return false };
        let ids = |live: &[Live]| live.iter().map(|l| l.id.clone()).collect::<Vec<_>>();
        let before = ids(&self.live);
        let running: Vec<&Value> = members.iter().filter(|m| ["running", "waiting"].iter().any(|s| text(m, "/status").starts_with(s))).collect();
        self.live.retain(|l| running.iter().any(|m| text(m, "/sessionId") == l.id));
        for m in running {
            self.put(text(m, "/sessionId"), &text(m, "/task"), "subagent");
        }
        ids(&self.live) != before
    }

    pub fn note(&mut self, params: &Value) -> bool {
        let before = self.live.len();
        let will_wake = params.pointer("/update/will_wake").and_then(Value::as_bool) == Some(true);
        match text(params, "/update/sessionUpdate").as_str() {
            "background_tasks" => {
                let tasks = params.pointer("/update/tasks").and_then(Value::as_array).cloned().unwrap_or_default();
                let running: Vec<&Value> = tasks.iter().filter(|t| text(t, "/status") == "running").collect();
                self.live.retain(|l| l.telling || l.kind == "subagent" || running.iter().any(|t| text(t, "/task_id") == l.id));
                for t in running {
                    self.put(text(t, "/task_id"), &text(t, "/description"), &text(t, "/kind"));
                }
            }
            "task_completed" => self.done(&text(params, "/update/task_snapshot/task_id"), will_wake),
            "scheduled_task_fired" => {
                if self.fired.len() >= FIRED_MAX {
                    self.fired.remove(0);
                }
                self.fired.push(text(params, "/update/subagent_id"));
            }
            "subagent_spawned" => self.put(text(params, "/update/subagent_id"), &text(params, "/update/description"), "subagent"),
            "subagent_finished" => self.done(&text(params, "/update/subagent_id"), will_wake),
            "turn_completed" => {
                let turn = text(params, "/update/prompt_id");
                self.live.retain(|l| !l.telling || !turn.ends_with(&format!("-completed-{}", l.id)));
            }
            _ => {}
        }
        self.live.len() != before
    }
}

#[cfg(test)]
mod tests;
