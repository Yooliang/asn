use crate::key_tables::SessionIdTable;
use std::sync::Mutex;

static STATES: Mutex<Option<SessionIdTable<String>>> = Mutex::new(None);

pub fn set_states(list: Vec<(String, String)>) {
    if let Ok(mut g) = STATES.lock() {
        *g = Some(list.into_iter().collect());
    }
}

pub fn state_of(thread: &str) -> Option<String> {
    STATES.lock().ok()?.as_ref()?.get(thread).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::screen_watch::{pace_of, Pace};

    #[test]
    fn _6437_一輪結束的_codex_讀得慢_進行中或沒列到的照一般頻率() {
        set_states(vec![("t-idle".into(), "idle".into()), ("t-busy".into(), "busy".into())]);
        assert_eq!(pace_of(state_of("t-idle").as_deref()), Pace::Slow);
        assert_eq!(pace_of(state_of("t-busy").as_deref()), Pace::Frequent);
        assert_eq!(pace_of(state_of("t-new").as_deref()), Pace::Frequent);
        let bridge = include_str!("codex.rs");
        assert!(bridge.contains("codex_turns::set_states(best.iter()"), "Codex 名單每輪要把這一輪的狀態交給讀畫面");
        let watch = include_str!("../../launch/term/watch.rs").replace("\r\n", "\n");
        assert!(watch.contains("codex_turns::state_of(thread)"), "讀畫面照 Codex 的狀態決定多久讀一次");
        assert!(watch.contains("matched.iter().chain(&codex).find(|(w, _)| *w == id) {\n                    write_screen_code("), "Codex 的畫面判斷也要寫給名單讀");
    }
}
