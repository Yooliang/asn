use super::*;
use crate::view_handshake::{test_key, Scope};

const START_MS: u64 = 1_800_000_000_000;

struct Dropping {
    now: u64,
    sent: Vec<String>,
    dropped: Vec<Option<u64>>,
}

impl TPort for Dropping {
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
        Ok(Frame { text: "同一個畫面".into(), cursor_x: 1, cursor_y: 2, cols: 120, rows: 40, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<Ctl, String> {
        Ok(Ctl::Active { paused: false, viewer_stale: false })
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        self.sent.push(wire.to_string());
        Ok(())
    }
    fn stop_requested(&mut self) -> bool {
        self.now >= START_MS + 3 * INPUT_FRAME_EVERY_MS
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
    fn log(&mut self, _line: &str) {}
    fn input(&mut self, _now_ms: u64) -> Result<Option<u64>, End> {
        Ok(Some(1))
    }
    fn keys_dropped(&mut self) -> Option<u64> {
        if self.dropped.len() > 1 { self.dropped.remove(0) } else { self.dropped.first().copied().flatten() }
    }
}

#[test]
fn 打字被擋下的批數放進畫面幀_變了就再送一幅() {
    let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: Scope::Input, expires_s: (START_MS / 1000 + 600) as i64 };
    let mut p = Dropping { now: START_MS, sent: Vec::new(), dropped: vec![None, Some(1), Some(1), Some(1)] };
    assert_eq!(run_t(&s, test_key(7), &mut p), End::TargetEnded);
    let mut rx = DReceiver::new(test_key(7), &s.id);
    let got: Vec<Option<u64>> = p.sent.iter().filter_map(|w| match rx.receive(w) {
        Received::Frame(_, f) => Some(f.keys_dropped),
        _ => None,
    }).collect();
    assert_eq!(got, vec![None, Some(1)], "畫面沒變、確認沒變，擋下的批數變了也要再送一幅：{got:?}");
}
