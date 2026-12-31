//! 本機身分：節點代號、節點金鑰、anon 金鑰、BASE_URL。判定順序：
//! 節點＝ASN_RELAY_ID（舊名 IRORI_RELAY_ID）→ ~/.asn/node → 橋正在跑的 machine-<ID> → 唯一有金鑰檔的 machine-<ID>。
//! 金鑰＝ASN_RELAY_KEY（舊名 IRORI_RELAY_KEY）→ ~/.asn/<節點>.key（舊資料夾 ~/.irori-relay 仍讀得到，見 home.rs）。金鑰只在 Rust 記憶體，絕不進 log、不傳前端。
use crate::heartbeat::pid_alive;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_URL: &str = "https://relay.myasn.app";
pub const LEGACY_URL: &str = "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay";
const OFFICIAL_RELAY_HOST: &str = "relay.myasn.app";

pub fn official_hosts() -> [String; 2] {
    [OFFICIAL_RELAY_HOST.to_string(), format!("{}.supabase.co", BUILTIN_ANON[0].0)]
}

pub fn home_dir() -> PathBuf {
    #[cfg(target_os = "android")]
    {
        crate::android::files_dir()
    }
    #[cfg(not(target_os = "android"))]
    {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default()
    }
}
/// 使用者資料夾（金鑰、節點代號、橋的工作資料夾）：經單一解析函式（`home.rs`）：ASN_HOME → ~/.asn → 舊的 ~/.irori-relay
pub fn relay_home() -> PathBuf {
    crate::home::resolve().primary
}
pub fn work_dir(relay_home: &Path, node: &str) -> PathBuf {
    relay_home.join(format!("machine-{node}"))
}

static LEGACY_URL_MIGRATION_LOGGED: std::sync::Once = std::sync::Once::new();

pub fn base_url(env: Option<String>) -> String {
    base_url_with_log(env, &|msg| {
        LEGACY_URL_MIGRATION_LOGGED.call_once(|| elog!("{msg}"));
    })
}

fn base_url_with_log(env: Option<String>, log: &dyn Fn(&str)) -> String {
    let url = env.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| DEFAULT_URL.to_string());
    let url = url.trim().trim_end_matches('/');
    if is_legacy_default(url) {
        log(&format!("後台網址存的是舊預設值 {LEGACY_URL}，這台改用 {DEFAULT_URL}；自訂網址不受影響"));
        return DEFAULT_URL.to_string();
    }
    url.to_string()
}

fn is_legacy_default(url: &str) -> bool {
    same_site(url, LEGACY_URL)
}

pub(crate) fn is_default_url(url: &str) -> bool {
    same_site(url, DEFAULT_URL)
}

fn same_site(url: &str, site: &str) -> bool {
    let Some(rest) = url.get(..8).filter(|p| p.eq_ignore_ascii_case("https://")).map(|_| &url[8..]) else { return false };
    let (authority, tail) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    let host = authority.strip_suffix(":443").unwrap_or(authority);
    let path = &tail[..tail.find(['?', '#']).unwrap_or(tail.len())];
    let want = site.strip_prefix("https://").unwrap_or(site);
    let (want_host, want_path) = want.split_at(want.find('/').unwrap_or(want.len()));
    host.eq_ignore_ascii_case(want_host) && path.trim_end_matches('/') == want_path
}

pub fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 32 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn nodes_in(relay_home: &Path) -> Vec<(String, PathBuf)> {
    fs::read_dir(relay_home)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some((e.file_name().to_str()?.strip_prefix("machine-")?.to_string(), e.path())))
        .filter(|(id, _)| valid_id(id))
        .collect()
}

pub fn has_key(relay_home: &Path, node: &str) -> bool {
    relay_home.join(format!("{node}.key")).exists()
}

