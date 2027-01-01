use super::tests::{line, small, URL};
use super::*;
use crate::agent_setup::device_login::{run_device_login_with, Codex, DeviceCode, DeviceEngine, Outcome as DeviceOutcome, Show};
use std::collections::VecDeque;

const LATE_MS: u64 = 500;

struct LateProc {
    first: VecDeque<ReadLine>,
    exited: bool,
    last: Option<&'static str>,
}
impl LoginProc for LateProc {
    fn read_line(&mut self, t: Duration) -> ReadLine {
        if let Some(l) = self.first.pop_front() {
            return l;
        }
        if !self.exited || t < Duration::from_millis(LATE_MS) {
            return ReadLine::Timeout;
        }
        self.last.take().map_or(ReadLine::Eof, line)
    }
    fn write_stdin(&mut self, _d: &[u8]) -> Result<(), String> {
        Ok(())
    }
    fn wait(&mut self, _t: Duration) -> Option<i32> {
        self.exited = true;
        Some(1)
    }
    fn kill_tree(&mut self) {}
}

struct LateSpawner(&'static [&'static str], &'static str);
impl Spawner for LateSpawner {
    fn spawn(&self, _exe: &std::path::Path, _args: &[&str]) -> Result<Box<dyn LoginProc>, String> {
        Ok(Box::new(LateProc { first: self.0.iter().map(|l| line(l)).collect(), exited: false, last: Some(self.1) }))
    }
}

struct Pastes;
impl Phone for Pastes {
    fn ask_code(&self, _url: &str, _w: Duration) -> Ask {
        Ask::Code(Secret::new("AAAA#BBBB".into()))
    }
}

struct Shows;
impl Show for Shows {
    fn show(&self, _dc: &DeviceCode) {}
    fn cancelled(&self) -> bool {
        false
    }
}

struct NeverAsked;
impl crate::agent_setup::claude_login::CaptureRunner for NeverAsked {
    fn run(&self, _e: &std::path::Path, _a: &[&str], _t: Duration) -> Result<(i32, String), String> {
        panic!("沒登入成功就不用查")
    }
}

#[test]
fn 程式結束後那句話晚半秒才到_照樣說得出授權碼無效() {
    let eng = crate::agent_setup::claude_login::ClaudeLogin { exe: PathBuf::from("claude"), runner: &NeverAsked };
    let sp = LateSpawner(&[URL], "OAuth error: Invalid code. Please make sure the full code was copied");
    let o = run_login_with(&AtomicBool::new(false), &eng, &sp, &Pastes, &small(), &|_| {});
    assert_eq!(o, Outcome::Failed("授權碼無效或已過期，重試後仍然失敗".into()));
}

#[test]
fn 程式結束後那句話晚半秒才到_照樣說得出連不上網路() {
    const SAID: &str = "Error logging in: error sending request for url (https://auth.openai.com/api/accounts/deviceauth/token)";
    let eng = Codex { exe: PathBuf::new() };
    let sp = LateSpawner(&["https://auth.openai.com/codex/device", "AB12-C3DE4"], SAID);
    let lim = crate::agent_setup::device_login::Limits { total: Duration::from_secs(60), find: Duration::from_secs(60), poll: Duration::from_millis(1) };
    let o = run_device_login_with(&|| Some(Box::new(())), &eng, &sp, &Shows, &lim, &|_| {});
    assert_eq!(o, DeviceOutcome::Failed(eng.failure_words(SAID).unwrap().into()));
}
