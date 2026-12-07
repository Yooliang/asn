//! #2954：授權碼沒貼完整時，同一個登入程序再要一次（login.rs 的測試太長，另開一檔）
use super::tests::{line, small, Shared, URL};
use super::*;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

/// #2954：照 claude 2.1.337（Linux）的實際行為：授權碼沒有 # 就在標準錯誤印這句、程序不結束、同一個程序收下一行
const REAL_INCOMPLETE: &str = "That doesn't look like the full code. Copy all of it, including the # in the middle.";

struct PickyProc {
    out: VecDeque<ReadLine>,
    pending: Vec<u8>,
    exit: Option<i32>,
    sh: Rc<Shared>,
}
impl LoginProc for PickyProc {
    fn read_line(&mut self, _t: Duration) -> ReadLine {
        self.out.pop_front().unwrap_or(ReadLine::Timeout)
    }
    fn write_stdin(&mut self, data: &[u8]) -> Result<(), String> {
        self.sh.stdin.borrow_mut().extend_from_slice(data);
        self.pending.extend_from_slice(data);
        if self.pending.ends_with(b"\n") {
            if self.pending.contains(&b'#') {
                self.exit = Some(0);
            } else {
                self.out.push_back(line(REAL_INCOMPLETE));
            }
            self.pending.clear();
        }
        Ok(())
    }
    fn wait(&mut self, _t: Duration) -> Option<i32> {
        self.exit
    }
    fn kill_tree(&mut self) {
        *self.sh.killed.borrow_mut() += 1;
    }
}
struct PickySpawner {
    spawned: RefCell<u32>,
    sh: Rc<Shared>,
}
impl Spawner for PickySpawner {
    fn spawn(&self, _exe: &std::path::Path, _args: &[&str]) -> Result<Box<dyn LoginProc>, String> {
        *self.spawned.borrow_mut() += 1;
        let out = [line("Opening browser to sign in…"), line("If the browser didn't open, visit:"), line(URL)].into();
        Ok(Box::new(PickyProc { out, pending: vec![], exit: None, sh: self.sh.clone() }))
    }
}
struct AgainPhone {
    answers: RefCell<VecDeque<&'static str>>,
    /// (是不是「再要一次」, 網址)
    asked: RefCell<Vec<(bool, String)>>,
}
impl AgainPhone {
    fn take(&self, again: bool, url: &str) -> Ask {
        self.asked.borrow_mut().push((again, url.to_string()));
        self.answers.borrow_mut().pop_front().map_or(Ask::TimedOut, |c| Ask::Code(Secret::new(c.to_string())))
    }
}
impl Phone for AgainPhone {
    fn ask_code(&self, url: &str, _w: Duration) -> Ask {
        self.take(false, url)
    }
    fn ask_code_again(&self, url: &str, _w: Duration) -> Ask {
        self.take(true, url)
    }
}
struct LoggedIn;
impl crate::agent_setup::claude_login::CaptureRunner for LoggedIn {
    fn run(&self, _e: &std::path::Path, _a: &[&str], _t: Duration) -> Result<(i32, String), String> {
        Ok((0, r#"{"loggedIn":true,"authMethod":"claude.ai"}"#.to_string()))
    }
}
fn picky(answers: &[&'static str]) -> (Outcome, PickySpawner, AgainPhone, Vec<Step>) {
    // 用正式的 Claude 引擎，認不認得那句由它決定
    let eng = crate::agent_setup::claude_login::ClaudeLogin { exe: PathBuf::from("claude"), runner: &LoggedIn };
    let sp = PickySpawner { spawned: RefCell::new(0), sh: Rc::new(Shared::default()) };
    let phone = AgainPhone { answers: RefCell::new(answers.iter().copied().collect()), asked: RefCell::new(vec![]) };
    let steps = RefCell::new(vec![]);
    let o = run_login_with(&AtomicBool::new(false), &eng, &sp, &phone, &small(), &|s| steps.borrow_mut().push(s));
    (o, sp, phone, steps.into_inner())
}

#[test]
fn _2954_授權碼不完整_同一個程序同一個網址再要一次() {
    let (o, sp, phone, steps) = picky(&["HALF", "WHOLE#STATE"]);
    assert_eq!(o, Outcome::Verified);
    assert_eq!(*sp.spawned.borrow(), 1, "程序還活著，不重開");
    assert_eq!(*sp.sh.killed.borrow(), 0);
    assert_eq!(*phone.asked.borrow(), vec![(false, URL.to_string()), (true, URL.to_string())]);
    assert_eq!(sp.sh.stdin.borrow().as_slice(), b"HALF\nWHOLE#STATE\n");
    assert_eq!(steps, vec![Step::WaitingUrl, Step::UrlSent, Step::CodeSent, Step::CodeIncomplete, Step::CodeSent, Step::Checking]);
}

#[test]
fn _2954_一直不完整就停下來_說要整串複製() {
    let (o, sp, phone, _) = picky(&["A", "B", "C", "D"]);
    assert_eq!(o, Outcome::Failed(CODE_INCOMPLETE_FAILED.to_string()));
    assert_eq!(phone.asked.borrow().len(), MAX_CODE_TRIES as usize);
    assert_eq!((*sp.spawned.borrow(), *sp.sh.killed.borrow()), (1, 1), "停下來時結束子程序");
}

#[test]
fn _2954_再要一次時本人不貼了_照樣結束子程序() {
    let (o, sp, _, _) = picky(&["HALF"]);
    assert_eq!(o, Outcome::TimedOut);
    assert_eq!(*sp.sh.killed.borrow(), 1);
}
