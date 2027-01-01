use serde_json::Value;
use std::sync::Mutex;

pub(crate) const ROSTER_EVERY_MS: i64 = 15 * 60_000;
pub(crate) const BY_HAND_EVERY_MS: i64 = 10_000;

#[derive(Default)]
struct Inner {
    email: Option<String>,
    roster: Option<Value>,
    tried: Option<i64>,
    failed: bool,
}

#[derive(Default)]
pub(crate) struct Kept(Mutex<Inner>);

impl Kept {
    fn of(&self, email: Option<&str>) -> std::sync::MutexGuard<'_, Inner> {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if inner.email.as_deref() != email {
            *inner = Inner { email: email.map(str::to_string), ..Inner::default() };
        }
        inner
    }

    pub fn due(&self, email: Option<&str>, by_hand: bool, now: i64) -> bool {
        let mut inner = self.of(email);
        let wait = if by_hand { BY_HAND_EVERY_MS } else { ROSTER_EVERY_MS };
        if inner.tried.is_some_and(|t| (0..wait).contains(&(now - t))) {
            return false;
        }
        inner.tried = Some(now);
        true
    }

    pub fn put(&self, email: Option<&str>, roster: &Value, now: i64) {
        let mut inner = self.of(email);
        inner.roster = Some(roster.clone());
        inner.tried = Some(now);
        inner.failed = false;
    }

    pub fn fail(&self, email: Option<&str>) {
        self.of(email).failed = true;
    }

    pub fn read(&self, email: Option<&str>) -> (Option<Value>, bool) {
        let inner = self.of(email);
        (inner.roster.clone(), inner.failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ME: Option<&str> = Some("a@example.com");

    #[test]
    fn 平常十五分鐘問一次_手動按要隔十秒() {
        let kept = Kept::default();
        assert!(kept.due(ME, false, 0));
        assert!(!kept.due(ME, false, ROSTER_EVERY_MS - 1));
        assert!(!kept.due(ME, true, BY_HAND_EVERY_MS - 1));
        assert!(kept.due(ME, true, BY_HAND_EVERY_MS));
        assert!(!kept.due(ME, false, ROSTER_EVERY_MS));
        assert!(kept.due(ME, false, ROSTER_EVERY_MS + BY_HAND_EVERY_MS));
        assert!(kept.due(ME, false, -1), "電腦時間往回調也要能再問");
    }

    #[test]
    fn 帳號頁剛讀過就直接用_不再問一次() {
        let kept = Kept::default();
        kept.put(ME, &json!({ "accounts": [1] }), 100);
        assert!(!kept.due(ME, false, 200));
        assert_eq!(kept.read(ME), (Some(json!({ "accounts": [1] })), false));
    }

    #[test]
    fn 讀失敗留著上一份並標記_讀到就清掉() {
        let kept = Kept::default();
        kept.put(ME, &json!({ "accounts": [] }), 0);
        kept.fail(ME);
        assert_eq!(kept.read(ME), (Some(json!({ "accounts": [] })), true));
        kept.put(ME, &json!({ "accounts": [2] }), 1);
        assert!(!kept.read(ME).1);
    }

    #[test]
    fn 換人登入就不給看上一個人的額度() {
        let kept = Kept::default();
        kept.put(ME, &json!({ "accounts": [1] }), 0);
        assert_eq!(kept.read(Some("b@example.com")), (None, false));
        assert!(kept.due(Some("b@example.com"), false, 1));
        assert_eq!(kept.read(None), (None, false));
        assert_eq!(kept.read(ME), (None, false));
    }
}
