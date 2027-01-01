use super::*;
use crate::view_handshake::{test_key, Scope};

const START_MS: u64 = 1_800_000_000_000;
const PAUSE_FROM: u64 = START_MS + CTL_EVERY_MS;
const PAUSE_UNTIL: u64 = START_MS + 9 * CTL_EVERY_MS;

struct Paused {
    now: u64,
    sent: u32,
    failed_once: bool,
    logs: Vec<String>,
}

impl TPort for Paused {
    fn window_ok(&mut self) -> bool {
        true
    }
    fn window_gone(&mut self) -> bool {
        false
    }
    fn notify(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn set_watching(&mut self, _on: bool) {}
    fn frame(&mut self) -> Result<Frame, String> {
        Ok(Frame { text: format!("第 {} 幅", self.now), cursor_x: 0, cursor_y: 0, cols: 80, rows: 24, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<Ctl, String> {
        Ok(Ctl::Active { paused: (PAUSE_FROM..PAUSE_UNTIL).contains(&self.now), viewer_stale: false })
    }
    fn send(&mut self, _wire: &str) -> Result<(), String> {
        if self.now >= PAUSE_UNTIL && !self.failed_once {
            self.failed_once = true;
            return Err("剛連回來，這一幅沒送到".into());
        }
        self.sent += 1;
        Ok(())
    }
    fn stop_requested(&mut self) -> bool {
        self.now >= PAUSE_UNTIL + 10 * FRAME_EVERY_MS
    }
    fn allowed(&mut self) -> bool {
        true
    }
    fn now_ms(&mut self) -> u64 {
        self.now
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.now += ms;
    }
    fn log(&mut self, line: &str) {
        self.logs.push(line.to_string());
    }
}

#[test]
fn 暫停超過九十秒再回來_第一幅送不到一次不會整個結束() {
    let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: Scope::View, expires_s: (START_MS / 1000 + 600) as i64 };
    let mut p = Paused { now: START_MS, sent: 0, failed_once: false, logs: Vec::new() };
    assert!(PAUSE_UNTIL - PAUSE_FROM > LOST_AFTER_MS, "暫停要比九十秒久");
    assert_eq!(run_t(&s, test_key(7), &mut p), End::TargetEnded, "{:?}", p.logs);
    assert!(p.failed_once, "回來後真的有一幅沒送到");
    assert!(p.sent >= 2, "暫停前送過、回來後下一幅照常送：{}", p.sent);
    assert!(!p.logs.iter().any(|l| l.contains("send_lost")), "{:?}", p.logs);
}
