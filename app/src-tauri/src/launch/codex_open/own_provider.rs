use super::server::AppServer;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const ANSWER_MS: u64 = 5_000;
const ASK_AGAIN: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Remembered(Mutex<Option<(Instant, bool)>>);

static REMEMBERED: Remembered = Remembered(Mutex::new(None));

impl Remembered {
    fn get(&self, now: Instant, force: bool, ask: impl FnOnce() -> bool) -> bool {
        let mut last = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, answer)) = (*last).filter(|(at, _)| !force && now.saturating_duration_since(*at) < ASK_AGAIN) {
            return answer;
        }
        let answer = ask();
        *last = Some((now, answer));
        answer
    }
}

pub(crate) fn codex_needs_no_login(force: bool) -> bool {
    REMEMBERED.get(Instant::now(), force, ask_codex)
}

fn ask_codex() -> bool {
    let env = super::open_env();
    let asked = super::real_launch(&env, &crate::identity::home_dir().to_string_lossy())
        .and_then(|launch| AppServer::open_within(super::Launch { log: Arc::new(|_| {}), ..launch }, ANSWER_MS))
        .and_then(|server| server.account());
    match asked {
        Ok(account_read) => !crate::bridge::engines::codex::login_required(&account_read),
        Err(why) => {
            elog!("[Codex] account/read failed, treated as signed out: {why}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn asked(account_read: Value) -> bool {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, json!({ "threads": [], "accountRead": account_read }).to_string()).unwrap();
        let text = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let mut env: Vec<(String, String)> = std::env::vars().collect();
        env.extend([
            ("ASN_CODEX_SCRIPT".to_string(), concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-codex.mjs").to_string()),
            ("FAKE_CODEX_STATE".to_string(), text(&state)),
            ("FAKE_CODEX_CALLS".to_string(), text(&dir.path().join("calls.jsonl"))),
            ("CODEX_HOME".to_string(), text(dir.path())),
        ]);
        super::super::TEST_ENV.with(|e| *e.borrow_mut() = Some(env));
        let out = ask_codex();
        super::super::TEST_ENV.with(|e| *e.borrow_mut() = None);
        out
    }

    #[test]
    fn _9174_問真的程式要不要登入_明說不用才算_其他都照舊當成沒登入() {
        assert!(asked(json!({ "account": null, "requiresOpenaiAuth": false })));
        for signed_out in [json!({ "account": null, "requiresOpenaiAuth": true }), json!({ "account": null })] {
            assert!(!asked(signed_out.clone()), "{signed_out}");
        }
    }
    #[test]
    fn _9174_一直在等登入時_一分鐘內不重開程式問_按重新檢查就重問() {
        let (kept, start) = (Remembered::default(), Instant::now());
        let after = |secs, force, answer| kept.get(start + Duration::from_secs(secs), force, || answer);
        assert!(!after(0, false, false));
        assert!(!after(59, false, true), "一分鐘內用上次的答案");
        assert!(after(59, true, true), "重新檢查要重問");
        assert!(after(100, false, false));
        assert!(!after(119, false, false), "過了一分鐘要重問");
    }
}
