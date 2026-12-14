use super::profiles::{bootstrap_config, LaunchMode, Profile};
use crate::identity::relay_home;
use crate::names::PARTNER_NAME_MAX;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use crate::env_table::ChildEnv;
use crate::key_tables::ProfileTable;
use std::path::{Path, PathBuf};

const HOUR_MS: u64 = 3_600_000;
/// 沒有 launcher.json、也沒偵測到任何 CLI 時 load_launch_config_from 的錯誤字；bridge/launcher.rs 的 closed_reason_of 用常數比對，不靠字串剛好相同
pub const ERR_NO_SETUP: &str = "這台電腦還沒有可用的啟動設定（請安裝 CLI 或撰寫 launcher.json）";
/// 合併後的資料夾白名單是空的（loader 這一關）
pub const ERR_CWD_ALLOW_EMPTY: &str = "工作資料夾白名單 cwd_allow 是空的";

pub fn launcher_config_path() -> PathBuf {
    crate::envc::get_os("ASN_LAUNCHER_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| relay_home().join("launcher.json"))
}

/// 夥伴名字規則的本體。正式碼不准直接呼叫它，一律問 `bridge::name_gate::is_compliant`（唯一出口，#2498 3c-1）；
/// 守門：`bridge/name_gate.rs` 的 `守門_名字規則只有一個出口`
pub fn valid_partner_name(name: &str) -> bool {
    if name.is_empty() || name.chars().count() > PARTNER_NAME_MAX {
        return false;
    }
    let mut chars = name.chars();
    let first = chars.next().unwrap();
    if first == '-' || first.is_control() {
        return false;
    }
    if !(first.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&first)) {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || ('\u{4e00}'..='\u{9fff}').contains(&c))
}

pub fn canonical_launch_cwd(p: &str) -> Result<PathBuf, String> {
    let resolved = PathBuf::from(p);
    let resolved = if resolved.is_absolute() {
        resolved
    } else {
        std::env::current_dir().map_err(|e| e.to_string())?.join(resolved)
    };
    match std::fs::canonicalize(&resolved) {
        Ok(p) => Ok(p),
        Err(_) => Ok(resolved),
    }
}

#[derive(Clone)]
pub struct LaunchConfig {
    pub profiles: ProfileTable<Profile>,
    pub cwd_allow: Vec<PathBuf>,
    pub max_per_hour: u32,
}

pub type Bootstrap = (ProfileTable<Profile>, Vec<PathBuf>, u32);

pub fn load_launch_config() -> Result<LaunchConfig, String> {
    load_launch_config_from(&launcher_config_path(), bootstrap_config())
}

/// 讀指定的 launcher.json，並與 bootstrap（依 PATH 偵測的 CLI 自動 profile）合併；手寫覆蓋同 id 的自動項。
/// 內建橋的遠端開視窗用它：沒有明確同意時 bootstrap 傳 None，只認本機 launcher.json。
pub fn load_launch_config_from(path: &Path, bootstrap: Option<Bootstrap>) -> Result<LaunchConfig, String> {
    let file_text = std::fs::read_to_string(path).ok();
    let j: Value = file_text
        .as_ref()
        .map(|t| serde_json::from_str(t.trim_start_matches('\u{feff}')).map_err(|e| format!("launcher.json 不是合法 JSON：{e}")))
        .transpose()?
        .unwrap_or(Value::Null);

    if !j.is_null() && (!j.get("profiles").map(|p| p.is_object()).unwrap_or(false)) {
        return Err("launcher.json 缺 profiles".into());
    }

    let mut merged: ProfileTable<Profile> = HashMap::new();
    if let Some((boot_profiles, _, _)) = &bootstrap {
        merged.extend(boot_profiles.clone());
    }
    if let Some(obj) = j.get("profiles").and_then(Value::as_object) {
        for (id, p) in obj {
            if let Some(mut prof) = parse_one_profile(id, p)? {
                super::remote_control::migrate_old_default(&mut prof);
                merged.insert(id.clone(), prof);
            }
        }
    }

    if merged.is_empty() {
        return Err(
            file_text
                .map(|_| "launcher.json 沒有任何 profile".to_string())
                .unwrap_or_else(|| ERR_NO_SETUP.into()),
        );
    }

    let cwd_allow: Vec<PathBuf> = j
        .get("cwd_allow")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .filter_map(|s| canonical_launch_cwd(s.trim()).ok())
                .collect()
        })
        .or_else(|| bootstrap.as_ref().map(|(_, c, _)| c.clone()))
        .unwrap_or_default();

    if cwd_allow.is_empty() {
        return Err(ERR_CWD_ALLOW_EMPTY.into());
    }

    let max_per_hour = j
        .get("max_per_hour")
        .and_then(Value::as_u64)
        .map(|n| n.clamp(1, 20) as u32)
        .or_else(|| bootstrap.as_ref().map(|(_, _, m)| *m))
        .unwrap_or(6);

    Ok(LaunchConfig {
        profiles: merged,
        cwd_allow,
        max_per_hour,
    })
}

