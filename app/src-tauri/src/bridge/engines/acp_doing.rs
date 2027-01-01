mod plain;

use super::acp_config::WorkerKey;
use super::acp_policy::is_registered_agy_tool;
use crate::heartbeat::now_ms;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::partner::record::Engine;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

const RUNS_KEPT: usize = 20;
const STEPS_KEPT: usize = 60;
const FILE_CHARS: usize = 60;
const NOTE_CHARS: usize = 160;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Read,
    Look,
    Edit,
    Drop,
    Run,
    Web,
    Tool,
    Hidden,
}

impl Kind {
    fn has_file(self) -> bool {
        matches!(self, Kind::Read | Kind::Look | Kind::Edit | Kind::Drop)
    }

    fn code(self) -> &'static str {
        match self {
            Kind::Read => "read",
            Kind::Look => "look",
            Kind::Edit => "edit",
            Kind::Drop => "drop",
            Kind::Run => "run",
            Kind::Web => "web",
            Kind::Tool | Kind::Hidden => "tool",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Doing,
    Done,
    Failed,
}

impl How {
    fn code(self) -> &'static str {
        match self {
            How::Doing => "doing",
            How::Done => "done",
            How::Failed => "failed",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub key: String,
    pub kind: Option<Kind>,
    pub file: String,
    pub note: String,
    pub how: Option<How>,
}

fn text<'a>(v: &'a Value, at: &str) -> &'a str {
    v.pointer(at).and_then(Value::as_str).unwrap_or("")
}

fn file_of(locations: Option<&Value>, params: Option<&Value>) -> String {
    let named = |key: &str| {
        let key = key.to_lowercase();
        ["path", "file", "filename", "directory", "dir", "folder"].iter().any(|w| key.ends_with(w))
    };
    let told = locations.and_then(Value::as_array).into_iter().flatten().filter_map(|l| l.get("path").and_then(Value::as_str));
    let given = params.and_then(Value::as_object).into_iter().flatten().filter(|(k, _)| named(k)).filter_map(|(_, v)| v.as_str());
    told.chain(given).map(|p| plain::name(p, FILE_CHARS)).find(|n| !n.is_empty()).unwrap_or_default()
}

fn note_of(kind: Kind, params: Option<&Value>) -> String {
    let wanted: &[&str] = match kind {
        Kind::Run => &["commandline", "command"],
        Kind::Web => &["query", "searchquery", "search_query", "url"],
        Kind::Look => &["pattern", "query", "regex"],
        _ => return String::new(),
    };
    let Some(all) = params.and_then(Value::as_object) else { return String::new() };
    for want in wanted {
        let Some(found) = all.iter().find(|(k, _)| k.to_lowercase() == *want).map(|(_, v)| v) else { continue };
        let said = match (kind, found) {
            (Kind::Run, Value::String(line)) => plain::command(line, NOTE_CHARS),
            (Kind::Run, Value::Array(words)) => plain::command_words(&words.iter().filter_map(Value::as_str).collect::<Vec<_>>(), NOTE_CHARS),
            (_, Value::String(url)) if *want == "url" => plain::site(url),
            (_, Value::String(asked)) => plain::query(asked, NOTE_CHARS),
            _ => continue,
        };
        if !said.is_empty() {
            return said;
        }
    }
    String::new()
}

fn kind_of_agy(tool: &str) -> Kind {
    if !is_registered_agy_tool(tool) {
        return Kind::Tool;
    }
    match tool.to_lowercase().as_str() {
        "list_dir" | "find_by_name" | "grep_search" | "list_resources" => Kind::Look,
        "delete_knowledge" => Kind::Drop,
        "command_status" => Kind::Hidden,
        "run_command" | "send_command_input" | "notebook_execution" => Kind::Run,
        "search_web" | "read_url_content" | "open_browser_url" | "read_browser_page" => Kind::Web,
        n => match super::acp_policy::category_of_agy_tool(n) {
            "read" => Kind::Read,
            "write" => Kind::Edit,
            "internal" => Kind::Hidden,
            _ => Kind::Tool,
        },
    }
}

