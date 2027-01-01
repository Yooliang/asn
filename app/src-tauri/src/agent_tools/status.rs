use super::catalog::{offered_tools, ToolDef};
use super::doors::{by_program, Newest};
use super::models;
use crate::agent_setup::net::{Fetch, TimedFetch};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const LATEST_TTL: Duration = Duration::from_secs(6 * 3600);
pub const LATEST_FAIL_TTL: Duration = Duration::from_secs(60);
pub(super) const LOGIN_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ToolStatusRow {
    pub id: String,
    pub installed: bool,
    /// 讀到的版本號；沒裝、讀不到都是空字串
    pub version: String,
    /// "latest"（已是最新版）／"behind"（有新版）／"unknown"（暫時查不到）
    pub version_state: String,
    /// 有新版時才有值
    pub latest: String,
    /// "in"（已登入）／"out"（沒有登入）／"unknown"（查不到）
    pub login: String,
    /// 已登入的家數（只有 pi 可以同時登入好幾家；其他是 0）
    pub login_count: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolsStatusSnapshot {
    pub checked_at: String,
    pub tools: Vec<ToolStatusRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VersionState {
    Latest,
    Behind,
    Unknown,
}

impl VersionState {
    fn as_str(self) -> &'static str {
        match self {
            VersionState::Latest => "latest",
            VersionState::Behind => "behind",
            VersionState::Unknown => "unknown",
        }
    }
}

/// `數字.數字.數字` → 三個數字；其他格式（少一段、多一段、帶字母、空字串）一律 None
fn triple(v: &str) -> Option<[u64; 3]> {
    if !crate::agent_setup::verified_install::valid_version(v) {
        return None;
    }
    let mut it = v.split('.').map(|p| p.parse::<u64>().ok());
    Some([it.next()??, it.next()??, it.next()??])
}

/// 已安裝的版本跟官方最新版比：最新版較大才是「有新版」；相等或安裝的較新（例如測試版）都算「已是最新版」；
/// 任何一邊看不懂就是「暫時查不到」，不猜
pub fn compare_versions(installed: &str, latest: &str) -> VersionState {
    match (triple(installed), triple(latest)) {
        (Some(a), Some(b)) if b > a => VersionState::Behind,
        (Some(_), Some(_)) => VersionState::Latest,
        _ => VersionState::Unknown,
    }
}

/// 最新版的快取：成功記 6 小時、失敗只記 1 分鐘；`force` 略過快取
#[derive(Default)]
pub struct LatestCache {
    map: Mutex<HashMap<String, (Instant, Option<String>)>>,
}

impl LatestCache {
    /// 這家的最新版；快取還新鮮就直接回，否則呼叫 `fetch`（網路只在這裡發生）。失敗回 None 並把原因寫進記錄
    pub fn get(&self, id: &str, now: Instant, force: bool, fetch: impl FnOnce() -> Result<String, String>) -> Option<String> {
        if !force {
            let g = self.map.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, v)) = g.get(id) {
                let ttl = if v.is_some() { LATEST_TTL } else { LATEST_FAIL_TTL };
                if now.saturating_duration_since(*at) < ttl {
                    return v.clone();
                }
            }
        }
        let v = match fetch() {
            Ok(v) => Some(v),
            Err(e) => {
                elog!("[ASN] 查最新版失敗（畫面顯示「暫時查不到」）：{}", latest_failed(id, &e));
                None
            }
        };
        self.map.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), (now, v.clone()));
        v
    }
}

fn latest_failed(id: &str, why: &str) -> String {
    format!("{id} {}", models::mask_reason(why))
}

static CACHE: std::sync::LazyLock<LatestCache> = std::sync::LazyLock::new(LatestCache::default);

