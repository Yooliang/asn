use super::super::{run_device_login_with, DeviceCode, Limits, Outcome, Show};
use super::*;
use crate::agent_setup::proc::{LoginProc, ReadLine, Spawner};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::Path;
use std::time::Duration;

const OPEN: &str = "Open: https://account.minimax.io/device?user_code=ABCD-EFGH&client_surface=tui&download_source=npm";
const CODE: &str = "Code: ABCD-EFGH";
const WAITING: &str = "Waiting for authorization…";

struct Proc(VecDeque<String>, i32);
impl LoginProc for Proc {
    fn read_line(&mut self, _: Duration) -> ReadLine {
        self.0.pop_front().map_or(ReadLine::Eof, ReadLine::Line)
    }
    fn write_stdin(&mut self, _: &[u8]) -> Result<(), String> {
        panic!("不寫標準輸入")
    }
    fn wait(&mut self, _: Duration) -> Option<i32> {
        Some(self.1)
    }
    fn kill_tree(&mut self) {}
}

struct Runs(Vec<&'static str>, i32);
impl Spawner for Runs {
    fn spawn(&self, _: &Path, args: &[&str]) -> Result<Box<dyn LoginProc>, String> {
        assert_eq!(args, ["login", "--no-browser"], "不在那台電腦上開瀏覽器");
        Ok(Box::new(Proc(self.0.iter().map(|l| l.to_string()).collect(), self.1)))
    }
}

#[derive(Default)]
struct Seen(RefCell<Vec<(String, String)>>);
impl Show for Seen {
    fn show(&self, dc: &DeviceCode) {
        self.0.borrow_mut().push((dc.url().into(), dc.code().into()));
    }
    fn cancelled(&self) -> bool {
        false
    }
}

fn run(lines: &[&'static str], exit: i32) -> (Outcome, Vec<(String, String)>) {
    let (seen, eng) = (Seen::default(), MiniMax { exe: "/no/such/mcode".into() });
    let out = run_device_login_with(&|| Some(Box::new(())), &eng, &Runs(lines.to_vec(), exit), &seen, &Limits::default(), &|_| {});
    (out, seen.0.into_inner())
}

#[test]
fn _9226_照真的_mcode_印的_讀得出網址和代碼_問不出登入了沒就請人看() {
    let (out, seen) = run(&[OPEN, CODE, WAITING, "Signed in."], 0);
    assert_eq!(seen, [(OPEN["Open: ".len()..].to_string(), "ABCD-EFGH".to_string())]);
    assert_eq!(out, Outcome::Unconfirmed("無法確認 MiniMax 已登入，請本人看那台電腦的畫面".into()));
    let cn = OPEN.replace("minimax.io", "minimax.cn");
    assert_eq!(run(&[cn.leak(), CODE], 1).1.len(), 1, "中國區的登入頁也收");
}

#[test]
fn _9226_不是官方的網址_或代碼不像代碼_就不送出去() {
    for lines in [["Open: https://account.minimax.io.evil.example/device", CODE], ["Open: http://account.minimax.io/device", CODE], [OPEN, "ABCD-EFGH"], [OPEN, "Code: 請到 http://x"], [OPEN, "Code: "]] {
        let (out, seen) = run(&lines, 0);
        assert!(matches!(out, Outcome::NeedTerminal(_)) && seen.is_empty(), "{lines:?}：{out:?}");
    }
}

#[test]
fn _9226_代碼只收_4_到_16_個字() {
    let eng = MiniMax { exe: PathBuf::new() };
    for (len, want) in [(3, false), (4, true), (16, true), (17, false)] {
        assert_eq!(eng.is_code(&"A".repeat(len)), want, "{len}");
    }
}

#[test]
fn _9226_被拒絕_過期_連不上_都講得出原因() {
    for (line, want) in [
        ("The OAuth server rejected the request (access_denied).", "授權頁上按了拒絕，沒有登入"),
        ("The OAuth server rejected the request (expired_token).", "代碼過期了，沒有登入，請重新發起"),
        ("fetch failed", "這台電腦連不到 MiniMax 的登入服務，請確認這台電腦的網路，再試一次"),
    ] {
        assert_eq!(run(&[OPEN, CODE, WAITING, line], 1).0, Outcome::Failed(want.into()), "{line}");
    }
    assert_eq!(run(&["fetch failed"], 1).0, Outcome::Failed("這台電腦連不到 MiniMax 的登入服務，請確認這台電腦的網路，再試一次".into()), "還沒拿到代碼就斷線");
}

pub fn for_real(exe: &Path) -> (Outcome, usize) {
    let (seen, eng) = (Seen::default(), MiniMax { exe: exe.into() });
    let sp = crate::agent_setup::proc::RealSpawner { pid_file: None, env: vec![] };
    let out = run_device_login_with(&|| Some(Box::new(())), &eng, &sp, &seen, &Limits { total: Duration::from_secs(40), ..Default::default() }, &|_| {});
    (out, seen.0.into_inner().len())
}