pub fn of_agy(step: &Value) -> Seen {
    let tool = text(step, "/tool_name");
    let params = step.pointer("/tool_info/parameters");
    let kind = kind_of_agy(tool);
    let names_file = kind.has_file();
    let file = if names_file { file_of(None, params) } else { String::new() };
    let how = match text(step, "/state") {
        "DONE" => How::Done,
        "ERROR" => How::Failed,
        _ => How::Doing,
    };
    let index = step.get("step_index").map(Value::to_string).unwrap_or_default();
    Seen { key: format!("{}/{index}", text(step, "/conversation_id")), kind: Some(kind), file, note: note_of(kind, params), how: Some(how) }
}

fn kind_of_acp(kind: &str, tool: &str) -> Kind {
    if tool.contains("todo") || tool.contains("plan_mode") {
        return Kind::Hidden;
    }
    match kind {
        "think" | "switch_mode" => Kind::Hidden,
        _ if tool.contains("web_") => Kind::Web,
        "read" => Kind::Read,
        "search" => Kind::Look,
        "edit" | "move" => Kind::Edit,
        "delete" => Kind::Drop,
        "execute" if tool.contains("subagent") || tool.starts_with("scheduler_") => Kind::Tool,
        "execute" => Kind::Run,
        "fetch" => Kind::Web,
        _ => Kind::Tool,
    }
}

pub fn of_acp(update: &Value) -> Option<Seen> {
    let fresh = match text(update, "/sessionUpdate") {
        "tool_call" => true,
        "tool_call_update" => false,
        _ => return None,
    };
    let key = text(update, "/toolCallId");
    if key.is_empty() {
        return None;
    }
    let tool = text(update, "/_meta/x.ai~1tool/name").to_lowercase();
    let told = update.get("kind").and_then(Value::as_str);
    let kind = match told {
        Some(k) => Some(kind_of_acp(&k.to_lowercase(), &tool)),
        None if fresh => Some(kind_of_acp("", &tool)),
        None => None,
    };
    let params = update.get("rawInput");
    let names_file = kind.is_none_or(Kind::has_file);
    let file = if names_file { file_of(update.get("locations"), params) } else { String::new() };
    let how = match text(update, "/status") {
        "completed" => Some(How::Done),
        "failed" => Some(How::Failed),
        "pending" | "in_progress" => Some(How::Doing),
        _ => None,
    };
    Some(Seen { key: key.into(), kind, file, note: kind.map(|k| note_of(k, params)).unwrap_or_default(), how })
}

struct Step {
    key: String,
    kind: Kind,
    file: String,
    note: String,
    how: How,
}

struct Run {
    mail: String,
    began: u64,
    ended: Option<u64>,
    moved: u64,
    dropped: usize,
    untold: bool,
    steps: VecDeque<Step>,
}

impl Run {
    fn take(&mut self, seen: Seen, now: u64) {
        self.untold = true;
        let hidden = match self.steps.iter_mut().find(|s| s.key == seen.key) {
            Some(s) => {
                s.kind = seen.kind.filter(|_| s.kind != Kind::Hidden).unwrap_or(s.kind);
                s.how = seen.how.unwrap_or(s.how);
                if !seen.file.is_empty() {
                    s.file = seen.file;
                }
                if !seen.note.is_empty() {
                    s.note = seen.note;
                }
                s.kind == Kind::Hidden
            }
            None => {
                let kind = seen.kind.unwrap_or(Kind::Tool);
                self.steps.push_back(Step { key: seen.key, kind, file: seen.file, note: seen.note, how: seen.how.unwrap_or(How::Doing) });
                kind == Kind::Hidden
            }
        };
        while self.steps.len() > STEPS_KEPT {
            self.dropped += usize::from(self.steps.pop_front().is_some_and(|s| s.kind != Kind::Hidden));
        }
        if !hidden {
            self.moved = now;
        }
    }

    fn close(&mut self, well: bool, now: u64) {
        self.ended = Some(now);
        self.untold = true;
        for s in self.steps.iter_mut().filter(|s| s.how == How::Doing) {
            s.how = if well { How::Done } else { How::Failed };
        }
    }

    fn told(&self, now: u64) -> Value {
        let steps: Vec<Value> = self.steps.iter().filter(|s| s.kind != Kind::Hidden).map(|s| json!({ "k": s.kind.code(), "f": if s.kind.has_file() { s.file.as_str() } else { "" }, "d": s.note, "s": s.how.code() })).collect();
        json!({
            "mail": self.mail,
            "age": now.saturating_sub(self.began),
            "idle": now.saturating_sub(self.moved),
            "took": self.ended.map(|e| e.saturating_sub(self.began)),
            "n": self.dropped + steps.len(),
            "steps": steps,
        })
    }
}