pub fn machine_node(relay_home: &Path, env_id: Option<String>, alive: impl Fn(u32) -> bool) -> Result<String, String> {
    if let Some(v) = env_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        return Ok(v);
    }
    if let Ok(v) = fs::read_to_string(relay_home.join("node")) {
        let v = v.trim();
        if !v.is_empty() {
            return Ok(v.to_string());
        }
    }
    let ids: Vec<String> = nodes_in(relay_home).into_iter().map(|(id, _)| id).collect();
    let live: Vec<&String> = ids
        .iter()
        .filter(|id| {
            fs::read_to_string(work_dir(relay_home, id).join("bridge.pid"))
                .ok()
                .and_then(|s| s.trim().parse::<u32>().ok())
                .map(&alive)
                .unwrap_or(false)
        })
        .collect();
    if live.len() == 1 {
        return Ok(live[0].clone());
    }
    let keyed: Vec<&String> = ids.iter().filter(|id| has_key(relay_home, id)).collect();
    if keyed.len() == 1 {
        return Ok(keyed[0].clone());
    }
    let cand = if !live.is_empty() { live } else if !keyed.is_empty() { keyed } else { ids.iter().collect() };
    Err(unknown_node(relay_home, &cand))
}

fn unknown_node(relay_home: &Path, cand: &[&String]) -> String {
    let file = relay_home.join("node");
    if cand.is_empty() {
        return format!("這台還沒有登入過 ASN（{} 沒有節點代號）：有畫面的電腦請打開 ASN 登入，沒有畫面的主機請執行 asn-bridge login", file.display());
    }
    let ids = cand.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("、");
    format!("分不出這台要用哪一個節點（找到：{ids}）：請把要用的那一個寫進 {}，或用環境變數 ASN_RELAY_ID 指定", file.display())
}

pub fn read_key(relay_home: &Path, node: &str, env_key: Option<String>) -> Result<String, String> {
    let aead = crate::secret_file::platform_aead();
    read_key_with(relay_home, node, env_key, aead.as_deref())
}

/// 讀節點金鑰：手機的金鑰檔是金鑰庫加密的；Windows 0.2.20 起讀得懂 DPAPI 加密的（要不要改存成加密看 secret_file.rs 的開關）；
/// 舊的明文檔照舊讀出。Linux 原樣讀
pub fn read_key_with(relay_home: &Path, node: &str, env_key: Option<String>, aead: Option<&dyn crate::android_keywrap::Aead>) -> Result<String, String> {
    if let Some(k) = env_key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        return Ok(k);
    }
    let path = relay_home.join(format!("{node}.key"));
    let missing = || format!("找不到機器金鑰 {}", path.display());
    match crate::secret_file::read_node_key(&path, node, aead) {
        Ok(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(missing),
        Err(crate::secret_file::ReadErr::Unseal(e)) => {
            elog!("{}", crate::secret_file::unseal_fail_line("節點金鑰", &e));
            Err(crate::secret_file::NODE_KEY_UNSEAL_MSG.to_string())
        }
        Err(_) => Err(missing()),
    }
}

/// 內建新後台的 anon 公開金鑰（公開金鑰，任何網頁前端都看得到）
pub const BUILTIN_ANON: &[(&str, &str)] = &[(
    "etccgmkrosbzpltudlgt",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0Y2NnbWtyb3NienBsdHVkbGd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI0OTk0MDUsImV4cCI6MjEwODA3NTQwNX0.2ew035D3LOskYGxCG2ryIaXz-U9BJcUFXtMKuSCo6QA",
)];

fn project_ref(base_url: &str) -> String {
    let host = base_url.split("://").nth(1).unwrap_or("").split(['/', ':', '?']).next().unwrap_or("");
    if host == OFFICIAL_RELAY_HOST {
        return BUILTIN_ANON[0].0.to_string();
    }
    match host.strip_suffix(".supabase.co") {
        Some(r) if r.len() == 20 && r.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) => r.to_string(),
        _ => String::new(),
    }
}

/// JWT 第二段的 ref；不是 JWT 回空字串
fn anon_ref(key: &str) -> String {
    use base64::Engine;
    let parts: Vec<&str> = key.split('.').collect();
    if parts.len() != 3 {
        return String::new();
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(parts[1].trim_end_matches('='))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("ref").and_then(|r| r.as_str()).map(str::to_string))
        .unwrap_or_default()
}