fn parse_one_profile(id: &str, p: &Value) -> Result<Option<Profile>, String> {
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') || id.is_empty() || id.len() > 40 {
        return Err(format!("profile 名不合法：{id}"));
    }
    let mode = if p.get("mode").and_then(Value::as_str) == Some("background") {
        LaunchMode::Background
    } else {
        LaunchMode::Window
    };
    if p.get("disabled").and_then(Value::as_bool) == Some(true) {
        return Ok(Some(Profile {
            label: p.get("label").and_then(Value::as_str).unwrap_or(id).chars().take(60).collect(),
            command: String::new(),
            args: vec![],
            engine: p.get("engine").and_then(Value::as_str).unwrap_or("").into(),
            mode,
            disabled: true,
            disabled_reason: p.get("disabledReason").and_then(Value::as_str).unwrap_or("").into(),
        }));
    }
    let command = p.get("command").and_then(Value::as_str).ok_or_else(|| format!("profile {id} 要有 command"))?;
    if command.is_empty() {
        return Err(format!("profile {id} 要有 command"));
    }
    let args: Vec<String> = p
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    if mode == LaunchMode::Window && args.is_empty() && !p.get("args").is_some() {
        return Err(format!("profile {id} 要有 args"));
    }
    Ok(Some(Profile {
        label: p.get("label").and_then(Value::as_str).unwrap_or(id).chars().take(60).collect(),
        command: command.into(),
        args,
        engine: p.get("engine").and_then(Value::as_str).unwrap_or("").into(),
        mode,
        disabled: false,
        disabled_reason: String::new(),
    }))
}

pub struct LaunchReq<'a> {
    pub profile: &'a str,
    pub name: &'a str,
    pub cwd: String,
}

pub fn check_launch(config: &LaunchConfig, req: &mut LaunchReq<'_>, recent: &[u64], now_ms: u64) -> Result<(), String> {
    if !crate::bridge::name_gate::is_compliant(req.name) {
        return Err("視窗名格式不對".into());
    }
    let prof = config.profiles.get(req.profile).ok_or_else(|| format!("沒有這個啟動設定：{}", req.profile))?;
    if prof.disabled {
        return Err(if prof.disabled_reason.is_empty() {
            "這個模型目前無法從這裡啟動".into()
        } else {
            prof.disabled_reason.clone()
        });
    }
    if req.cwd.trim().is_empty() {
        return Err("工作資料夾不在允許清單裡".into());
    }
    let cwd_canon = canonical_launch_cwd(&req.cwd)?;
    let allow: HashSet<PathBuf> = config.cwd_allow.iter().cloned().collect();
    if !allow.contains(&cwd_canon) {
        return Err("工作資料夾不在允許清單裡".into());
    }
    if !cwd_canon.is_dir() {
        return Err(format!("工作資料夾不存在：{}", req.cwd));
    }
    req.cwd = cwd_canon.to_string_lossy().into_owned();
    let hour_ago = now_ms.saturating_sub(HOUR_MS);
    let count = recent.iter().filter(|t| **t > hour_ago).count();
    if count >= config.max_per_hour as usize {
        return Err(format!("這個小時已經開了 {} 個視窗，超過上限", config.max_per_hour));
    }
    Ok(())
}

