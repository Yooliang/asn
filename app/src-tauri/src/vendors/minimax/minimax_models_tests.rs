use super::*;
use crate::agent_setup::proc::{LoginProc, ReadLine};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

fn recorded() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap()
}

fn newer() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/mcode-acp/effort-0.9.4.json")).unwrap()
}

struct Fake(Vec<Value>, fn() -> ReadLine, Rc<RefCell<Vec<String>>>);
struct Running(VecDeque<String>, fn() -> ReadLine, Rc<RefCell<Vec<String>>>);

impl LoginProc for Running {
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
        self.2.borrow_mut().push(args.join(" "));
        Ok(Box::new(Running(self.0.iter().map(Value::to_string).collect(), self.1, self.2.clone())))
    }
}

fn as_second(mut v: Value) -> Value {
    v["id"] = json!(2);
    v
}

fn of(answers: Vec<Value>, end: fn() -> ReadLine) -> (VendorModels, Vec<String>) {
    let seen = Rc::new(RefCell::new(vec![]));
    let got = asked(&Fake(answers, end, seen.clone()), Path::new("mcode"), &["acp"], Path::new("/tmp"), Duration::from_secs(1));
    let seen = seen.borrow().clone();
    (got, seen)
}

#[test]
fn _9227_真的_mcode_列得出型號和每個型號的檔位_不能調的不列() {
    let ids = |v: &VendorModels| v.models.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
    let old = models_from(&recorded()["session_new"]);
    assert_eq!(ids(&old), ["MiniMax-M4", "MiniMax-M3-none-thinking", "MiniMax-M3-thinking", "MiniMax-M3.1-Flash", "fake-1"]);
    assert_eq!(old.efforts["MiniMax-M4"], ["default", "low", "medium", "high", "xhigh", "max"], "預設排最前面");
    let new = models_from(&newer()["session_new"]);
    assert_eq!(ids(&new), ["MiniMax-M4", "MiniMax-M3-none-thinking", "MiniMax-M3-thinking", "MiniMax-M3.1-Flash"]);
    assert_eq!(new.efforts.keys().collect::<Vec<_>>(), ["MiniMax-M3.1-Flash", "MiniMax-M4"]);
    assert_eq!(new.efforts["MiniMax-M4"], ["low", "medium", "high", "xhigh", "max"]);
}

#[test]
fn _9227_問型號開一段不送話的對話_問完收掉_每種失敗分得開() {
    let (got, seen) = of(vec![recorded()["initialize"].clone(), as_second(recorded()["session_new"].clone())], || ReadLine::Eof);
    assert_eq!((got.vendor.as_str(), got.code, got.models.len()), ("minimax", Some(Code::Ok), 5));
    let methods: Vec<String> = seen[1].lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].as_str().unwrap().to_string()).collect();
    assert_eq!((seen[0].as_str(), methods, seen.last().unwrap().as_str()), ("acp", vec!["initialize".to_string(), "session/new".into()], "收掉"));
    let code = |answers, end| of(answers, end).0.code;
    assert_eq!(code(vec![as_second(recorded()["session_new_logged_out"].clone())], || ReadLine::Eof), Some(Code::NotLoggedIn));
    assert_eq!(code(vec![as_second(recorded()["session_list_odd"].clone())], || ReadLine::Eof), Some(Code::ParseFailed));
    assert_eq!(code(vec![], || ReadLine::Timeout), Some(Code::Timeout));
    assert_eq!(code(vec![], || ReadLine::Eof), Some(Code::SpawnFailed));
}

#[test]
fn _9227_真的開程式來問_回答超過四千字也讀得完() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("mcode.mjs");
    let answer = as_second(recorded()["session_new"].clone()).to_string();
    assert!(answer.len() > 4096, "樣本要夠長才測得到");
    std::fs::write(&script, format!("console.log(JSON.stringify({answer}))\nsetTimeout(() => {{}}, 60000)\n")).unwrap();
    let got = asked(&clean_spawner(), Path::new("node"), &[&script.to_string_lossy()], dir.path(), Duration::from_secs(20));
    assert_eq!((got.code, got.models.len()), (Some(Code::Ok), 5), "{:?}", got.reason);
}

#[test]
fn _9227_知道沒登入就不開程式_按重新讀取才真的問_沒裝也不開() {
    let code = |exe: Option<&str>, by_user: bool, told: fn() -> &'static str| {
        let opened = std::cell::Cell::new(0);
        let got = read_from(exe.map(PathBuf::from), by_user, told, &|_| {
            opened.set(opened.get() + 1);
            models_from(&recorded()["session_new"])
        });
        (got.code, opened.get())
    };
    assert_eq!(code(Some("mcode"), false, || "out"), (Some(Code::NotLoggedIn), 0));
    assert_eq!(code(Some("mcode"), true, || "out"), (Some(Code::Ok), 1), "可能剛登入，按了就要真的問");
    for told in [(|| "in") as fn() -> &'static str, || "", || "unknown"] {
        assert_eq!(code(Some("mcode"), false, told), (Some(Code::Ok), 1));
    }
    assert_eq!(code(None, true, || "in"), (Some(Code::NotInstalled), 0));
}