/// 環境變數 → anon.key 檔 → 內建；候選金鑰的專案（JWT ref）跟後台網址對不上就跳過（例如切換後殘留的舊專案 anon.key）
pub fn read_anon(relay_home: &Path, env_key: Option<String>, base_url: &str) -> Option<String> {
    let want = project_ref(base_url);
    let file = fs::read_to_string(relay_home.join("anon.key")).ok();
    for c in [env_key, file].into_iter().flatten() {
        let k = c.trim().to_string();
        if k.is_empty() {
            continue;
        }
        let r = anon_ref(&k);
        if want.is_empty() || r.is_empty() || r == want {
            return Some(k);
        }
    }
    BUILTIN_ANON.iter().find(|(r, _)| *r == want).map(|(_, k)| k.to_string())
}

pub struct Identity {
    pub node: String,
    pub base_url: String,
    pub relay_home: PathBuf,
    pub key: String,
    pub anon: Option<String>,
}

pub fn node_now(h: &crate::home::HomeInfo) -> Option<String> {
    resolve_parts(&h.primary, h.fallback.as_deref(), crate::envc::get("ASN_RELAY_ID"), None, None, DEFAULT_URL, false, &pid_alive).ok().map(|(node, _, _)| node)
}

pub fn from_env() -> bool {
    ["ASN_RELAY_ID", "ASN_RELAY_KEY"].iter().any(|k| crate::envc::get(k).is_some_and(|v| !v.trim().is_empty()))
}

pub fn resolve() -> Result<Identity, String> {
    resolve_in(&crate::home::resolve())
}

/// 先看主要位置；節點代號、金鑰、anon 金鑰各自找不到時再看後備位置（遷移被打斷、項目分在兩邊的情況）。
/// relay_home 仍是主要位置（橋的工作資料夾、紀錄都放那邊）。
pub fn resolve_in(h: &crate::home::HomeInfo) -> Result<Identity, String> {
    let url = base_url(crate::envc::get("ASN_RELAY_URL"));
    let (node, key, anon) = resolve_parts(
        &h.primary,
        h.fallback.as_deref(),
        crate::envc::get("ASN_RELAY_ID"),
        crate::envc::get("ASN_RELAY_KEY"),
        crate::envc::get("ASN_RELAY_ANON_KEY"),
        &url,
        true,
        &pid_alive,
    )?;
    Ok(Identity { node, base_url: url, relay_home: h.primary.clone(), key, anon })
}

