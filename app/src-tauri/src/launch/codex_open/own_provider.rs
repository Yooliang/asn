use super::server::AppServer;
use crate::bridge::engines::codex::{codex_here, codex_home};
use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::{Duration, Instant};

const ANSWER_MS: u64 = 5_000;
const BACKGROUND_ANSWER_MS: u64 = 30_000;
const ASK_AGAIN: Duration = Duration::from_secs(60);
const ASK_AGAIN_UNANSWERED: Duration = Duration::from_secs(600);
const NO_LOGIN_CAP: &str = "codex_no_login";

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
    account_read(&super::open_env(), ANSWER_MS).is_some_and(|answer| !crate::bridge::engines::codex::login_required(&answer))
}

fn account_read(env: &[(String, String)], wait_ms: u64) -> Option<Value> {
    super::real_launch(env, &crate::identity::home_dir().to_string_lossy())
        .and_then(|launch| AppServer::open_within(super::Launch { log: Arc::new(|_| {}), ..launch }, wait_ms))
        .and_then(|server| server.account())
        .inspect_err(|why| elog!("[Codex] account/read failed, treated as signed out: {why}"))
        .ok()
}

fn works_signed_out(account_read: &Value) -> bool {
    account_read["requiresOpenaiAuth"] == false
}

#[derive(Default)]
struct Answer {
    setup: Option<u64>,
    works: bool,
    ask_again: Option<Instant>,
}

#[derive(Default)]
struct ToldElsewhere(Mutex<Answer>);

static TOLD_ELSEWHERE: LazyLock<ToldElsewhere> = LazyLock::new(ToldElsewhere::default);

impl ToldElsewhere {
    fn works(&self, setup: u64, now: Instant, ask: impl FnOnce()) -> bool {
        let mut a = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let settled = a.setup == Some(setup) && a.ask_again.is_none_or(|at| now < at);
        if !settled {
            (a.setup, a.ask_again) = (Some(setup), Some(now + ASK_AGAIN_UNANSWERED));
            ask();
        }
        a.works
    }
    fn learn(&self, setup: u64, works: Option<bool>) {
        let mut a = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if a.setup != Some(setup) {
            return;
        }
        a.works = works == Some(true);
        if works.is_some() {
            a.ask_again = None;
        }
    }
}

fn own_provider_setup(env: &[(String, String)]) -> Option<u64> {
    let config = codex_home(env, &crate::identity::home_dir()).join("config.toml");
    let text = std::fs::read_to_string(config).ok().filter(|t| t.contains("model_provider"))?;
    let program = codex_here(env)?;
    let mut h = DefaultHasher::new();
    (text, program.command, program.pre).hash(&mut h);
    Some(h.finish())
}

fn no_login_caps(relay: Weak<crate::relay::Relay>) -> Option<Value> {
    let env = super::open_env();
    let setup = own_provider_setup(&env)?;
    let ask = || {
        std::thread::spawn(move || {
            TOLD_ELSEWHERE.learn(setup, account_read(&env, BACKGROUND_ANSWER_MS).map(|a| works_signed_out(&a)));
            if let Some(relay) = relay.upgrade() {
                relay.presence_wake.notify_one();
            }
        });
    };
    TOLD_ELSEWHERE.works(setup, Instant::now(), ask).then(|| json!({ NO_LOGIN_CAP: 1 }))
}

