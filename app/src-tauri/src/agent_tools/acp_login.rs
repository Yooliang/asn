use crate::agent_setup::proc::{EnvSpawner, LoginProc, ReadLine, Spawner};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ASK_ID: u64 = 2;
const NOT_LOGGED_IN: i64 = -32000;

const LINE_MAX: usize = 4 * 1024 * 1024;

pub(crate) fn odd_answer(v: &Value) -> String {
    crate::i18n::text("zh-Hant", "mcode.odd_answer", &[("answer", &v.to_string().chars().take(200).collect::<String>())])
}

pub(crate) fn signed_out(answer: &Value) -> bool {
    answer.pointer("/error/code").and_then(Value::as_i64) == Some(NOT_LOGGED_IN)
}

fn verdict(answer: &Value) -> Result<bool, String> {
    let sessions = answer.pointer("/result/sessions").is_some_and(Value::is_array);
    match (sessions, answer.get("error").is_some()) {
        (true, false) => Ok(true),
        _ if signed_out(answer) => Ok(false),
        _ => Err(odd_answer(answer)),
    }
}

fn answer_in(line: &str, id: u64) -> Option<Value> {
    serde_json::from_str::<Value>(line.trim()).ok().filter(|v| v.get("id").and_then(Value::as_u64) == Some(id) && v.get("method").is_none())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NoAnswer {
    Timeout,
    Other(String),
}

impl NoAnswer {
    pub(crate) fn why(self) -> String {
        match self {
            NoAnswer::Timeout => crate::i18n::text("zh-Hant", "mcode.no_answer", &[]),
            NoAnswer::Other(e) => e,
        }
    }
}

pub(crate) fn ask(spawner: &dyn Spawner, exe: &Path, args: &[&str], (method, params): (&str, Value), timeout: Duration) -> Result<Value, NoAnswer> {
    let until = Instant::now() + timeout;
    let mut p = spawner.spawn(exe, args).map_err(NoAnswer::Other)?;
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": 1, "clientCapabilities": {} } });
    let asked = json!({ "jsonrpc": "2.0", "id": ASK_ID, "method": method, "params": params });
    let sent = p.write_stdin(format!("{hello}\n{asked}\n").as_bytes()).map_err(NoAnswer::Other);
    let answer = sent.and_then(|_| loop {
        match p.read_line(until.saturating_duration_since(Instant::now())) {
            ReadLine::Line(l) => {
                if let Some(v) = answer_in(&l, ASK_ID) {
                    break Ok(v);
                }
            }
            ReadLine::Timeout => break Err(NoAnswer::Timeout),
            ReadLine::Eof => break Err(NoAnswer::Other(crate::i18n::text("zh-Hant", "mcode.quit_early", &[]))),
        }
    });
    p.kill_tree();
    answer
}

pub(crate) fn clean_spawner() -> EnvSpawner {
    let env: Vec<(String, String)> = crate::appimage::vars_os().into_iter().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect();
    EnvSpawner { env: crate::bridge::engines::acp_clean_env(&env, &[]), line_max: LINE_MAX }
}

fn list_in(nowhere: &str) -> (&'static str, Value) {
    ("session/list", json!({ "cwd": nowhere }))
}

struct Page {
    rows: Vec<Value>,
    next: Option<String>,
}

fn page_in(answer: &Value) -> Result<Option<Page>, String> {
    match (answer.pointer("/result/sessions").and_then(Value::as_array), answer.pointer("/error/code").and_then(Value::as_i64)) {
        (Some(rows), None) => Ok(Some(Page { rows: rows.clone(), next: answer.pointer("/result/nextCursor").and_then(Value::as_str).map(String::from) })),
        (_, Some(NOT_LOGGED_IN)) => Ok(None),
        _ => Err(odd_answer(answer)),
    }
}

fn list_request(id: u64, folder: &str, cursor: Option<&str>) -> Value {
    let mut params = json!({ "cwd": folder });
    if let Some(c) = cursor {
        params["cursor"] = json!(c);
    }
    json!({ "jsonrpc": "2.0", "id": id, "method": "session/list", "params": params })
}

fn page_of(p: &mut dyn LoginProc, id: u64, until: Instant) -> Result<Option<Page>, String> {
    loop {
        match p.read_line(until.saturating_duration_since(Instant::now())) {
            ReadLine::Line(l) => {
                if let Some(v) = answer_in(&l, id) {
                    return page_in(&v);
                }
            }
            ReadLine::Timeout => return Err(NoAnswer::Timeout.why()),
            ReadLine::Eof => return Err(crate::i18n::text("zh-Hant", "mcode.quit_early", &[])),
        }
    }
}

fn pages(p: &mut dyn LoginProc, folder: &str, every: bool, until: Instant) -> Result<Option<Vec<Value>>, String> {
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": 1, "clientCapabilities": {} } });
    p.write_stdin(format!("{hello}\n{}\n", list_request(ASK_ID, folder, None)).as_bytes())?;
    let (mut id, mut rows) = (ASK_ID, vec![]);
    loop {
        let Some(page) = page_of(p, id, until)? else { return Ok(None) };
        rows.extend(page.rows);
        let Some(next) = page.next.filter(|_| every) else { return Ok(Some(rows)) };
        id += 1;
        p.write_stdin(format!("{}\n", list_request(id, folder, Some(&next))).as_bytes())?;
    }
}

fn list_talks(spawner: &dyn Spawner, exe: &Path, args: &[&str], folder: &str, every: bool, timeout: Duration) -> Result<Option<Vec<Value>>, String> {
    let until = Instant::now() + timeout;
    let mut p = spawner.spawn(exe, args)?;
    let answer = pages(p.as_mut(), folder, every, until);
    p.kill_tree();
    answer
}

const LIST_TIMEOUT: Duration = Duration::from_secs(30);

pub fn mcode_talks(folder: &str) -> Result<Vec<Value>, String> {
    let exe = super::resolve_binary("mcode").ok_or_else(|| crate::i18n::text("zh-Hant", "mcode.not_found", &[]))?;
    list_talks(&clean_spawner(), &exe, &["acp"], folder, true, LIST_TIMEOUT)?.ok_or_else(|| crate::i18n::text("zh-Hant", "mcode.signed_out", &[]))
}

pub(super) fn logged_in(exe: &Path, args: &[&str], timeout: Duration) -> Option<bool> {
    let nowhere = std::env::temp_dir().join("asn-login-check-no-such-folder").display().to_string();
    let told = ask(&clean_spawner(), exe, args, list_in(&nowhere), timeout).map_err(NoAnswer::why).and_then(|v| verdict(&v));
    told.inspect_err(|e| elog!("[ASN] {} 有沒有登入問不出來（畫面顯示「查不到」）：{e}", exe.display())).ok()
}

const TOLD_TTL: Duration = Duration::from_secs(300);
const NOT_IN_TTL: Duration = Duration::from_secs(30);
const NOT_IN_TTL_MAX: Duration = Duration::from_secs(240);

#[derive(Default)]
struct Told {
    asked: Option<Instant>,
    state: &'static str,
    same: u32,
}

impl Told {
    fn keep(&self) -> Duration {
        if self.state == "in" { TOLD_TTL } else { (NOT_IN_TTL * 2u32.pow(self.same.min(3))).min(NOT_IN_TTL_MAX) }
    }

    fn learn(&mut self, state: &'static str) {
        self.same = if self.state == state { self.same.saturating_add(1) } else { 0 };
        self.state = state;
    }
}

fn last_told(told: &'static Mutex<Told>, now: Instant, ask: fn() -> &'static str, spawn: &dyn Fn(Box<dyn FnOnce() + Send>)) -> &'static str {
    let mut g = told.lock().unwrap_or_else(|e| e.into_inner());
    if g.asked.is_none_or(|at| now.saturating_duration_since(at) >= g.keep()) {
        g.asked = Some(now);
        spawn(Box::new(move || {
            let state = ask();
            told.lock().unwrap_or_else(|e| e.into_inner()).learn(state);
        }));
    }
    g.state
}