/// 節點代號、金鑰、anon 金鑰的共用解析（橋與 asn-cli 共用）：各項先看主要位置，找不到再看後備位置。
/// need_key＝false 時不讀金鑰（回空字串）。
#[allow(clippy::too_many_arguments)]
pub fn resolve_parts(
    primary: &Path,
    fallback: Option<&Path>,
    env_id: Option<String>,
    env_key: Option<String>,
    env_anon: Option<String>,
    url: &str,
    need_key: bool,
    alive: &dyn Fn(u32) -> bool,
) -> Result<(String, String, Option<String>), String> {
    let dirs: Vec<&Path> = std::iter::once(primary).chain(fallback).collect();
    let pick = |f: &dyn Fn(&Path) -> Result<String, String>| -> Result<String, String> {
        let mut err = None;
        for d in &dirs {
            match f(d) {
                Ok(v) => return Ok(v),
                Err(e) => err = err.or(Some(e)),
            }
        }
        Err(err.unwrap_or_default())
    };
    let node = pick(&|d| machine_node(d, env_id.clone(), alive))?;
    if !valid_id(&node) {
        return Err(format!("節點代號格式不對：{node}"));
    }
    let key = if need_key { pick(&|d| read_key(d, &node, env_key.clone()))? } else { String::new() };
    let anon_dir = dirs.iter().find(|d| d.join("anon.key").exists()).copied().unwrap_or(primary);
    let anon = read_anon(anon_dir, env_anon, url);
    Ok((node, key, anon))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 還沒登入就說要登入_不叫_linux_的人去找_windows_的資料夾() {
        let d = tempfile::tempdir().unwrap();
        let e = machine_node(d.path(), None, |_| false).unwrap_err();
        assert!(e.contains("還沒有登入過") && e.contains("asn-bridge login"), "{e}");
        assert!(e.contains(d.path().join("node").to_str().unwrap()), "{e}");
        assert!(!e.contains("USERPROFILE"), "{e}");
        for id in ["A", "B"] {
            fs::create_dir_all(work_dir(d.path(), id)).unwrap();
        }
        let e = machine_node(d.path(), None, |_| false).unwrap_err();
        assert!(e.contains('A') && e.contains('B') && e.contains("ASN_RELAY_ID") && !e.contains("USERPROFILE"), "{e}");
    }

    fn dir() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn 環境變數優先_其次_node_檔() {
        let d = dir();
        assert_eq!(machine_node(d.path(), Some(" Q ".into()), |_| false).unwrap(), "Q");
        fs::write(d.path().join("node"), "H\n").unwrap();
        assert_eq!(machine_node(d.path(), None, |_| false).unwrap(), "H");
        assert_eq!(machine_node(d.path(), Some("".into()), |_| false).unwrap(), "H");
    }

    #[test]
    fn 橋在跑的優先_否則唯一有金鑰的_否則報錯() {
        let d = dir();
        fs::create_dir_all(d.path().join("machine-A")).unwrap();
        fs::create_dir_all(d.path().join("machine-B")).unwrap();
        fs::create_dir_all(d.path().join("machine-bad name")).unwrap();
        assert!(machine_node(d.path(), None, |_| true).is_err(), "沒有 pid 檔、沒有金鑰＝認不出");
        fs::write(d.path().join("machine-B").join("bridge.pid"), "123").unwrap();
        assert_eq!(machine_node(d.path(), None, |p| p == 123).unwrap(), "B");
        fs::remove_file(d.path().join("machine-B").join("bridge.pid")).unwrap();
        fs::write(d.path().join("A.key"), "k").unwrap();
        assert_eq!(machine_node(d.path(), None, |_| false).unwrap(), "A");
        fs::write(d.path().join("B.key"), "k").unwrap();
        let e = machine_node(d.path(), None, |_| false).unwrap_err();
        assert!(e.contains("A") && e.contains("B"), "{e}");
    }

    #[test]
    fn 金鑰_環境變數優先_否則讀檔_都沒有就報錯且錯誤訊息不含金鑰() {
        let d = dir();
        assert_eq!(read_key(d.path(), "H", Some(" env-key ".into())).unwrap(), "env-key");
        assert!(read_key(d.path(), "H", None).is_err());
        fs::write(d.path().join("H.key"), "file-key\r\n").unwrap();
        assert_eq!(read_key(d.path(), "H", None).unwrap(), "file-key");
        fs::write(d.path().join("anon.key"), " anon \n").unwrap();
        assert_eq!(read_anon(d.path(), None, "http://127.0.0.1:5555/relay").as_deref(), Some("anon"));
        assert_eq!(read_anon(d.path(), Some("e".into()), "http://127.0.0.1:5555/relay").as_deref(), Some("e"));
        let newb = LEGACY_URL;
        let old = "x.eyJyZWYiOiJod3RhaGN0c2dqY2VtdHd6bHZucSJ9.y";
        let none0 = tempfile::tempdir().unwrap();
        assert_eq!(read_anon(none0.path(), Some(old.into()), newb).as_deref(), Some(BUILTIN_ANON[0].1));
        let none = tempfile::tempdir().unwrap();
        assert_eq!(read_anon(none.path(), None, newb).as_deref(), Some(BUILTIN_ANON[0].1));
        assert_eq!(anon_ref(BUILTIN_ANON[0].1), "etccgmkrosbzpltudlgt");
        let e = read_key(d.path(), "Z", None).unwrap_err();
        assert!(!e.contains("file-key"));
    }

    #[test]
    fn _4528_新舊網址都拿得到內建公開金鑰_自訂網址照舊() {
        let none = tempfile::tempdir().unwrap();
        for url in [DEFAULT_URL, "https://relay.myasn.app/v1/relay", LEGACY_URL] {
            assert_eq!(read_anon(none.path(), None, url).as_deref(), Some(BUILTIN_ANON[0].1), "{url}");
        }
        assert_eq!(read_anon(none.path(), None, "http://127.0.0.1:5555/relay"), None, "認不出的自訂網址不給內建金鑰");
        assert_eq!(read_anon(none.path(), None, "https://relay.example.test"), None);
        let old = "x.eyJyZWYiOiJod3RhaGN0c2dqY2VtdHd6bHZucSJ9.y";
        assert_eq!(read_anon(none.path(), Some(old.into()), DEFAULT_URL).as_deref(), Some(BUILTIN_ANON[0].1), "新網址也會跳過殘留的舊專案金鑰");
        assert_eq!(crate::auth::auth_base_from(DEFAULT_URL), "https://relay.myasn.app");
        assert_eq!(crate::auth::auth_base_from(LEGACY_URL), "https://etccgmkrosbzpltudlgt.supabase.co");
        assert_eq!(crate::bell::ws_url(DEFAULT_URL, "k").unwrap(), "wss://relay.myasn.app/realtime/v1/websocket?apikey=k&vsn=1.0.0");
    }

    #[test]
    fn base_url_預設值與去尾斜線() {
        assert_eq!(DEFAULT_URL, "https://relay.myasn.app");
        assert_eq!(LEGACY_URL, "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay");
        assert_eq!(base_url(None), DEFAULT_URL);
        assert_eq!(base_url(Some("http://127.0.0.1:1/relay//".into())), "http://127.0.0.1:1/relay");
        assert_eq!(base_url(Some("  ".into())), DEFAULT_URL);
        assert!(valid_id("H-1_a") && !valid_id("a b") && !valid_id(""));
    }

    #[test]
    fn _4528_存的舊預設網址遷移到新網址_自訂網址不動_遷移有記log() {
        let logs = std::cell::RefCell::new(Vec::new());
        let log = |msg: &str| logs.borrow_mut().push(msg.to_string());
        for stored in [LEGACY_URL.to_string(), format!("  {LEGACY_URL}/  "), format!("{LEGACY_URL}//")] {
            assert_eq!(base_url_with_log(Some(stored), &log), DEFAULT_URL);
        }
        assert_eq!(logs.borrow().len(), 3, "每次遷移都要記一行，不能靜默改掉");
        assert!(logs.borrow().iter().all(|m| m.contains(LEGACY_URL) && m.contains(DEFAULT_URL)), "{:?}", logs.borrow());
        logs.borrow_mut().clear();
        for custom in [
            "https://other.supabase.co/functions/v1/relay",
            "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay2",
            "http://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay",
            "https://relay.myasn.app/v1/relay",
            "http://127.0.0.1:5555/relay",
        ] {
            assert_eq!(base_url_with_log(Some(custom.into()), &log), custom, "自訂網址不動：{custom}");
        }
        assert!(logs.borrow().is_empty(), "沒遷移就不記遷移 log：{:?}", logs.borrow());
        assert_eq!(base_url(Some(LEGACY_URL.into())), DEFAULT_URL, "正式入口 base_url 也要遷移");
    }

    #[test]
    fn _4528_舊預設網址的大寫主機_帶查詢字串_井字號_埠號443也遷移_其餘自訂不動_和三份副本同一套判讀() {
        let logs = std::cell::RefCell::new(Vec::new());
        let log = |msg: &str| logs.borrow_mut().push(msg.to_string());
        for variant in [
            "HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay",
            &format!("{LEGACY_URL}?x=1"),
            &format!("{LEGACY_URL}#top"),
            &LEGACY_URL.replace(".co/", ".co:443/"),
            &format!("{LEGACY_URL}/?x=1"),
        ] {
            assert_eq!(base_url_with_log(Some(variant.to_string()), &log), DEFAULT_URL, "{variant}");
        }
        assert_eq!(logs.borrow().len(), 5, "每次遷移都記一行");
        logs.borrow_mut().clear();
        for custom in [
            "https://other.supabase.co/functions/v1/relay".to_string(),
            "https://relay.myasn.app/v1/relay".to_string(),
            format!("{LEGACY_URL}/extra"),
            LEGACY_URL.replace("https://", "https://user@"),
            LEGACY_URL.replace(".co/", ".co:8443/"),
            LEGACY_URL.replace("https://", "http://"),
            LEGACY_URL.replace(".co/", ".co.evil.com/"),
        ] {
            assert_eq!(base_url_with_log(Some(custom.clone()), &log), custom, "自訂網址不動：{custom}");
        }
        assert!(logs.borrow().is_empty(), "{:?}", logs.borrow());
    }
}
