use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub struct Question {
    pub words: String,
    pub options: Vec<(String, String)>,
    pub many: bool,
}

fn line(v: &Value) -> String {
    crate::bridge::mail::head_name(v.as_str().unwrap_or(""))
}

const KEEP: usize = 8;

#[derive(Default)]
pub struct Asking(Vec<Vec<Question>>);

impl Asking {
    pub fn note(&mut self, update: &Value) {
        let Some(all) = of_tool(update).filter(|_| update["status"] == "in_progress") else { return };
        if self.0.len() >= KEEP {
            self.0.remove(0);
        }
        self.0.push(all);
    }

    pub fn take(&mut self, request: &Value) -> Vec<Question> {
        let title = line(&request["toolCall"]["title"]);
        let at = self.0.iter().position(|all| all.iter().any(|q| q.words.lines().next() == Some(title.as_str())));
        at.map(|i| self.0.remove(i)).unwrap_or_else(|| of_request(request))
    }
}

fn of_tool(update: &Value) -> Option<Vec<Question>> {
    let steps = update.pointer("/rawInput/steps")?.as_array()?;
    let read = |s: &Value| {
        let words = [line(&s["question"]), line(&s["description"])].into_iter().filter(|w| !w.is_empty()).collect::<Vec<_>>().join("\n");
        let options = s["options"].as_array().into_iter().flatten().map(|o| (line(&o["label"]), line(&o["description"]))).filter(|(l, _)| !l.is_empty()).collect();
        Question { words, options, many: s["selectionMode"] == "multiple" }
    };
    let all: Vec<Question> = steps.iter().map(read).filter(|q| !q.words.is_empty()).collect();
    (!all.is_empty()).then_some(all)
}

pub fn is_question(params: &Value) -> bool {
    let options = params["options"].as_array();
    options.into_iter().flatten().any(|o| o["optionId"].as_str().is_some_and(|id| id.starts_with("questionnaire:")))
}

fn of_request(params: &Value) -> Vec<Question> {
    let picks = params["options"].as_array().into_iter().flatten().filter(|o| o["kind"].as_str().is_some_and(|k| k.starts_with("allow")));
    let options = picks.map(|o| (line(&o["name"]), String::new())).filter(|(l, _)| !l.is_empty()).collect();
    vec![Question { words: line(&params["toolCall"]["title"]), options, many: false }]
}

#[cfg(test)]
#[path = "asked_back_tests.rs"]
mod tests;
