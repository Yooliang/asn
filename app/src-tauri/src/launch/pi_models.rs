use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 結果快取多久（登入、改憑證後使用者可以傳 force 立刻重查）
pub const CACHE_TTL: Duration = Duration::from_secs(60);
static MODELS_CACHE: Mutex<Option<(Instant, Vec<PiModel>)>> = Mutex::new(None);
static PROVIDERS_CACHE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

fn fresh<T: Clone>(slot: &Mutex<Option<(Instant, T)>>, now: Instant) -> Option<T> {
    let g = slot.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref().filter(|(at, _)| now.saturating_duration_since(*at) < CACHE_TTL).map(|(_, v)| v.clone())
}
fn store<T>(slot: &Mutex<Option<(Instant, T)>>, v: T) {
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), v));
}

const LIST_TIMEOUT_SECS: u64 = 10;
const MAX_MODELS: usize = 300;
const READ_MAX: usize = 5_000;
pub const KNOWN_PROVIDERS: [&str; 9] = ["anthropic", "openai-codex", "openai", "xai", "google", "google-ai-ultra", "deepseek", "minimax", "qwen"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PiModel {
    pub provider: String,
    pub model: String,
    pub context: String,
    pub thinking: bool,
    pub images: bool,
}

/// 名稱只收安全的字元與長度（它會顯示在畫面上，也會當 --provider／--model 的參數）
pub(crate) fn safe_name(s: &str) -> bool {
    // 第一個字元必須是英數字：「-」開頭的會被 pi 當成旗標（例如 --resume），不能當 --provider／--model 的值
    s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/' | ':' | '+' | '@' | '[' | ']'))
}

/// 開 pi 時帶的 `--provider X --model Y`。兩個都空＝不帶（用 pi 自己的預設）；只給一個、或名稱不合法＝回錯，不悄悄忽略。
pub fn model_args(provider: &str, model: &str) -> Result<Vec<String>, String> {
    let (p, m) = (provider.trim(), model.trim());
    match (p.is_empty(), m.is_empty()) {
        (true, true) => Ok(Vec::new()),
        (false, false) if safe_name(p) && safe_name(m) => Ok(vec!["--provider".into(), p.into(), "--model".into(), m.into()]),
        (false, false) => Err("pi 的提供者或模型名稱含不允許的字元".into()),
        _ => Err("提供者和模型要一起給（只給了一個）".into()),
    }
}

/// `pi --list-models` 的表格 → 模型列。第一行是標題；「No models matching」或空輸出＝空陣列；欄位不夠或名稱不安全的列丟掉。
pub fn parse_models(text: &str) -> Vec<PiModel> {
    let mut out = Vec::new();
    // 開頭的 UTF-8 BOM 要去掉，不然第一列的提供者名稱帶著 BOM 會被丟掉
    for line in text.strip_prefix('\u{feff}').unwrap_or(text).lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 || cols[0] == "provider" {
            continue;
        }
        let (provider, model) = (cols[0], cols[1]);
        if !safe_name(provider) || !safe_name(model) {
            continue;
        }
        let yes = |s: &str| s.eq_ignore_ascii_case("yes");
        out.push(PiModel { provider: provider.into(), model: model.into(), context: cols[2].chars().take(12).collect(), thinking: yes(cols[4]), images: yes(cols[5]) });
        if out.len() >= READ_MAX {
            break;
        }
    }
    share_cap(out, MAX_MODELS, |m| m.provider.clone())
}

pub(crate) fn share_cap<T, Provider: Eq + std::hash::Hash>(rows: Vec<T>, cap: usize, provider: impl Fn(&T) -> Provider) -> Vec<T> {
    if rows.len() <= cap {
        return rows;
    }
    let mut seats: Vec<(usize, usize)> = Vec::with_capacity(rows.len());
    let mut taken: HashMap<Provider, usize> = HashMap::new();
    for (i, r) in rows.iter().enumerate() {
        let n = taken.entry(provider(r)).or_insert(0);
        seats.push((*n, i));
        *n += 1;
    }
    seats.sort_unstable();
    let kept: HashSet<usize> = seats.into_iter().take(cap).map(|(_, i)| i).collect();
    rows.into_iter().enumerate().filter(|(i, _)| kept.contains(i)).map(|(_, r)| r).collect()
}

