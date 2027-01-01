use crate::agent_setup::proc::{EnvSpawner, LongLines, ReadLine, Spawner};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ASK_ID: u64 = 2;
const NOT_LOGGED_IN: i64 = -32000;

type Talks = Option<Vec<Value>>;

fn verdict(line: &str) -> Option<Result<Talks, String>> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if v.get("id").and_then(Value::as_u64) != Some(ASK_ID) || v.get("method").is_some() {
        return None;
    }
    Some(match (v.pointer("/result/sessions").and_then(Value::as_array), v.pointer("/error/code").and_then(Value::as_i64)) {
        (Some(rows), None) => Ok(Some(rows.clone())),
        (_, Some(NOT_LOGGED_IN)) => Ok(None),
        _ => Err(crate::i18n::text("zh-Hant", "mcode.odd_answer", &[("answer", &line.chars().take(200).collect::<String>())])),
    })
}

fn ask(spawner: &dyn Spawner, exe: &Path, args: &[&str], folder: &str, timeout: Duration) -> Result<Talks, String> {
    let until = Instant::now() + timeout;
    let mut p = spawner.spawn(exe, args)?;
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": 1, "clientCapabilities": {} } });
    let list = json!({ "jsonrpc": "2.0", "id": ASK_ID, "method": "session/list", "params": { "cwd": folder } });
    let sent = p.write_stdin(format!("{hello}\n{list}\n").as_bytes());
    let answer = sent.and_then(|_| loop {
        match p.read_line(until.saturating_duration_since(Instant::now())) {
            ReadLine::Line(l) => {
                if let Some(v) = verdict(&l) {
                    break v;
                }
            }
            ReadLine::Timeout => break Err(crate::i18n::text("zh-Hant", "mcode.no_answer", &[])),
            ReadLine::Eof => break Err(crate::i18n::text("zh-Hant", "mcode.quit_early", &[])),
        }
    });
    p.kill_tree();
    answer
}

fn clean_spawner() -> EnvSpawner {
    let env: Vec<(String, String)> = crate::appimage::vars_os().into_iter().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect();
    EnvSpawner { env: crate::bridge::engines::acp_clean_env(&env, &[]) }
}

const LIST_TIMEOUT: Duration = Duration::from_secs(30);

pub fn mcode_talks(folder: &str) -> Result<Vec<Value>, String> {
    let exe = super::resolve_binary("mcode").ok_or_else(|| crate::i18n::text("zh-Hant", "mcode.not_found", &[]))?;
    ask(&LongLines(clean_spawner()), &exe, &["acp"], folder, LIST_TIMEOUT)?.ok_or_else(|| crate::i18n::text("zh-Hant", "mcode.signed_out", &[]))
}

pub(super) fn logged_in(exe: &Path, args: &[&str], timeout: Duration) -> Option<bool> {
    let nowhere = std::env::temp_dir().join("asn-login-check-no-such-folder").display().to_string();
    match ask(&clean_spawner(), exe, args, &nowhere, timeout) {
        Ok(v) => Some(v.is_some()),
        Err(e) => {
            elog!("[ASN] {} 有沒有登入問不出來（畫面顯示「查不到」）：{e}", exe.display());
            None
        }
    }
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
    use crate::agent_setup::proc::LoginProc;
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
        let got = ask(&Fake { lines, end, seen: seen.clone() }, Path::new("mcode"), &["acp"], "/沒有這個資料夾", Duration::from_secs(1));
        let seen = seen.borrow().clone();
        (got.map(|talks| talks.is_some()), seen)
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
    fn _9237_問清單_登入了拿得到每一段_沒登入回沒有() {
        let listed: Value = serde_json::from_str(include_str!("../../tests/fixtures/mcode-acp/0.9.4/session_list.json")).unwrap();
        assert_eq!(verdict(&listed.to_string()), Some(Ok(listed["result"]["sessions"].as_array().cloned())));
        assert_eq!(verdict(&recorded()["session_list_logged_out"].to_string()), Some(Ok(None)));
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