pub fn mcode_logged_in(exe: &Path) -> Option<bool> {
    logged_in(exe, &["acp"], super::status::LOGIN_TIMEOUT)
}

pub fn mcode_login_told() -> &'static str {
    static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "", same: 0 });
    last_told(&TOLD, Instant::now(), || super::status::login_for("mcode", false).0, &|job| {
        std::thread::spawn(job);
    })
}

pub fn muse_login_told() -> &'static str {
    static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "", same: 0 });
    last_told(&TOLD, Instant::now(), || super::status::login_for("muse", false).0, &|job| {
        std::thread::spawn(job);
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::rc::Rc;

    fn recorded() -> Value {
        serde_json::from_str(include_str!("../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap()
    }

    struct Fake {
        lines: Vec<String>,
        end: fn() -> ReadLine,
        seen: Rc<RefCell<Vec<String>>>,
    }
    struct FakeProc(VecDeque<String>, fn() -> ReadLine, Rc<RefCell<Vec<String>>>);
    impl LoginProc for FakeProc {
        fn read_line(&mut self, _: Duration) -> ReadLine {
            self.0.pop_front().map_or_else(self.1, ReadLine::Line)
        }
        fn write_stdin(&mut self, d: &[u8]) -> Result<(), String> {
            self.2.borrow_mut().push(String::from_utf8_lossy(d).into_owned());
            Ok(())
        }
        fn wait(&mut self, _: Duration) -> Option<i32> {
            None
        }
        fn kill_tree(&mut self) {
            self.2.borrow_mut().push("收掉".into());
        }
    }
    impl Spawner for Fake {
        fn spawn(&self, _: &Path, args: &[&str]) -> Result<Box<dyn LoginProc>, String> {
            self.seen.borrow_mut().push(args.join(" "));
            Ok(Box::new(FakeProc(self.lines.clone().into(), self.end, self.seen.clone())))
        }
    }

    fn asked(answers: &[&str], end: fn() -> ReadLine) -> (Result<bool, String>, Vec<String>) {
        let r = recorded();
        let mut lines = vec!["啟動中…".to_string(), r["initialize"].to_string()];
        lines.extend(answers.iter().map(|k| r[k].to_string()));
        let seen = Rc::new(RefCell::new(vec![]));
        let got = ask(&Fake { lines, end, seen: seen.clone() }, Path::new("mcode"), &["acp"], list_in("/沒有這個資料夾"), Duration::from_secs(1));
        let seen = seen.borrow().clone();
        (got.map_err(NoAnswer::why).and_then(|v| verdict(&v)), seen)
    }

    fn listed(pages: &[&str], every: bool) -> (Result<Option<Vec<Value>>, String>, Vec<String>) {
        let mut lines = vec![recorded()["initialize"].to_string()];
        lines.extend(pages.iter().map(|p| p.trim().to_string()));
        let seen = Rc::new(RefCell::new(vec![]));
        let got = list_talks(&Fake { lines, end: || ReadLine::Eof, seen: seen.clone() }, Path::new("mcode"), &["acp"], "/p", every, Duration::from_secs(1));
        let seen = seen.borrow().clone();
        (got, seen)
    }

    #[test]
    fn _9237_清單分好幾頁就問到最後一頁_少一頁就當沒問到() {
        let pages = [include_str!("../../tests/fixtures/mcode-acp/0.9.4/session_list_page1.json"), include_str!("../../tests/fixtures/mcode-acp/0.9.4/session_list_page2.json")];
        let count = |p: &str| serde_json::from_str::<Value>(p).unwrap()["result"]["sessions"].as_array().unwrap().len();
        let (all, seen) = listed(&pages, true);
        assert_eq!(all.unwrap().unwrap().len(), count(pages[0]) + count(pages[1]));
        let second: Value = serde_json::from_str(&seen[2]).unwrap();
        assert_eq!((&second["id"], &second["params"]["cwd"]), (&json!(3), &json!("/p")));
        assert!(pages[0].contains(second["params"]["cursor"].as_str().unwrap()), "{second}");
        assert!(listed(&pages[..1], true).0.is_err(), "第二頁沒等到，不能拿第一頁當全部");
        assert_eq!(listed(&pages, false).0.unwrap().unwrap().len(), count(pages[0]), "只查登入的那一條不用翻頁");
    }

    #[test]
    fn mcode_登入了沒_1918_照它自己的回答分三種_看不出來不猜() {
        assert_eq!(asked(&["session_list_logged_in"], || ReadLine::Eof).0, Ok(true));
        assert_eq!(asked(&["session_list_logged_out"], || ReadLine::Eof).0, Ok(false));
        assert!(asked(&["session_list_odd"], || ReadLine::Eof).0.unwrap_err().contains("看不懂"), "別的錯誤不能當成沒登入");
        assert!(asked(&[], || ReadLine::Timeout).0.is_err(), "等不到不能當成沒登入");
        assert!(asked(&[], || ReadLine::Eof).0.is_err());
    }

    #[test]
    fn mcode_登入了沒_1918_只問清單_不開新對話_問完收掉() {
        let (_, seen) = asked(&["session_list_logged_in"], || ReadLine::Eof);
        assert_eq!((seen[0].as_str(), seen.last().unwrap().as_str(), seen.len()), ("acp", "收掉", 3));
        let methods: Vec<String> = seen[1].lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].as_str().unwrap().to_string()).collect();
        assert_eq!(methods, ["initialize", "session/list"], "session/new 會在使用者的清單多一段空對話");
        assert!(seen[1].contains("沒有這個資料夾"), "指定空的資料夾，回答才不會長到被截斷");
    }

    #[test]
    fn mcode_登入了沒_1918_報名單不等它問完_隔五分鐘才再問() {
        static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "", same: 0 });
        let jobs: RefCell<Vec<Box<dyn FnOnce() + Send>>> = RefCell::new(vec![]);
        let at = |now: Instant| last_told(&TOLD, now, || "out", &|j| jobs.borrow_mut().push(j));
        let t = Instant::now();
        assert_eq!((at(t), at(t + Duration::from_secs(29)), jobs.borrow().len()), ("", "", 1), "還沒問到就先不說，也不重複問");
        jobs.borrow_mut().pop().unwrap()();
        assert_eq!((at(t + Duration::from_secs(29)), jobs.borrow().len()), ("out", 0));
        assert_eq!((at(t + NOT_IN_TTL), jobs.borrow().len()), ("out", 1), "沒登入的快一點再問，再問的時候先給上次的答案");
        TOLD.lock().unwrap().state = "in";
        assert_eq!((at(t + NOT_IN_TTL * 3), jobs.borrow().len()), ("in", 1), "登入了就久一點再問");
    }

    #[test]
    fn mcode_登入了沒_1918_一直沒登入就越問越久_最久四分鐘_狀態一變從頭算() {
        let mut told = Told::default();
        let keeps: Vec<u64> = std::iter::repeat_with(|| { told.learn("out"); told.keep().as_secs() }).take(6).collect();
        assert_eq!(keeps, [30, 60, 120, 240, 240, 240], "別台按「去登入」等五分鐘，四分鐘內一定會再問一次");
        told.learn("in");
        assert_eq!(told.keep(), TOLD_TTL);
        told.learn("out");
        assert_eq!(told.keep(), NOT_IN_TTL);
    }
}