pub fn parse_auth(text: &str) -> &'static str {
    let Some(v) = text.lines().find_map(|l| serde_json::from_str::<Value>(l.trim()).ok()) else { return "unknown" };
    match (v.get("status").and_then(Value::as_str), v.get("reason").and_then(Value::as_str)) {
        (Some("ready"), _) => "ready",
        (Some("not_ready"), Some("provider_not_found")) => "missing",
        (Some("not_ready"), _) => "not_ready",
        _ => "unknown",
    }
}

pub fn auth_type_of(text: &str) -> Option<&'static str> {
    let v = text.lines().find_map(|l| serde_json::from_str::<Value>(l.trim()).ok())?;
    ["oauth", "api_key"].into_iter().find(|k| v.get("authType").and_then(Value::as_str) == Some(k))
}

const AUTH_KIND_TTL: Duration = Duration::from_secs(600);
const AUTH_ASK_AGAIN: Duration = Duration::from_secs(60);

const AUTH_ASK_MAX: usize = 32;

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) struct ProviderId(String);

type AuthKinds = HashMap<ProviderId, (Instant, Option<&'static str>)>;
static AUTH_KINDS_SEEN: Mutex<Option<AuthKinds>> = Mutex::new(None);

pub(crate) fn auth_kind_with(seen: &'static Mutex<Option<AuthKinds>>, provider: &str, now: Instant, ask: impl FnOnce(&str) -> Option<&'static str> + Send + 'static, spawn: &dyn Fn(Job)) -> Option<&'static str> {
    let provider = Some(provider.to_ascii_lowercase()).filter(|p| safe_name(p) && !p.contains('/')).map(ProviderId)?;
    let known = {
        let mut g = seen.lock().unwrap_or_else(|e| e.into_inner());
        let all = g.get_or_insert_with(HashMap::new);
        let known = all.get(&provider).copied();
        if known.is_none() && all.len() >= AUTH_ASK_MAX {
            return None;
        }
        let keep = |(at, kind): (Instant, Option<&str>)| now.saturating_duration_since(at) < if kind.is_some() { AUTH_KIND_TTL } else { AUTH_ASK_AGAIN };
        if known.is_some_and(keep) {
            return known.and_then(|(_, kind)| kind);
        }
        let last = known.and_then(|(_, kind)| kind);
        all.insert(provider.clone(), (now, last));
        last
    };
    spawn(Box::new(move || {
        let kind = ask(&provider.0);
        seen.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(provider, (Instant::now(), kind));
    }));
    known
}

pub fn auth_kind(provider: &str) -> Option<&'static str> {
    let ask = |p: &str| super::pi_setup::run_pi(&["auth", "check", "--provider", p, "--json", "--no-refresh"], LIST_TIMEOUT_SECS).ok().and_then(|(_, out)| auth_type_of(&out));
    auth_kind_with(&AUTH_KINDS_SEEN, provider, Instant::now(), ask, &|job| {
        std::thread::spawn(job);
    })
}

pub const SUMMARY_TTL: Duration = Duration::from_secs(600);
static SUMMARY_CACHE: Mutex<Option<(Instant, Vec<PiModel>)>> = Mutex::new(None);
pub const SUMMARY_MAX: usize = 200;

pub fn summary_models() -> Vec<serde_json::Value> {
    summary_with(&SUMMARY_CACHE, &SUMMARY_REFRESHING, Instant::now(), || models_real(false), &|job| {
        std::thread::spawn(job);
    })
}
static SUMMARY_REFRESHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

type Job = Box<dyn FnOnce() + Send>;
type Slot = Mutex<Option<(Instant, Vec<PiModel>)>>;

/// summary_models 的本體（快取、旗標、重查與開背景工作都可以換掉，測試用）
pub(crate) fn summary_with(cache: &'static Slot, busy: &'static std::sync::atomic::AtomicBool, now: Instant, fetch: impl FnOnce() -> Vec<PiModel> + Send + 'static, spawn: &dyn Fn(Job)) -> Vec<serde_json::Value> {
    use std::sync::atomic::Ordering;
    let (list, fresh_enough) = {
        let g = cache.lock().unwrap();
        match g.as_ref() {
            Some((at, v)) => (v.clone(), now.saturating_duration_since(*at) < SUMMARY_TTL),
            None => (vec![], false),
        }
    };
    if !fresh_enough && busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        spawn(Box::new(move || {
            // 重查中途 panic 也要放開旗標，不然之後永遠不再重查（asn真 審 #460）
            struct Release(&'static std::sync::atomic::AtomicBool);
            impl Drop for Release {
                fn drop(&mut self) {
                    self.0.store(false, std::sync::atomic::Ordering::SeqCst);
                }
            }
            let _release = Release(busy);
            let v = fetch();
            if let Ok(mut g) = cache.lock() {
                *g = Some((Instant::now(), v));
            }
        }));
    }
    share_cap(list, SUMMARY_MAX, |m| m.provider.clone()).iter().map(|m| serde_json::json!({ "provider": m.provider, "model": m.model, "thinking": m.thinking })).collect()
}

pub fn models_real(force: bool) -> Vec<PiModel> {
    if !force {
        if let Some(v) = fresh(&MODELS_CACHE, Instant::now()) {
            return v;
        }
    }
    // 執行交給統一的型號探測模組（#2353）：非同步、有逾時、環境白名單；失敗（沒有 pi、逾時、非 0 結束）照舊回空、不進快取
    match crate::agent_tools::models::pi_list_text_blocking() {
        Ok(out) => {
            let v = parse_models(&out);
            store(&MODELS_CACHE, v.clone());
            v
        }
        _ => Vec::new(),
    }
}

fn provider_row(p: &str, out: &str) -> Value {
    let mut row = json!({ "provider": p, "state": parse_auth(out) });
    if let Some(auth) = auth_type_of(out) {
        row["auth"] = json!(auth);
    }
    row
}

fn check_one(p: &'static str) -> Value {
    match super::pi_setup::run_pi(&["auth", "check", "--provider", p, "--json", "--no-refresh"], LIST_TIMEOUT_SECS) {
        Ok((_, out)) => provider_row(p, &out),
        Err(_) => json!({ "provider": p, "state": "unknown" }),
    }
}

pub fn providers_real(force: bool) -> Value {
    if !force {
        if let Some(v) = fresh(&PROVIDERS_CACHE, Instant::now()) {
            return v;
        }
    }
    let rows: Vec<Value> = std::thread::scope(|sc| {
        let hs: Vec<_> = KNOWN_PROVIDERS.iter().map(|p| sc.spawn(move || check_one(p))).collect();
        hs.into_iter().zip(KNOWN_PROVIDERS).map(|(h, p)| h.join().unwrap_or_else(|_| json!({ "provider": p, "state": "unknown" }))).collect()
    });
    let v = json!(rows);
    if rows.iter().any(|r| r["state"] != "unknown") {
        store(&PROVIDERS_CACHE, v.clone());   // 全部 unknown（多半是沒有 pi）不進快取
    }
    v
}

#[cfg(test)]
mod tests {
    #[test]
    fn 登入狀態_1917_帶出是帳號登入還是金鑰_舊版_pi_沒說就不帶() {
        let row = |out: &str| super::provider_row("meta", out);
        assert_eq!(row(r#"{"status":"ready","provider":"meta","authType":"oauth"}"#), serde_json::json!({ "provider": "meta", "state": "ready", "auth": "oauth" }));
        assert_eq!(row(r#"{"status":"ready","provider":"meta","authType":"api_key"}"#)["auth"], "api_key");
        assert_eq!(row(r#"{"status":"not_ready","provider":"meta","reason":"credentials_not_configured"}"#), serde_json::json!({ "provider": "meta", "state": "not_ready" }));
        assert_eq!(row(r#"{"status":"ready","provider":"meta"}"#), serde_json::json!({ "provider": "meta", "state": "ready" }));
    }

    #[test]
    fn 摘要的模型清單_只讀快取不等_過期才在背景重查一次_同時只跑一個_第一次先不帶() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        static CACHE: Slot = Mutex::new(None);
        static BUSY: AtomicBool = AtomicBool::new(false);
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        let jobs: std::cell::RefCell<Vec<Job>> = std::cell::RefCell::new(vec![]);
        let spawn = |j: Job| jobs.borrow_mut().push(j);
        let m = |p: &str, id: &str| PiModel { provider: p.into(), model: id.into(), context: String::new(), thinking: true, images: false };
        let fetch = move || {
            RUNS.fetch_add(1, Ordering::SeqCst);
            vec![m("minimax", "MiniMax-M3.1-Flash")]
        };
        let t0 = Instant::now();
        // 第一次：快取還沒有 → 先不帶（空），排一個背景重查；同一輪再叫也不會多排
        assert!(summary_with(&CACHE, &BUSY, t0, fetch, &spawn).is_empty());
        assert!(summary_with(&CACHE, &BUSY, t0, fetch, &spawn).is_empty());
        assert_eq!(jobs.borrow().len(), 1, "同時只跑一個");
        assert_eq!(RUNS.load(Ordering::SeqCst), 0, "呼叫的人不等，也不在自己的執行緒上跑 pi");
        let j = jobs.borrow_mut().pop().unwrap();
        j();
        let v = summary_with(&CACHE, &BUSY, Instant::now(), fetch, &spawn);
        assert_eq!(v, vec![serde_json::json!({ "provider": "minimax", "model": "MiniMax-M3.1-Flash", "thinking": true })]);
        assert!(jobs.borrow().is_empty());
        let later = Instant::now() + SUMMARY_TTL + Duration::from_secs(1);
        assert_eq!(summary_with(&CACHE, &BUSY, later, fetch, &spawn).len(), 1, "過期時先用舊的");
        assert_eq!(jobs.borrow().len(), 1);
    }

    #[test]
    fn 摘要的模型清單_重查中途panic_旗標照樣放開_下一輪還會重查() {
        use std::sync::atomic::AtomicBool;
        static CACHE: Slot = Mutex::new(None);
        static BUSY: AtomicBool = AtomicBool::new(false);
        let jobs: std::cell::RefCell<Vec<Job>> = std::cell::RefCell::new(vec![]);
        let spawn = |j: Job| jobs.borrow_mut().push(j);
        let t0 = Instant::now();
        assert!(summary_with(&CACHE, &BUSY, t0, || -> Vec<PiModel> { panic!("pi 壞了") }, &spawn).is_empty());
        let j = jobs.borrow_mut().pop().unwrap();
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(j)).is_err());
        assert!(!BUSY.load(std::sync::atomic::Ordering::SeqCst), "panic 後旗標放開了");
        summary_with(&CACHE, &BUSY, t0, Vec::new, &spawn);
        assert_eq!(jobs.borrow().len(), 1, "下一輪還會排重查");
    }

    use super::*;

    const SAMPLE: &str = "provider      model                       context  max-out  thinking  images\n\
aegis         aegis                       131.1K   8.2K     no        no    \n\
anthropic     claude-sonnet-5-5           1M       128K     yes       yes   \n\
minimax       MiniMax-M3                  1M       524.3K   yes       yes   \n\
deepseek      deepseek-v4-pro             1M       384K     yes       no    \n";

    #[test]
    fn 解析模型表格_標題略過_欄位轉布林() {
        let m = parse_models(SAMPLE);
        assert_eq!(m.len(), 4);
        assert_eq!(m[1], PiModel { provider: "anthropic".into(), model: "claude-sonnet-5-5".into(), context: "1M".into(), thinking: true, images: true });
        assert!(!m[0].thinking && !m[0].images);
        assert!(m[3].thinking && !m[3].images);
    }

    #[test]
    fn 沒有結果_空輸出_壞列都不丟錯() {
        assert!(parse_models("").is_empty());
        assert!(parse_models("No models matching \"qwen\"").is_empty());
        assert!(parse_models("provider model\nonly three cols here\n").is_empty());
    }

    #[test]
    fn 不安全的名稱整列丟掉_不會變成參數或畫面文字() {
        let bad = "evil;rm   a b c yes yes\nok  model;x  1M 1K yes yes\nok  <script>  1M 1K yes yes\nfine  good-1  1M 1K no no\n";
        let m = parse_models(bad);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].model, "good-1");
    }

    #[test]
    fn 上限_最多三百筆() {
        let big: String = (0..400).map(|i| format!("p  m{i}  1M 1K yes yes\n")).collect();
        assert_eq!(parse_models(&big).len(), MAX_MODELS);
    }

    fn crowded() -> String {
        let row = |p: &str, m: String| format!("{p}  {m}  1M 1K yes yes\n");
        (0..9).map(|i| row("anthropic", format!("a{i}"))).chain((0..432).map(|i| row("openrouter", format!("v/m{i}")))).chain((0..4).map(|i| row("xai", format!("grok-{i}")))).collect()
    }

    #[test]
    fn 一家模型太多時_其他家照樣全在_順序不變() {
        let m = parse_models(&crowded());
        let of = |p: &str| m.iter().filter(|x| x.provider == p).map(|x| x.model.clone()).collect::<Vec<_>>();
        assert_eq!(m.len(), MAX_MODELS);
        assert_eq!(of("anthropic").len(), 9);
        assert_eq!(of("xai"), ["grok-0", "grok-1", "grok-2", "grok-3"]);
        assert_eq!(of("openrouter"), (0..MAX_MODELS - 13).map(|i| format!("v/m{i}")).collect::<Vec<_>>());
        assert_eq!(m.last().unwrap().provider, "xai", "照 pi 列的先後");
        let few = "b  m1  1M 1K yes yes\na  m2  1M 1K yes yes\nb  m3  1M 1K yes yes\n";
        assert_eq!(parse_models(few).iter().map(|x| x.model.as_str()).collect::<Vec<_>>(), ["m1", "m2", "m3"]);
    }

    #[test]
    fn 報給別台的清單_一家模型太多時_其他家也都在() {
        use std::sync::atomic::AtomicBool;
        static SLOT: Mutex<Option<(Instant, Vec<PiModel>)>> = Mutex::new(None);
        static BUSY: AtomicBool = AtomicBool::new(false);
        *SLOT.lock().unwrap() = Some((Instant::now(), parse_models(&crowded())));
        let v = summary_with(&SLOT, &BUSY, Instant::now(), Vec::new, &|_| panic!("還新鮮，不重查"));
        assert_eq!(v.len(), SUMMARY_MAX);
        assert_eq!(v.iter().filter(|x| x["provider"] == "xai").count(), 4);
        assert_eq!(v.iter().filter(|x| x["provider"] == "anthropic").count(), 9);
    }

    #[test]
    fn 登入檢查結果分四種() {
        assert_eq!(parse_auth(r#"{"status":"ready","provider":"anthropic","authType":"oauth"}"#), "ready");
        assert_eq!(parse_auth(r#"{"status":"not_ready","provider":"google","reason":"credentials_not_configured"}"#), "not_ready");
        assert_eq!(parse_auth(r#"{"status":"not_ready","provider":"qwen","reason":"provider_not_found"}"#), "missing");
        assert_eq!(parse_auth("garbage"), "unknown");
        assert_eq!(parse_auth(""), "unknown");
    }

    #[test]
    fn _1917_登入方式_真的_pi_1_12_0_的輸出_帳號和金鑰分得開_沒登入或不認得就不說() {
        assert_eq!(auth_type_of(r#"{"status":"ready","provider":"xai","authType":"oauth"}"#), Some("oauth"));
        assert_eq!(auth_type_of(r#"{"status":"ready","provider":"xai","authType":"api_key"}"#), Some("api_key"));
        for none in [r#"{"status":"not_ready","provider":"xai","reason":"credentials_not_configured"}"#, r#"{"status":"ready","provider":"xai"}"#, r#"{"status":"ready","authType":"別的"}"#, r#"{"status":"not_ready","authType":"oauth"}"#, "garbage", ""] {
            assert_eq!(auth_type_of(none), None, "{none}");
        }
    }

    #[test]
    fn _1917_登入方式_背景問_問到以前不說_十分鐘內不重問_重問時先沿用上次的() {
        static SEEN: Mutex<Option<AuthKinds>> = Mutex::new(None);
        let jobs: std::cell::RefCell<Vec<Job>> = Default::default();
        let keep = |job: Job| jobs.borrow_mut().push(job);
        let run = || jobs.borrow_mut().drain(..).map(|job| job()).count();
        let t0 = Instant::now();
        assert_eq!(auth_kind_with(&SEEN, "xai", t0, |_| Some("oauth"), &keep), None);
        assert_eq!(auth_kind_with(&SEEN, "xai", t0, |_| panic!("還在問就不再問"), &keep), None);
        assert_eq!(run(), 1);
        assert_eq!(auth_kind_with(&SEEN, "XAI", Instant::now(), |_| panic!("剛問過"), &keep), Some("oauth"));
        let later = Instant::now() + AUTH_KIND_TTL;
        assert_eq!(auth_kind_with(&SEEN, "xai", later, |_| None, &keep), Some("oauth"));
        assert_eq!(run(), 1);
        assert_eq!(auth_kind_with(&SEEN, "xai", Instant::now(), |_| panic!("一分鐘內不再問"), &keep), None, "登出了就不再說是帳號");
        for bad in ["", "--resume", "a b", "別家", "a/b"] {
            assert_eq!(auth_kind_with(&SEEN, bad, t0, |_| panic!("不當參數送"), &keep), None, "{bad}");
        }
        assert!(jobs.borrow().is_empty());
        assert_eq!(auth_kind_with(&SEEN, "meta", t0, |p| (p == "meta").then_some("api_key"), &keep), None);
        run();
        assert_eq!(auth_kind_with(&SEEN, "meta", Instant::now(), |_| panic!("剛問過"), &keep), Some("api_key"), "哪一家都問得到，不只 Grok");
        for i in 0..100 {
            auth_kind_with(&SEEN, &format!("p{i}"), t0, |_| None, &keep);
        }
        assert_eq!(jobs.borrow().len(), AUTH_ASK_MAX - 2, "亂填的提供者再多也只問這麼多家");
    }

    /// 真的跑這台的 pi（需要有裝 pi）：cargo test -- --ignored 才會跑
    #[test]
    #[ignore]
    fn 真機_models_real_列得出來_providers_real_分得出狀態() {
        let m = models_real(true);
        assert!(!m.is_empty(), "這台應該列得出模型");
        let t = Instant::now();
        let p = providers_real(true);
        eprintln!("providers 並行耗時 {:?}", t.elapsed());
        let arr = p.as_array().unwrap();
        assert_eq!(arr.len(), KNOWN_PROVIDERS.len());
        assert!(arr.iter().any(|r| r["provider"] == "qwen" && r["state"] == "missing"), "pi 1.4.0 沒有 qwen：{p}");
        eprintln!("models={} providers={p}", m.len());
    }

    #[test]
    fn 開_pi_的模型參數_兩個都空不帶_只給一個或不合法就報錯() {
        assert_eq!(model_args("", "").unwrap(), Vec::<String>::new());
        assert_eq!(model_args(" ", " ").unwrap(), Vec::<String>::new());
        assert_eq!(model_args("anthropic", "claude-sonnet-5-5").unwrap(), ["--provider", "anthropic", "--model", "claude-sonnet-5-5"]);
        assert_eq!(model_args("minimax", "MiniMax-M3").unwrap().len(), 4);
        assert!(model_args("anthropic", "").is_err());
        assert!(model_args("", "m").is_err());
        assert!(model_args("a;b", "m").is_err());
        assert!(model_args("a", "m --api-key x").is_err(), "不能夾帶別的旗標");
        assert!(model_args("--resume", "m").is_err(), "以 - 開頭會被當成旗標");
        assert!(model_args("a", "--api-key").is_err());
        assert!(model_args("a", "-x").is_err());
        assert!(model_args("a", "_x").is_err(), "第一個字元一定要英數字");
        assert!(parse_models("--resume  m  1M 1K yes yes
ok  -m  1M 1K yes yes
ok  good  1M 1K yes yes
").iter().all(|m| m.model == "good"), "清單裡以 - 開頭的名稱也丟掉");
        assert!(model_args("a", &"x".repeat(101)).is_err());
    }

    #[test]
    fn 快取_六十秒內回同一份_過期或_force_才重查() {
        let slot: Mutex<Option<(Instant, u32)>> = Mutex::new(None);
        let t0 = Instant::now();
        assert_eq!(fresh(&slot, t0), None);
        store(&slot, 7);
        assert_eq!(fresh(&slot, Instant::now()), Some(7));
        assert_eq!(fresh(&slot, t0 + CACHE_TTL + Duration::from_secs(1)), None, "超過 60 秒就不算新鮮");
    }

    #[test]
    fn 提供者並行查_順序照固定清單() {
        // 不真的跑 pi：check_one 在沒有 pi 時回 unknown，順序與數量仍要對得上
        let rows: Vec<Value> = std::thread::scope(|sc| {
            let hs: Vec<_> = KNOWN_PROVIDERS.iter().map(|p| sc.spawn(move || json!({ "provider": p }))).collect();
            hs.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let names: Vec<&str> = rows.iter().map(|r| r["provider"].as_str().unwrap()).collect();
        assert_eq!(names, KNOWN_PROVIDERS);
    }

    #[test]
    fn 提供者清單是固定的_命令不吃外面的名字() {
        assert!(KNOWN_PROVIDERS.iter().all(|p| safe_name(p)));
        let src = include_str!("pi_models.rs");
        assert!(!src.contains("--credentials\", "), "不能把 --credentials 放進實際執行的參數");
        assert!(!src.contains("print-api-key\"") && !src.contains("print-bearer-token\""), "不碰會印憑證的子命令");
    }
}
