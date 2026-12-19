use crate::relay::CapsSource;

pub const ASK_SHOW_CAP: &str = "ask_show";
pub const ASK_SHOW_VERSION: u32 = 1;

pub fn show_caps_for(signed_in: bool) -> Option<serde_json::Value> {
    signed_in.then(|| serde_json::json!({ ASK_SHOW_CAP: ASK_SHOW_VERSION }))
}

#[cfg(any(term_host, test))]
pub fn show_caps() -> Option<serde_json::Value> {
    show_caps_for(true)
}

#[cfg(any(not(desktop), test))]
pub fn signed_in_source(signed_in: impl Fn() -> bool + Send + Sync + 'static) -> CapsSource {
    std::sync::Arc::new(move || show_caps_for(signed_in()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 已登入回_ask_show_沒登入不回() {
        assert_eq!(show_caps_for(true), Some(serde_json::json!({ "ask_show": 1 })));
        assert_eq!(show_caps_for(false), None);
    }

    #[test]
    fn 電腦版的_show_caps_照舊永遠回_ask_show() {
        assert_eq!(show_caps(), Some(serde_json::json!({ "ask_show": 1 })));
    }

    #[test]
    fn 安卓的來源每次回報都重問登入狀態() {
        let on = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = on.clone();
        let source = signed_in_source(move || flag.load(std::sync::atomic::Ordering::Relaxed));
        assert_eq!(source(), None);
        on.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(source(), Some(serde_json::json!({ "ask_show": 1 })));
        on.store(false, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(source(), None);
    }

    #[test]
    fn 兩端的來源合進在線回報後同一個名字() {
        let desktop = crate::relay::merge_caps([Some(serde_json::json!({ "ask_serve": 1 })), show_caps()]);
        let phone = crate::relay::merge_caps([signed_in_source(|| true)()]);
        assert_eq!(phone.unwrap()[ASK_SHOW_CAP], desktop.unwrap()[ASK_SHOW_CAP]);
    }
}