#[derive(Default)]
struct Book {
    runs: HashMap<WorkerKey, VecDeque<Run>>,
    changed: HashSet<WorkerKey>,
}

#[derive(Default)]
pub struct Board {
    book: Mutex<Book>,
    bell: tokio::sync::Notify,
}

pub struct Turn {
    board: Arc<Board>,
    worker: Option<WorkerKey>,
}

impl Turn {
    pub fn over(mut self, well: bool) {
        self.close(well);
    }

    fn close(&mut self, well: bool) {
        if let Some(worker) = self.worker.take() {
            self.board.end(&worker, well, now_ms());
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.close(false);
    }
}

impl Board {
    fn book(&self) -> MutexGuard<'_, Book> {
        self.book.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn touch(&self, mut book: MutexGuard<'_, Book>, worker: &WorkerKey) {
        book.changed.insert(worker.clone());
        drop(book);
        self.bell.notify_one();
    }

    pub fn turn(self: &Arc<Self>, worker: Option<WorkerKey>, mail: &str) -> Turn {
        if let Some(w) = &worker {
            self.begin(w, mail, now_ms());
        }
        Turn { board: self.clone(), worker }
    }

    fn begin(&self, worker: &WorkerKey, mail: &str, now: u64) {
        let mut book = self.book();
        let runs = book.runs.entry(worker.clone()).or_default();
        runs.push_back(Run { mail: mail.into(), began: now, ended: None, moved: now, dropped: 0, untold: true, steps: VecDeque::new() });
        while runs.len() > RUNS_KEPT {
            runs.pop_front();
        }
        self.touch(book, worker);
    }

    pub fn step(&self, worker: &WorkerKey, seen: Seen) {
        self.step_at(worker, seen, now_ms());
    }

    fn step_at(&self, worker: &WorkerKey, seen: Seen, now: u64) {
        let mut book = self.book();
        let Some(run) = book.runs.get_mut(worker).and_then(|r| r.back_mut()).filter(|r| r.ended.is_none()) else { return };
        run.take(seen, now);
        self.touch(book, worker);
    }

    fn end(&self, worker: &WorkerKey, well: bool, now: u64) {
        let mut book = self.book();
        let Some(run) = book.runs.get_mut(worker).and_then(|r| r.back_mut()).filter(|r| r.ended.is_none()) else { return };
        run.close(well, now);
        self.touch(book, worker);
    }

    pub fn told(&self, worker: &WorkerKey) -> Vec<Value> {
        self.told_at(worker, now_ms())
    }

    fn told_at(&self, worker: &WorkerKey, now: u64) -> Vec<Value> {
        self.book().runs.get(worker).into_iter().flatten().map(|r| r.told(now)).collect()
    }

    pub fn news(&self, worker: &WorkerKey) -> Vec<Value> {
        let now = now_ms();
        self.book().runs.get_mut(worker).into_iter().flatten().filter_map(|r| std::mem::take(&mut r.untold).then(|| r.told(now))).collect()
    }

    pub async fn changed(&self) -> Vec<WorkerKey> {
        loop {
            self.bell.notified().await;
            let who: Vec<WorkerKey> = self.book().changed.drain().collect();
            if !who.is_empty() {
                return who;
            }
        }
    }
}

pub fn board() -> &'static Arc<Board> {
    static BOARD: OnceLock<Arc<Board>> = OnceLock::new();
    BOARD.get_or_init(Arc::default)
}

fn acp() -> Engine {
    Engine("acp".into())
}

pub fn runs_of(board: &Board, directory: &PartnerDirectory, who: &PartnerId) -> Vec<Value> {
    let mut runs: Vec<Value> = directory.worker_ids(who, &acp()).iter().filter_map(|w| WorkerKey::new(w)).flat_map(|w| board.told(&w)).collect();
    runs.sort_by_key(|r| std::cmp::Reverse(r["age"].as_u64()));
    runs
}

pub fn news_of(board: &Board, directory: &PartnerDirectory, worker: &WorkerKey) -> Option<Value> {
    let who = directory.by_worker(&acp(), worker.as_str())?;
    let runs = board.news(worker);
    (!runs.is_empty()).then(|| json!({ "partner_id": who.to_string(), "runs": runs }))
}

pub mod share;
#[cfg(test)]
mod tests;