pub fn latest_for(cache: &LatestCache, id: &str, now: Instant, force: bool, fetch: &dyn Fetch) -> Option<String> {
    use crate::agent_setup::npm_install;
    match by_program(id)?.newest.as_ref()? {
        Newest::Page(ask) => cache.get(id, now, force, || ask(fetch)),
        Newest::Npm => cache.get(id, now, force, || npm_install::of(id).map_or_else(|| Err("沒有官方來源".into()), |npm| npm_install::latest_version(fetch, npm))),
        Newest::Program(_) => None,
    }
}

pub fn version_view(installed: &str, latest: Option<&str>) -> (VersionState, String) {
    let Some(l) = latest else { return (VersionState::Unknown, String::new()) };
    let s = compare_versions(installed, l);
    (s, if s == VersionState::Behind { l.to_string() } else { String::new() })
}

pub type Login = (&'static str, u32);

pub(super) const NOT_NEEDED: &str = "not_needed";
pub(super) const UNKNOWN: Login = ("unknown", 0);

fn own_args(tool: &str) -> Option<&'static [&'static str]> {
    crate::launch::profiles::OWN_PROGRAMS.into_iter().find(|(_, _, program, _)| *program == tool).map(|(.., args)| args)
}

pub(super) fn own_login(tool: &str) -> Login {
    let (Some(args), Some(exe)) = (own_args(tool), super::resolve_binary(tool)) else { return UNKNOWN };
    login_of(super::acp_login::logged_in(&exe, args, LOGIN_TIMEOUT))
}

pub fn login_for(id: &str, force: bool) -> Login {
    by_program(id).map_or(UNKNOWN, |door| (door.login)(force))
}

pub(super) fn login_of(answer: Option<bool>) -> Login {
    match answer {
        Some(true) => ("in", 0),
        Some(false) => ("out", 0),
        None => UNKNOWN,
    }
}

fn row_for(d: &ToolDef, force: bool, fetch: &(dyn Fetch + Sync), cache: &LatestCache) -> ToolStatusRow {
    let det = super::detect_row(d);
    let r = ToolStatusRow { id: d.id.clone(), installed: det.binary_found, version: det.version.clone(), version_state: "unknown".into(), latest: String::new(), login: "unknown".into(), login_count: 0 };
    if det.binary_found { ask_both(r, force, fetch, cache) } else { r }
}

fn ask_both(mut r: ToolStatusRow, force: bool, fetch: &(dyn Fetch + Sync), cache: &LatestCache) -> ToolStatusRow {
    let id = r.id.clone();
    let ask_newest = || match by_program(&id).and_then(|door| door.newest.as_ref()) {
        Some(Newest::Program(ask)) => cache.get(&id, Instant::now(), force, ask),
        _ => latest_for(cache, &id, Instant::now(), force, fetch),
    };
    let (newest, (login, n)) = std::thread::scope(|s| {
        let login = s.spawn(|| login_for(&id, force));
        let newest = ask_newest();
        let login = login.join().unwrap_or_else(|_| {
            elog!("[ASN] the sign-in check of {id} stopped halfway");
            UNKNOWN
        });
        (newest, login)
    });
    let (vs, latest) = version_view(&r.version, newest.as_deref());
    r.version_state = vs.as_str().into();
    r.latest = latest;
    r.login = login.into();
    r.login_count = n;
    r
}

pub fn status_snapshot(force: bool, fetch: &(dyn Fetch + Sync), cache: &LatestCache) -> ToolsStatusSnapshot {
    let defs = offered_tools();
    let rows = std::thread::scope(|s| {
        let jobs: Vec<_> = defs.iter().map(|d| (*d, s.spawn(move || row_for(d, force, fetch, cache)))).collect();
        jobs.into_iter()
            .map(|(d, h)| h.join().unwrap_or_else(|_| ToolStatusRow { id: d.id.clone(), installed: false, version: String::new(), version_state: "unknown".into(), latest: String::new(), login: "unknown".into(), login_count: 0 }))
            .collect()
    });
    ToolsStatusSnapshot { checked_at: super::checked_at(), tools: rows }
}