/// 每小時開新夥伴上限只有一個來源（#1548）：順序是 launch-prefs.json 的 `maxPerHourSet`（使用者在設定頁真的改過才有，1～20 的整數）
/// → launcher.json 的 `max_per_hour`（同樣夾在 1～20）→ 6。
/// 舊版的 `maxPerHour` 一律不看：舊程式開過一次新夥伴就會把預設的 6 寫進存檔，分不出是不是本人選的，拿它來算會悄悄蓋掉 launcher.json 手寫的值。
/// 目前只有「別的設備替這台開」會被擋（bridge/launcher.rs）；自己在這台開不受影響。
pub const DEFAULT_MAX_PER_HOUR: u32 = 6;
pub fn pref_max_per_hour(prefs: &Value) -> Option<u32> {
    prefs.get("maxPerHourSet").and_then(Value::as_u64).filter(|n| (1..=20).contains(n)).map(|n| n as u32)
}
/// launcher.json 手寫的上限；沒有檔、不是 JSON、沒寫都回 None（讀檔失敗不影響開窗，那邊 load_launch_config_from 自己會報）
pub fn file_max_per_hour(path: &Path) -> Option<u32> {
    let text = std::fs::read_to_string(path).ok()?;
    let j: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    j.get("max_per_hour").and_then(Value::as_u64).map(|n| n.clamp(1, 20) as u32)
}
pub fn effective_max_per_hour(prefs: &Value, file: Option<u32>) -> u32 {
    pref_max_per_hour(prefs).or(file).unwrap_or(DEFAULT_MAX_PER_HOUR)
}

pub fn expand_vars(s: &str, env: &ChildEnv) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        if let Some(j) = rest.find('%') {
            let key = &rest[..j];
            rest = &rest[j + 1..];
            let hit = env.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v.as_str());
            out.push_str(hit.unwrap_or(&format!("%{key}%")));
        } else {
            out.push('%');
            break;
        }
    }
    out.push_str(rest);
    out
}

/// 開出去的視窗用的環境：清掉繼承來的 CLAUDE*（不然新視窗會被當成某個 Claude 的子程序）、NO_COLOR（字會變純白）、
/// 收發室金鑰；只留使用者自己設的 CLAUDE_CONFIG_DIR 與壓縮窗（`CLAUDE_CODE_AUTO_COMPACT_WINDOW`，ASN 算用量時也讀同一個，
/// 開出去的視窗要拿到同一個值，#2835）。ASN 若是從 Claude Code 裡被開起來的，這些都會帶在身上。
/// Claude 夥伴預設不用替代畫面（`CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1`，#4013）：全螢幕畫面不進終端服務的
/// 捲動紀錄，App 內終端往回捲只讀得到目前畫面；經典畫面才有歷史可捲。使用者自己設了這個變數就照他的值。
pub fn child_env() -> ChildEnv {
    child_env_from(std::env::vars())
}

/// `child_env` 照樣放行的 CLAUDE* 變數：使用者自己設的，不是繼承來的「我是某個 Claude 的子程序」記號
const CLAUDE_KEPT: [&str; 3] = ["CLAUDE_CONFIG_DIR", crate::compact_window::ENV_NAME, "CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN"];

/// `child_env` 會濾掉的名字：CLAUDE*（除了 `CLAUDE_KEPT`）、NO_COLOR、金鑰類（不分大小寫）
pub fn env_filtered_out(name: &str) -> bool {
    let u = name.to_ascii_uppercase();
    !CLAUDE_KEPT.contains(&u.as_str()) && (u.starts_with("CLAUDE") || u == "NO_COLOR" || crate::envc::is_secret(&u))
}