pub(crate) fn tell_other_devices(relay: &Arc<crate::relay::Relay>) {
    let to = Arc::downgrade(relay);
    relay.set_caps_source(NO_LOGIN_CAP, Arc::new(move || no_login_caps(to.clone())));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn with_codex<T>(dir: &Path, account_read: Value, run: impl FnOnce() -> T) -> T {
        let state = dir.join("state.json");
        std::fs::write(&state, json!({ "threads": [], "accountRead": account_read }).to_string()).unwrap();
        let text = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let mut env: Vec<(String, String)> = std::env::vars().collect();
        env.extend([
            ("ASN_CODEX_SCRIPT".to_string(), concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-codex.mjs").to_string()),
            ("FAKE_CODEX_STATE".to_string(), text(&state)),
            ("FAKE_CODEX_CALLS".to_string(), text(&dir.join("calls.jsonl"))),
            ("CODEX_HOME".to_string(), text(dir)),
        ]);
        super::super::TEST_ENV.with(|e| *e.borrow_mut() = Some(env));
        let out = run();
        super::super::TEST_ENV.with(|e| *e.borrow_mut() = None);
        out
    }
    fn asked(account_read: Value) -> bool {
        with_codex(tempfile::tempdir().unwrap().path(), account_read, ask_codex)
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

    #[test]
    fn _9303_報給別台的答案_設定沒變就不再問_問不到十分鐘後再問() {
        let (told, start) = (ToldElsewhere::default(), Instant::now());
        let look = |setup, secs| {
            let mut asked = false;
            let works = told.works(setup, start + Duration::from_secs(secs), || asked = true);
            (works, asked)
        };
        assert_eq!(look(1, 0), (false, true), "第一次還不知道，先不說，同時去問");
        assert_eq!(look(1, 599), (false, false), "正在問，不再開第二支");
        told.learn(1, Some(true));
        assert_eq!(look(1, 9_999), (true, false), "設定沒變，答案一直算數");
        assert_eq!(look(2, 10_000), (true, true), "設定改了要重問，問到之前沿用上次的");
        told.learn(1, Some(true));
        told.learn(2, None);
        assert_eq!(look(2, 10_599), (false, false), "問不到就不說，先不重問；舊設定的答案晚到也不算");
        assert_eq!(look(2, 10_600), (false, true), "十分鐘後再問");
        told.learn(2, Some(false));
        assert_eq!(look(2, 99_999), (false, false), "真的要登入也不用一直問");
    }
    #[test]
    fn _9303_只看這個供應商要不要登入_不是有沒有帳號() {
        let account = json!({ "type": "chatgpt", "email": "me@x.test" });
        assert!(works_signed_out(&json!({ "account": null, "requiresOpenaiAuth": false })));
        assert!(works_signed_out(&json!({ "account": { "type": "apiKey" }, "requiresOpenaiAuth": false })), "登入檔裡放供應商的金鑰也算");
        for needs in [json!({ "account": account, "requiresOpenaiAuth": true }), json!({ "account": account }), json!({ "account": null, "requiresOpenaiAuth": true })] {
            assert!(!works_signed_out(&needs), "登出以後就不能用：{needs}");
        }
    }
    #[test]
    fn _9303_在線回報帶上不用登入_第一次不等答案_設定拿掉就不說() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.toml");
        with_codex(dir.path(), json!({ "account": null, "requiresOpenaiAuth": false }), || {
            let relay = Arc::new(crate::relay::Relay::new("http://127.0.0.1:1".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
            tell_other_devices(&relay);
            let told = || relay.caps().map_or(Value::Null, |caps| caps[NO_LOGIN_CAP].clone());
            for plain in [None, Some("model = \"m\"\n")] {
                if let Some(text) = plain { std::fs::write(&config, text).unwrap(); }
                assert_eq!((told(), TOLD_ELSEWHERE.0.lock().unwrap().setup), (Value::Null, None), "沒設自己的供應商就不開程式問");
            }
            std::fs::write(&config, "model_provider = \"mine\"\n").unwrap();
            assert_eq!(told(), Value::Null, "第一次不等答案，在線照常回報");
            let start = Instant::now();
            while futures_util::FutureExt::now_or_never(relay.presence_wake.notified()).is_none() {
                assert!(start.elapsed() < Duration::from_secs(40), "問到以後要馬上再回報一次，不等下一輪");
                std::thread::sleep(Duration::from_millis(50));
            }
            assert_eq!(told(), 1);
            let mine = own_provider_setup(&super::super::open_env());
            std::fs::write(&config, "model_provider = \"other\"\n").unwrap();
            assert_ne!(own_provider_setup(&super::super::open_env()), mine, "換了供應商要重問");
            std::fs::write(&config, "model = \"m\"\n").unwrap();
            assert_eq!(told(), Value::Null);
        });
    }
}
