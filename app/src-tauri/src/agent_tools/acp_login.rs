use super::models::{Code, ModelEntry, Vendor, VendorModels};
use crate::agent_setup::proc::{EnvSpawner, ReadLine, Spawner};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ASK_ID: u64 = 2;
const NOT_LOGGED_IN: i64 = -32000;
const LINE_MAX: usize = 4 * 1024 * 1024;

fn odd_answer(v: &Value) -> String {
    crate::i18n::text("zh-Hant", "mcode.odd_answer", &[("answer", &v.to_string().chars().take(200).collect::<String>())])
}

fn verdict(v: &Value) -> Result<bool, String> {
    match (v.pointer("/result/sessions").is_some_and(Value::is_array), v.pointer("/error/code").and_then(Value::as_i64)) {
        (true, None) => Ok(true),
        (_, Some(NOT_LOGGED_IN)) => Ok(false),
        _ => Err(odd_answer(v)),
    }
}

fn answer_in(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line.trim()).ok().filter(|v| v.get("id").and_then(Value::as_u64) == Some(ASK_ID) && v.get("method").is_none())
}

#[derive(Debug)]
enum NoAnswer {
    Timeout,
    Other(String),
}

fn ask(spawner: &dyn Spawner, exe: &Path, args: &[&str], (method, params): (&str, Value), timeout: Duration) -> Result<Value, NoAnswer> {
    let until = Instant::now() + timeout;
    let mut p = spawner.spawn(exe, args).map_err(NoAnswer::Other)?;
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": 1, "clientCapabilities": {} } });
    let asked = json!({ "jsonrpc": "2.0", "id": ASK_ID, "method": method, "params": params });
    let sent = p.write_stdin(format!("{hello}\n{asked}\n").as_bytes()).map_err(NoAnswer::Other);
    let answer = sent.and_then(|_| loop {
        match p.read_line(until.saturating_duration_since(Instant::now())) {
            ReadLine::Line(l) => {
                if let Some(v) = answer_in(&l) {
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

fn clean_spawner() -> EnvSpawner {
    let env: Vec<(String, String)> = crate::appimage::vars_os().into_iter().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect();
    EnvSpawner { env: crate::bridge::engines::acp_clean_env(&env, &[]), line_max: LINE_MAX }
}

fn list_in(nowhere: &str) -> (&'static str, Value) {
    ("session/list", json!({ "cwd": nowhere }))
}

pub(super) fn logged_in(exe: &Path, args: &[&str], timeout: Duration) -> Option<bool> {
    let nowhere = std::env::temp_dir().join("asn-login-check-no-such-folder").display().to_string();
    let told = match ask(&clean_spawner(), exe, args, list_in(&nowhere), timeout) {
        Ok(v) => verdict(&v),
        Err(NoAnswer::Timeout) => Err(crate::i18n::text("zh-Hant", "mcode.no_answer", &[])),
        Err(NoAnswer::Other(e)) => Err(e),
    };
    note(match &told { Ok(true) => "in", Ok(false) => "out", Err(_) => "unknown" });
    told.inspect_err(|e| elog!("[ASN] {} 有沒有登入問不出來（畫面顯示「查不到」）：{e}", exe.display())).ok()
}

pub(super) fn models_from(answer: &Value) -> VendorModels {
    let v = Vendor::Minimax;
    if answer.pointer("/error/code").and_then(Value::as_i64) == Some(NOT_LOGGED_IN) {
        return VendorModels::unavailable(v, Code::NotLoggedIn, crate::i18n::text("zh-Hant", "mcode.signed_out", &[]));
    }
    let listed = answer.get("result").map(crate::bridge::engines::acp::listed_models).unwrap_or_default();
    if listed.is_empty() {
        return VendorModels::error(v, Code::ParseFailed, odd_answer(answer));
    }
    VendorModels::listed(v, listed.into_iter().map(|id| ModelEntry { name: id.clone(), id }).collect())
}

fn models_asked(spawner: &dyn Spawner, exe: &Path, args: &[&str], cwd: &Path, timeout: Duration) -> VendorModels {
    let open = ("session/new", json!({ "cwd": cwd.display().to_string(), "mcpServers": [] }));
    match ask(spawner, exe, args, open, timeout) {
        Ok(v) => models_from(&v),
        Err(NoAnswer::Timeout) => VendorModels::error(Vendor::Minimax, Code::Timeout, crate::i18n::text("zh-Hant", "mcode.no_answer", &[])),
        Err(NoAnswer::Other(e)) => VendorModels::error(Vendor::Minimax, Code::SpawnFailed, e),
    }
}

pub(super) fn mcode_models(timeout: Duration, asked_by_user: bool) -> VendorModels {
    match super::resolve_binary("mcode") {
        Some(_) if !asked_by_user && known_out(&TOLD, Instant::now()) => VendorModels::unavailable(Vendor::Minimax, Code::NotLoggedIn, crate::i18n::text("zh-Hant", "mcode.signed_out_before", &[])),
        Some(exe) => models_asked(&clean_spawner(), &exe, &["acp"], &std::env::temp_dir(), timeout),
        None => VendorModels::unavailable(Vendor::Minimax, Code::NotInstalled, crate::i18n::text("zh-Hant", "mcode.missing", &[])),
    }
}

const TOLD_TTL: Duration = Duration::from_secs(1800);
const NOT_IN_TTL: Duration = Duration::from_secs(600);
static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "" });

#[derive(Default)]
struct Told {
    asked: Option<Instant>,
    state: &'static str,
}

fn note(state: &'static str) {
    *TOLD.lock().unwrap_or_else(|e| e.into_inner()) = Told { asked: Some(Instant::now()), state };
}

fn known_out(told: &Mutex<Told>, now: Instant) -> bool {
    let g = told.lock().unwrap_or_else(|e| e.into_inner());
    g.state == "out" && g.asked.is_some_and(|at| now.saturating_duration_since(at) < NOT_IN_TTL)
}

fn last_told(told: &'static Mutex<Told>, now: Instant, ask: fn() -> &'static str, spawn: &dyn Fn(Box<dyn FnOnce() + Send>)) -> &'static str {
    let mut g = told.lock().unwrap_or_else(|e| e.into_inner());
    let keep = if g.state == "in" { TOLD_TTL } else { NOT_IN_TTL };
    if g.asked.is_none_or(|at| now.saturating_duration_since(at) >= keep) {
        g.asked = Some(now);
        spawn(Box::new(move || {
            let state = ask();
            told.lock().unwrap_or_else(|e| e.into_inner()).state = state;
        }));
    }
    g.state
}

pub fn mcode_login_told() -> &'static str {
    last_told(&TOLD, Instant::now(), || super::status::login_for("mcode", false).0, &|job| {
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
        let (seen, got) = with(answers, end, |f| ask(f, Path::new("mcode"), &["acp"], list_in("/沒有這個資料夾"), Duration::from_secs(1)));
        (got.map_err(|e| format!("{e:?}")).and_then(|v| verdict(&v)), seen)
    }

    fn with<T>(answers: &[&str], end: fn() -> ReadLine, run: impl FnOnce(&Fake) -> T) -> (Vec<String>, T) {
        let r = recorded();
        let mut lines = vec!["啟動中…".to_string(), r["initialize"].to_string()];
        lines.extend(answers.iter().map(|k| match k.strip_suffix("_as_2") {
            Some(k) => {
                let mut told = r[k].clone();
                told["id"] = json!(ASK_ID);
                told.to_string()
            }
            None => r[k].to_string(),
        }));
        let seen = Rc::new(RefCell::new(vec![]));
        let got = run(&Fake { lines, end, seen: seen.clone() });
        let seen = seen.borrow().clone();
        (seen, got)
    }

    #[test]
    fn mcode_登入了沒_1917_照它自己的回答分三種_看不出來不猜() {
        assert_eq!(asked(&["session_list_logged_in"], || ReadLine::Eof).0, Ok(true));
        assert_eq!(asked(&["session_list_logged_out"], || ReadLine::Eof).0, Ok(false));
        assert!(asked(&["session_list_odd"], || ReadLine::Eof).0.unwrap_err().contains("看不懂"), "別的錯誤不能當成沒登入");
        assert!(asked(&[], || ReadLine::Timeout).0.is_err(), "等不到不能當成沒登入");
        assert!(asked(&[], || ReadLine::Eof).0.is_err());
    }

    #[test]
    fn mcode_登入了沒_1917_只問清單_不開新對話_問完收掉() {
        let (_, seen) = asked(&["session_list_logged_in"], || ReadLine::Eof);
        assert_eq!((seen[0].as_str(), seen.last().unwrap().as_str(), seen.len()), ("acp", "收掉", 3));
        let methods: Vec<String> = seen[1].lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].as_str().unwrap().to_string()).collect();
        assert_eq!(methods, ["initialize", "session/list"], "問登入不用開對話");
        assert!(seen[1].contains("沒有這個資料夾"), "指定空的資料夾，回答才不會長到被截斷");
    }

    #[test]
    fn mcode_型號清單_1917_開一段不送話的對話問出來_問完收掉_代號跟換型號用的同一套() {
        let of = |answers: &[&str], end| with(answers, end, |f| models_asked(f, Path::new("mcode"), &["acp"], Path::new("/tmp"), Duration::from_secs(1)));
        let (seen, got) = of(&["session_new_as_2"], || ReadLine::Eof);
        assert_eq!((got.vendor.as_str(), got.code), ("minimax", Some(Code::Ok)));
        assert_eq!(got.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["MiniMax-M4", "MiniMax-M3-none-thinking", "MiniMax-M3-thinking", "MiniMax-M3.1-Flash", "fake-1"]);
        let methods: Vec<String> = seen[1].lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].as_str().unwrap().to_string()).collect();
        assert_eq!((methods, seen.last().unwrap().as_str()), (vec!["initialize".to_string(), "session/new".into()], "收掉"), "不送話，它就不會留下紀錄");
        assert_eq!(of(&["session_new_logged_out_as_2"], || ReadLine::Eof).1.code, Some(Code::NotLoggedIn));
        assert_eq!(of(&["session_list_odd"], || ReadLine::Eof).1.code, Some(Code::ParseFailed));
        assert_eq!(of(&[], || ReadLine::Timeout).1.code, Some(Code::Timeout));
        assert_eq!(of(&[], || ReadLine::Eof).1.code, Some(Code::SpawnFailed));
    }

    #[test]
    fn mcode_型號清單_1917_真的開程式來問_回答超過四千字也讀得完() {
        let fake = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-mcode.mjs").display().to_string();
        let got = models_asked(&clean_spawner(), Path::new("node"), &[&fake, "acp"], &std::env::temp_dir(), Duration::from_secs(20));
        assert!(recorded()["session_new"].to_string().len() > 4096, "樣本要夠長才測得到");
        assert_eq!((got.code, got.models.len()), (Some(Code::Ok), 5), "{:?}", got.reason);
    }

    #[test]
    fn mcode_登入了沒_1917_報名單不等它問完_隔五分鐘才再問() {
        static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "" });
        let jobs: RefCell<Vec<Box<dyn FnOnce() + Send>>> = RefCell::new(vec![]);
        let at = |now: Instant| last_told(&TOLD, now, || "out", &|j| jobs.borrow_mut().push(j));
        let t = Instant::now();
        assert_eq!((at(t), at(t + Duration::from_secs(29)), jobs.borrow().len()), ("", "", 1), "還沒問到就先不說，也不重複問");
        jobs.borrow_mut().pop().unwrap()();
        assert_eq!((at(t + Duration::from_secs(29)), jobs.borrow().len()), ("out", 0));
        assert!(known_out(&TOLD, t + Duration::from_secs(60)) && !known_out(&TOLD, t + NOT_IN_TTL), "剛問過沒登入，型號清單就不再開一次程式去問");
        assert_eq!((at(t + Duration::from_secs(120)), jobs.borrow().len()), ("out", 0), "名單每分鐘報一次，不能每次都開一次程式");
        assert_eq!((at(t + NOT_IN_TTL), jobs.borrow().len()), ("out", 1), "沒登入的快一點再問，再問的時候先給上次的答案");
        TOLD.lock().unwrap().state = "in";
        assert_eq!((at(t + NOT_IN_TTL * 3), jobs.borrow().len()), ("in", 1), "登入了就久一點再問");
    }
}