pub fn child_env_from(vars: impl Iterator<Item = (String, String)>) -> ChildEnv {
    // WEZTERM_* 一律不帶：ASN 若是從 WezTerm 裡開的，這些指著別的終端（包括 socket 位置）；mux 的 socket 只由
    // mux::cli_env 加在下 cli 的那個程序上，窗格裡的由 WezTerm 自己設（接受的風險，見 mux.rs 檔頭）
    let mut out: ChildEnv = vars.filter(|(k, _)| !env_filtered_out(k) && !k.to_ascii_uppercase().starts_with("WEZTERM_")).collect();
    if !out.keys().any(|k| k.eq_ignore_ascii_case("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN")) {
        out.insert("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN".into(), "1".into());
    }
    // 登記過的非金鑰變數新舊名都帶（沒更新的舊程式照樣讀得到）
    crate::envc::mirror(&mut out);
    out
}

pub fn build_spawn_spec(config: &LaunchConfig, req: &LaunchReq<'_>) -> Result<(String, Vec<String>, PathBuf), String> {
    let p = config.profiles.get(req.profile).ok_or_else(|| "沒有這個啟動設定".to_string())?;
    let env = child_env();
    let command = expand_vars(&p.command, &env);
    let args: Vec<String> = p
        .args
        .iter()
        .map(|a| a.replace("{name}", req.name))
        .collect();
    Ok((command, args, PathBuf::from(&req.cwd)))
}

#[cfg(test)]
mod max_per_hour_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 設定頁改過的值優先_沒改過才用launcher檔_再沒有是6() {
        assert_eq!(effective_max_per_hour(&json!({ "maxPerHourSet": 2 }), Some(9)), 2);
        assert_eq!(effective_max_per_hour(&json!({}), Some(9)), 9);
        assert_eq!(effective_max_per_hour(&json!({}), None), DEFAULT_MAX_PER_HOUR);
        assert_eq!(effective_max_per_hour(&Value::Null, None), 6);
    }

    #[test]
    fn 舊存檔的maxPerHour一律當沒設過_不蓋掉launcher檔() {
        // 舊程式開過一次新夥伴就寫進 6：升級後手寫在 launcher.json 的 10 照樣生效
        assert_eq!(pref_max_per_hour(&json!({ "maxPerHour": 6 })), None);
        assert_eq!(effective_max_per_hour(&json!({ "maxPerHour": 6, "cwdAllow": [] }), Some(10)), 10);
        assert_eq!(effective_max_per_hour(&json!({ "maxPerHour": 6 }), None), 6);
        // 設定頁改成 3 之後才是 3
        assert_eq!(effective_max_per_hour(&json!({ "maxPerHour": 6, "maxPerHourSet": 3 }), Some(10)), 3);
    }

    #[test]
    fn 設定頁的值不合法就當沒設過() {
        for bad in [json!({ "maxPerHourSet": 0 }), json!({ "maxPerHourSet": 21 }), json!({ "maxPerHourSet": -3 }), json!({ "maxPerHourSet": "5" }), json!({ "maxPerHourSet": 2.5 }), json!({ "maxPerHourSet": true })] {
            assert_eq!(pref_max_per_hour(&bad), None, "{bad}");
            assert_eq!(effective_max_per_hour(&bad, Some(4)), 4, "{bad}");
        }
        assert_eq!(pref_max_per_hour(&json!({ "maxPerHourSet": 1 })), Some(1));
        assert_eq!(pref_max_per_hour(&json!({ "maxPerHourSet": 20 })), Some(20));
    }

    #[test]
    fn 實際檔案_舊存檔6加launcher檔10是10_設定頁改3是3_launcher檔不受影響() {
        let d = tempfile::tempdir().unwrap();
        let launcher = d.path().join("launcher.json");
        let text = "{\"profiles\":{},\"max_per_hour\":10}";
        std::fs::write(&launcher, text).unwrap();
        // 舊存檔：舊程式寫的 maxPerHour:6
        crate::launch::prefs::launch_prefs_set_sync(d.path(), json!({ "cwdAllow": [], "maxPerHour": 6 })).unwrap();
        let read = || crate::launch::prefs::launch_prefs_get_sync(d.path()).unwrap();
        assert_eq!(effective_max_per_hour(&read(), file_max_per_hour(&launcher)), 10);
        // 設定頁改成 3（前端只寫 maxPerHourSet）
        crate::launch::prefs::launch_prefs_set_sync(d.path(), json!({ "cwdAllow": [], "maxPerHourSet": 3 })).unwrap();
        assert_eq!(effective_max_per_hour(&read(), file_max_per_hour(&launcher)), 3);
        assert_eq!(std::fs::read_to_string(&launcher).unwrap(), text, "launcher.json 一個字都不動");
    }

    #[test]
    fn launcher檔的上限夾在1到20_沒檔或壞檔回None() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("launcher.json");
        assert_eq!(file_max_per_hour(&p), None);
        std::fs::write(&p, "\u{feff}{\"profiles\":{},\"max_per_hour\":50}").unwrap();
        assert_eq!(file_max_per_hour(&p), Some(20));
        std::fs::write(&p, "{\"profiles\":{},\"max_per_hour\":3}").unwrap();
        assert_eq!(file_max_per_hour(&p), Some(3));
        std::fs::write(&p, "{\"profiles\":{}}").unwrap();
        assert_eq!(file_max_per_hour(&p), None);
        std::fs::write(&p, "not json").unwrap();
        assert_eq!(file_max_per_hour(&p), None);
    }
}

