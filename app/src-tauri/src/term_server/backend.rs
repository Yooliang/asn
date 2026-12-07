//! term-server 背後真正管終端的那一層。PR2-1b 才有真 pty 的實作；這一張只有測試用的假後端。
//! 方法與 `launch::term_port::TermPort` 對齊（編號是字串、錯誤是白話），同步呼叫：server 用 `spawn_blocking` 呼叫它，不卡住收連線的迴圈。
use super::proto::SpawnSpec;
use crate::launch::term_port::{TermListed, ViewMeta};

pub trait PtyBackend: Send + Sync + 'static {
    /// 開一個終端，回編號
    fn spawn(&self, spec: SpawnSpec) -> Result<String, String>;
    fn list(&self) -> Vec<TermListed>;
    fn text(&self, id: &str) -> Result<String, String>;
    fn meta(&self, id: &str) -> Result<ViewMeta, String>;
    fn send(&self, id: &str, data: &str, paste: bool) -> Result<(), String>;
    fn resize(&self, id: &str, cols: u32, rows: u32) -> Result<(), String>;
    fn kill(&self, id: &str) -> Result<(), String>;
}

/// 測試用的假後端：記下被呼叫的每一次；編號 `t1` 以外的一律「找不到」
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeBackend {
        pub calls: Mutex<Vec<String>>,
    }
    impl FakeBackend {
        fn note(&self, s: String) {
            self.calls.lock().unwrap().push(s);
        }
        pub fn count(&self) -> usize {
            self.calls.lock().unwrap().len()
        }
        fn check(&self, id: &str) -> Result<(), String> {
            if id == "t1" { Ok(()) } else { Err(format!("找不到終端 {id}")) }
        }
    }
    impl PtyBackend for FakeBackend {
        fn spawn(&self, spec: SpawnSpec) -> Result<String, String> {
            self.note(format!("spawn:{}:{}:{:?}", spec.title, spec.cwd, spec.argv));
            Ok("t1".into())
        }
        fn list(&self) -> Vec<TermListed> {
            self.note("list".into());
            vec![TermListed { id: "t1".into(), profile: "grok".into(), pid: 7, started_ms: Some(5), cwd: "/w".into(), adopted: false, answer_unlocked: true, send_unlocked: true }]
        }
        fn text(&self, id: &str) -> Result<String, String> {
            self.note(format!("text:{id}"));
            self.check(id).map(|_| "hi\x1b[0m".into())
        }
        fn meta(&self, id: &str) -> Result<ViewMeta, String> {
            self.note(format!("meta:{id}"));
            self.check(id).map(|_| ViewMeta { cursor_x: 1, cursor_y: 2, cols: 80, rows: 24 })
        }
        fn send(&self, id: &str, data: &str, paste: bool) -> Result<(), String> {
            self.note(format!("send:{id}:{data}:{paste}"));
            self.check(id)
        }
        fn resize(&self, id: &str, cols: u32, rows: u32) -> Result<(), String> {
            self.note(format!("resize:{id}:{cols}x{rows}"));
            self.check(id)
        }
        fn kill(&self, id: &str) -> Result<(), String> {
            self.note(format!("kill:{id}"));
            self.check(id)
        }
    }
}