/// 真的環境的版本與登入狀態；`force`＝使用者按了「重新檢查」，略過最新版與 pi 的快取
pub fn status_here(force: bool) -> ToolsStatusSnapshot {
    status_snapshot(force, &TimedFetch, &CACHE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;
    use std::io::Write;

    /// 假的官方網站：依網址回固定內容，沒放的網址回錯；記下每次請求（測試不連真網路）
    #[derive(Default)]
    struct FakeFetch {
        pages: HashMap<String, Result<String, String>>,
        log: RefCell<Vec<String>>,
    }
    impl Fetch for FakeFetch {
        fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
            self.log.borrow_mut().push(url.to_string());
            self.pages.get(url).cloned().unwrap_or_else(|| Err("沒有這一頁".into()))
        }
        fn download(&self, _u: &str, _o: &mut dyn Write, _m: u64) -> Result<u64, String> {
            panic!("查最新版不該下載任何檔案")
        }
    }
    const CLAUDE_URL: &str = "https://downloads.claude.ai/claude-code-releases/stable";
    const CODEX_URL: &str = "https://releases.openai.com/codex/channels/latest";

    fn codex_body(tag: &str) -> String {
        json!({ "tag_name": tag, "assets": [] }).to_string()
    }
    fn fake(claude: Result<&str, &str>, codex: Result<String, &str>) -> FakeFetch {
        let mut f = FakeFetch::default();
        f.pages.insert(CLAUDE_URL.into(), claude.map(String::from).map_err(String::from));
        f.pages.insert(CODEX_URL.into(), codex.map_err(String::from));
        f
    }

    #[test]
    fn _1918_grok_沒按重新檢查就用記著的清單_按了才重問() {
        let row = || ToolStatusRow { id: "grok".into(), installed: true, version: "1.0.100".into(), version_state: "unknown".into(), latest: String::new(), login: "unknown".into(), login_count: 0 };
        let cache = LatestCache::default();
        cache.get("grok", Instant::now(), false, || Ok("1.0.116".into()));
        let kept = |_| {
            models::remember(models::Vendor::Grok, models::VendorModels::unavailable(models::Vendor::Grok, models::Code::NotLoggedIn, ""));
            let r = ask_both(row(), false, &TimedFetch, &cache);
            (r.login == "out").then_some((r.version_state, r.latest))
        };
        assert_eq!((0..20).find_map(kept), Some(("behind".into(), "1.0.116".into())));
        if super::super::resolve_binary("grok").is_none() {
            let asked = ask_both(row(), true, &TimedFetch, &cache);
            assert_eq!((asked.login.as_str(), asked.version_state.as_str()), ("unknown", "unknown"));
        }
    }

    #[test]
    fn _1918_查最新版失敗的原因_寫進記錄前先遮() {
        let line = latest_failed("grok", "cannot open /home/alice/.grok for alice@example.com");
        assert!(line.contains("grok") && line.contains("cannot open") && !line.contains("alice"), "{line}");
    }

    #[test]
    fn 版本比較_相等_較舊_較新_看不懂() {
        assert_eq!(compare_versions("2.0.31", "2.0.31"), VersionState::Latest);
        assert_eq!(compare_versions("0.46.0", "0.48.0"), VersionState::Behind);
        assert_eq!(compare_versions("0.9.0", "0.10.0"), VersionState::Behind, "按數字比、不是按字串比");
        assert_eq!(compare_versions("1.0.0", "0.99.9"), VersionState::Latest, "安裝的比官方新（測試版）不叫有新版");
        for bad in ["", "2.0", "2.0.31.1", "v2.0.31", "2.0.x", "latest", "2.0.31-beta"] {
            assert_eq!(compare_versions(bad, "2.0.31"), VersionState::Unknown, "安裝版 {bad:?}");
            assert_eq!(compare_versions("2.0.31", bad), VersionState::Unknown, "最新版 {bad:?}");
        }
    }

    #[test]
    fn 有新版才帶版本號_查不到絕不說過期() {
        assert_eq!(version_view("0.46.0", Some("0.48.0")), (VersionState::Behind, "0.48.0".into()));
        assert_eq!(version_view("2.0.31", Some("2.0.31")), (VersionState::Latest, String::new()));
        assert_eq!(version_view("0.46.0", None), (VersionState::Unknown, String::new()), "查不到最新版：不是過期、也不是最新");
        assert_eq!(version_view("", Some("0.48.0")), (VersionState::Unknown, String::new()), "讀不到本機版本");
    }

    #[test]
    fn 各家查最新版_用安裝流程同一套解析() {
        let cache = LatestCache::default();
        let f = fake(Ok("2.0.31\n"), Ok(codex_body("rust-v0.48.0")));
        let t = Instant::now();
        assert_eq!(latest_for(&cache, "claude", t, false, &f).as_deref(), Some("2.0.31"));
        assert_eq!(latest_for(&cache, "codex", t, false, &f).as_deref(), Some("0.48.0"));
        let before = f.log.borrow().len();
        assert_eq!(latest_for(&cache, "grok", t, false, &f), None);
        assert_eq!(f.log.borrow().len(), before);
        assert!(f.log.borrow().iter().all(|u| u == CLAUDE_URL || u == CODEX_URL), "{:?}", f.log.borrow());
    }

    #[test]
    fn _1918_從_npm_裝的都會去問有沒有新版_grok_問它自己() {
        let ours: Vec<_> = crate::agent_tools::catalog::tools().iter().filter(|d| crate::agent_setup::npm_install::of(&d.id).is_some() && d.id != "grok").collect();
        assert!(ours.iter().any(|d| d.id == "pi"));
        for d in ours {
            let f = fake(Ok("2.0.31"), Ok(codex_body("rust-v0.48.0")));
            latest_for(&LatestCache::default(), &d.id, Instant::now(), false, &f);
            assert!(!f.log.borrow().is_empty(), "{} 沒去問", d.id);
        }
    }

    #[test]
    fn 網路失敗_逾時_亂字串都是查不到() {
        let t = Instant::now();
        for (why, claude, codex) in [
            ("網路失敗", Err("連不上官方下載網站"), Err("連不上官方下載網站")),
            ("逾時", Err("連不上官方下載網站：operation timed out"), Err("下載中斷：timed out")),
            ("亂字串", Ok("<html>oops</html>"), Ok("not json".to_string())),
            ("版本格式不對", Ok("latest"), Ok(codex_body("rust-v1.2"))),
            ("沒有標籤", Ok("2.0"), Ok("{}".to_string())),
        ] {
            let cache = LatestCache::default();
            let f = fake(claude, codex);
            assert_eq!(latest_for(&cache, "claude", t, false, &f), None, "{why}：claude");
            assert_eq!(latest_for(&cache, "codex", t, false, &f), None, "{why}：codex");
            assert_eq!(version_view("2.0.31", latest_for(&cache, "claude", t, true, &f).as_deref()).0, VersionState::Unknown, "{why}：畫面不該說過期");
        }
    }

    #[test]
    fn 快取_六小時內不重抓_重新檢查略過_失敗只記一分鐘() {
        let cache = LatestCache::default();
        let f = fake(Ok("2.0.31"), Ok(codex_body("rust-v0.48.0")));
        let t0 = Instant::now();
        let n = || f.log.borrow().iter().filter(|u| *u == CLAUDE_URL).count();
        assert_eq!(latest_for(&cache, "claude", t0, false, &f).as_deref(), Some("2.0.31"));
        assert_eq!(n(), 1);
        assert_eq!(latest_for(&cache, "claude", t0 + Duration::from_secs(5 * 3600), false, &f).as_deref(), Some("2.0.31"));
        assert_eq!(n(), 1, "6 小時內不重抓");
        assert_eq!(latest_for(&cache, "claude", t0 + Duration::from_secs(5 * 3600), true, &f).as_deref(), Some("2.0.31"));
        assert_eq!(n(), 2, "重新檢查略過快取");
        latest_for(&cache, "claude", t0 + Duration::from_secs(5 * 3600 + 6 * 3600 + 1), false, &f);   // 5 小時那次重新檢查重新記了時間，所以從那時起算 6 小時
        assert_eq!(n(), 3, "過了 6 小時重抓");
        // 失敗：1 分鐘內不狂打，過了就再試；之後恢復就拿得到
        let cache = LatestCache::default();
        let bad = fake(Err("連不上"), Err("連不上"));
        latest_for(&cache, "claude", t0, false, &bad);
        latest_for(&cache, "claude", t0 + Duration::from_secs(30), false, &bad);
        assert_eq!(bad.log.borrow().len(), 1, "失敗 1 分鐘內不重打");
        latest_for(&cache, "claude", t0 + Duration::from_secs(61), false, &bad);
        assert_eq!(bad.log.borrow().len(), 2);
    }

    #[test]
    fn _3410_自己開成夥伴的程式_用同一種問法問它登入了沒_別家不走這條() {
        for tool in ["mcode", "muse"] {
            assert_eq!(own_args(tool), Some(&["acp"][..]), "{tool}");
        }
        for tool in ["claude", "codex", "agy", "grok", "pi"] {
            assert_eq!(own_args(tool), None, "{tool}");
        }
    }

    #[test]
    fn 查不到登入的那一家_就說查不到() {
        assert_eq!(login_for("agy", false), ("unknown", 0));
    }

    #[cfg(unix)]
    #[test]
    fn _9545_問登入_每一家問的是自己的程式_看的是自己的回答() {
        use crate::nowin::NoWindow;
        const CHILD: &str = "TOOL_DOORS_TEST_CHILD";
        if std::env::var_os(CHILD).is_some() {
            assert_eq!([login_for("claude", false), login_for("codex", false)], [("out", 0), ("in", 0)]);
            assert_eq!(login_for("muse", false), ("in", 0));
            let (told, ready) = login_for("pi", false);
            assert!(told == "in" && ready > 1, "{told} {ready}");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let recorded: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
        let acp = format!("echo '{}'; echo '{}'; cat >/dev/null", recorded["initialize"], recorded["session_list_logged_in"]);
        for (program, answer) in [("pi", r#"echo '{"status":"ready"}'"#), ("muse", acp.as_str()), ("claude", "[ \"$1 $2\" = 'auth status' ] && echo '{\"loggedIn\":false}'"), ("codex", "[ \"$1 $2\" = 'login status' ]")] {
            let exe = dir.path().join(program);
            std::fs::write(&exe, format!("#!/bin/sh\n{answer}\n")).unwrap();
            std::fs::set_permissions(&exe, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        }
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .no_window()
            .args(["agent_tools::status::tests::_9545_問登入_每一家問的是自己的程式_看的是自己的回答", "--exact", "--nocapture"])
            .envs([("ASN_MOCK_BIN_DIR", dir.path().as_os_str()), ("HOME", dir.path().as_os_str()), (CHILD, "1".as_ref())])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn 守門_三個網址都是安裝流程已在用的官方網址() {
        let f = fake(Ok("2.0.31"), Ok(codex_body("rust-v0.48.0")));
        let t = Instant::now();
        let cache = LatestCache::default();
        latest_for(&cache, "claude", t, true, &f);
        latest_for(&cache, "codex", t, true, &f);
        latest_for(&cache, "agy", t, true, &f);
        let log = f.log.borrow();
        assert_eq!(log.len(), 3);
        assert!(log[2].starts_with("https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/"), "{}", log[2]);
    }
}