#[cfg(test)]
mod child_env_tests {
    use super::*;

    #[test]
    fn 開出去的視窗清掉NO_COLOR與CLAUDE但留設定資料夾與壓縮窗() {
        let vars = [
            ("PATH", "p"),
            ("NO_COLOR", "1"),
            ("CLAUDECODE", "1"),
            ("CLAUDE_CODE_ENTRYPOINT", "cli"),
            ("CLAUDE_CONFIG_DIR", "D:/c"),
            ("claude_code_auto_compact_window", "200k"),
            ("IRORI_RELAY_KEY", "k"),
            ("irori_relay_anon_key", "a"),
            ("WT_SESSION", "x"),
        ];
        let env = child_env_from(vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        let mut keys: Vec<_> = env.keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN", "CLAUDE_CONFIG_DIR", "PATH", "WT_SESSION", "claude_code_auto_compact_window"]);
        // ASN 自己讀壓縮窗的環境變數與這裡放行的是同一個名字（#2835）：改了一邊另一邊跟著紅
        assert!(!env_filtered_out(crate::compact_window::ENV_NAME));
    }

    #[test]
    fn 金鑰新舊名都擋_非金鑰的改名變數新舊名都帶() {
        let vars = [("PATH", "p"), ("ASN_RELAY_KEY", "k1"), ("asn_relay_anon_key", "a1"), ("IRORI_RELAY_KEY", "k2"), ("IRORI_RELAY_ANON_KEY", "a2"), ("ASN_RELAY_ID", "N"), ("IRORI_RELAY_URL", "http://127.0.0.1:1")];
        let env = child_env_from(vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        let mut keys: Vec<_> = env.keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["ASN_RELAY_ID", "ASN_RELAY_URL", "CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN", "IRORI_RELAY_ID", "IRORI_RELAY_URL", "PATH"]);
        assert_eq!(env["IRORI_RELAY_ID"], "N");
        assert_eq!(env["ASN_RELAY_URL"], "http://127.0.0.1:1");
    }

    #[test]
    fn _4013_claude夥伴預設不用替代畫面_使用者自己設的值照留() {
        let env = child_env_from([("PATH", "p")].iter().map(|(k, v)| (k.to_string(), v.to_string())));
        assert_eq!(env["CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN"], "1");
        let vars = [("PATH", "p"), ("claude_code_disable_alternate_screen", "0")];
        let env = child_env_from(vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        assert_eq!(env["claude_code_disable_alternate_screen"], "0");
        assert!(!env.contains_key("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN"));
    }

    /// 守門：每個開視窗的地方都要換成乾淨的環境（不然字會變純白，ASN_RELAY_KEY 等金鑰類變數也會漏進 claude 視窗）。
    /// 0.2.0 起 Windows 開窗走 ASN 自帶的 WezTerm、退路才用原生主控台（conhost）：兩條都要涵蓋（設計 1.5、第十節 6）
    #[test]
    fn 守門_開視窗都用乾淨的環境() {
        let local = crate::settings::src_scan::module_source("launch/local.rs");
        let switch = crate::settings::src_scan::module_source("launch/switch.rs");
        let wez = crate::settings::src_scan::module_source("launch/wezterm.rs");
        // 下面的小工具要 'static；測試裡洩漏一份字串無所謂
        let body: &'static str = Box::leak(crate::settings::src_scan::prod_source(local).into_boxed_str());
        // Windows 取出的檔案可能是 CRLF：起點字串裡的換行兩種都試
        let fn_body = |src: &'static str, start: &str, end: &str| -> &'static str {
            let crlf = start.replace('\n', "\r\n");
            src.split(start).nth(1).or_else(|| src.split(crlf.as_str()).nth(1)).unwrap_or_else(|| panic!("找不到 {start}")).split(end).next().unwrap()
        };
        // 1. Windows 開窗點：走 WezTerm，傳進去的環境經過 child_env
        let win = fn_body(body, "fn start_window_windows(", "fn start_console_window_windows(");
        assert!(win.contains("win_term::open_window_real("), "Windows 開窗走 WezTerm（退路才用 conhost）");
        assert!(win.contains("term_env(super::config::child_env()"), "傳進 WezTerm 的環境經過 child_env");
        // WezTerm 那邊不繼承 ASN 自己的環境：spawn_clean 先 env_clear 再只放給的變數
        let clean = fn_body(wez, "fn spawn_clean(&self, program: &Path, args: &[String], env: &EnvVars) -> Result<u32, String> {\n        let mut cmd", "fn started_ms");
        assert!(clean.contains(".env_clear()") && clean.contains(".envs(env)"), "WezTerm 的 GUI 只拿到給它的環境");
        // 5. mux 模式（B2b，設計 11.2-5）：下 cli spawn 的程序也要先清空環境、只放白名單，而且開窗格真的走 run_clean
        let clean_run = fn_body(wez, "fn run_clean(&self, program: &Path, args: &[String], env: &EnvVars, timeout: Duration) -> Result<RunOutput, String> {
        let mut cmd", "exec_with_timeout");
        assert!(clean_run.contains(".env_clear()") && clean_run.contains(".envs(env)"), "RealRunner::run_clean 要 env_clear 再只放給的環境");
        let svc_src = crate::settings::src_scan::module_source("launch/term.rs");
        let open_mux = fn_body(svc_src, "fn open_mux(", "    /// 使用者在 UI 確認後才把文字送進自己開的終端");
        assert!(open_mux.contains("self.runner.run_clean("), "mux 的開窗格要走 run_clean，不能走會繼承 ASN 環境的 run");
        assert!(!open_mux.contains("self.runner.run(") && !open_mux.contains("spawn_in_workspace_clean"), "mux 分支不能退回繼承環境的路");
        let open_staged = fn_body(svc_src, "fn open_staged(", "    fn mux_handle(");
        assert!(open_staged.contains("self.open_mux("), "use_mux 時 open_staged 要交給 open_mux");
        let svc = crate::settings::src_scan::module_source("launch/term.rs");
        let start_window = fn_body(svc, "pub(crate) fn start_window(", "pub fn own_gui_windows");
        assert!(start_window.contains("Some(&spec.env)"), "開窗點開的視窗一定走 start_in_workspace_clean（給了 env）");
        // 2. 退路主控台（含經 pi 的退路）：照舊 env_clear＋child_env
        let console = fn_body(body, "fn start_console_window_windows(", "#[cfg(not(windows))]");
        assert!(console.contains(".env_clear()") && console.contains(".envs(super::config::child_env())"), "退路主控台要 env_clear＋child_env");
        assert!(console.contains("conhost.exe"), "退路明確用 Windows 原生主控台開（#476）");
        // 3. Linux 終端機兩條路
        let unix = fn_body(body, "fn start_window_unix(", "struct Term");
        assert_eq!(unix.matches(".env_clear().envs(super::super::config::child_env())").count(), 2, "Linux 的兩個開視窗路徑都要 env_clear＋child_env");
        // 4. 換模型重開走開窗點（環境清理在那裡），不交給 Windows Terminal
        assert!(switch.contains("local::start_window_relaunch("), "換模型重開走 local::start_window_relaunch（同一個 Windows 開窗點，環境清理在那裡）");
        assert!(!local.contains("wt.exe") && !local.contains("spawn_wt"), "開夥伴不再交給 Windows Terminal（#476）");
    }

    /// 金鑰類變數實際過一次濾網：開窗點用的 term_env(child_env_from(...)) 不會帶 ASN_RELAY_KEY 等
    #[test]
    fn 開窗點的環境實際濾掉金鑰類變數() {
        let base = child_env_from([("PATH", "p"), ("ASN_RELAY_KEY", "k"), ("IRORI_RELAY_KEY", "k2"), ("asn_relay_anon_key", "a"), ("CLAUDECODE", "1")].iter().map(|(k, v)| (k.to_string(), v.to_string())));
        let env = super::super::win_term::term_env(base, &[]);
        let mut keys: Vec<_> = env.keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN", "PATH"]);
    }

    #[test]
    fn 白名單不帶任何_wezterm_變數_socket_只由_cli_env_加在下_cli_的程序上() {
        // 變數名用 concat! 組，免得這份原始碼本身出現那個字串（mux 的守門測試要求 config.rs 裡沒有它）
        let key = concat!("WEZTERM_", "UNIX_SOCKET");
        let out = child_env_from(
            [("PATH", "C:\\bin"), (key, "C:\\x\\sock"), ("wezterm_pane", "3"), ("WEZTERM_EXECUTABLE", "C:\\w\\wezterm.exe")].into_iter().map(|(k, v)| (k.to_string(), v.to_string())),
        );
        assert!(out.keys().all(|k| !k.to_ascii_uppercase().starts_with("WEZTERM_")), "{out:?}");
        assert_eq!(out.get("PATH").map(String::as_str), Some("C:\\bin"));
        // 程式（不含測試）裡設 socket 位置的只有兩處：mux::cli_env（共用 mux）與第 1 階段每個 GUI 的 cli()（B2c 收掉）
        let prod = |src: &str| crate::settings::src_scan::prod_source(&src.replace("\r\n", "\n"));
        let files = [
            ("config.rs", prod(include_str!("config.rs"))),
            ("local.rs", prod(crate::settings::src_scan::module_source("launch/local.rs"))),
            ("term.rs", prod(crate::settings::src_scan::module_source("launch/term.rs"))),
            ("pi_term.rs", prod(include_str!("pi_term.rs"))),
            ("win_term.rs", prod(include_str!("win_term.rs"))),
            ("mux.rs", prod(include_str!("mux.rs"))),
            ("wezterm.rs", prod(crate::settings::src_scan::module_source("launch/wezterm.rs"))),
        ];
        let sets: Vec<(&str, usize)> = files.iter().map(|(n, s)| (*n, s.matches(&format!("\"{key}\"")).count())).filter(|(_, c)| *c > 0).collect();
        assert_eq!(sets, [("mux.rs", 1), ("wezterm.rs", 1)], "socket 位置不能從別處加進任何環境");
        assert!(files[5].1.contains("pub fn cli_env(base: &EnvVars, sock: &Path)"));
    }
}
