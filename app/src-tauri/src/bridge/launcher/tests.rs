/// #1636：還沒進到對話的夥伴只算進「撞名」，不能混進給 wait_for_window 判斷「開好了沒」的名單
#[test]
fn 等確認的名字只進撞名檢查_不混進開好了沒的名單() {
    let bridge = crate::settings::src_scan::module_source("bridge/mod.rs");
    let closure = bridge.split("let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || {").nth(1).expect("有 names 閉包").split("});").next().unwrap();
    assert!(!closure.contains("awaiting"), "names 閉包不能帶等確認的名字：{closure}");
    let me = crate::settings::src_scan::module_source("bridge/launcher.rs");
    let verify = me.split("fn verify(&self").nth(1).expect("有 verify").split("fn remote_pi_args").next().unwrap();
    assert!(verify.contains("awaiting::real_holds_name(name, true)"), "verify 的撞名要算等確認的夥伴");
}

use super::*;
use crate::launch::profiles::Profile;
use std::collections::HashMap;

fn prof(label: &str, engine: &str, mode: LaunchMode) -> Profile {
    Profile { label: label.into(), command: "C:\\fake\\tool.exe".into(), args: vec!["-n".into(), "{name}".into()], engine: engine.into(), mode, disabled: false, disabled_reason: String::new() }
}
fn bootstrap(allow: Vec<PathBuf>) -> Bootstrap {
    let mut m = HashMap::new();
    m.insert("claude".to_string(), prof("Claude（互動視窗）", "claude", LaunchMode::Window));
    m.insert("codex".to_string(), prof("Codex（互動視窗）", "codex", LaunchMode::Window));
    m.insert("gemini".to_string(), prof("Gemini（背景運行、內建通道）", "acp", LaunchMode::Background));
    m.insert("grok".to_string(), prof("Grok（背景運行、內建通道）", "acp", LaunchMode::Background));
    m.insert("pi".to_string(), prof("pi（互動視窗）", "pi", LaunchMode::Window));
    (m, allow, 6)
}
fn write_launcher(dir: &Path, allow: &[&Path], max: u32) -> PathBuf {
    let f = dir.join("launcher.json");
    let j = json!({
        "profiles": {
            "default": { "label": "一般（含 Chrome）", "command": "C:\\secret\\claude.exe", "args": ["--dangerously-skip-permissions", "-n", "{name}"] },
            "cx": { "label": "別的引擎", "command": "codex.exe", "args": ["{name}"], "engine": "codex" },
            "bg": { "label": "背景", "command": "x", "mode": "background" }
        },
        "cwd_allow": allow.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
        "max_per_hour": max
    });
    std::fs::write(&f, format!("\u{feff}{j}")).unwrap();
    f
}

#[test]
fn 沒有_launcher_json_也沒同意_整個功能關閉() {
    let d = tempfile::tempdir().unwrap();
    let allow = d.path().join("proj");
    std::fs::create_dir_all(&allow).unwrap();
    let r = build_remote_config(&d.path().join("launcher.json"), Some(bootstrap(vec![allow.clone()])), vec![allow.display().to_string()], false);
    assert_eq!(r.err().as_deref(), Some(NO_CONFIG), "就算有偵測到 CLI 也不能自動開放遠端開視窗");
}

#[test]
fn 不開放原因_四種分類() {
    let d = tempfile::tempdir().unwrap();
    let allow = d.path().join("proj");
    std::fs::create_dir_all(&allow).unwrap();
    let r = build_remote_config(&d.path().join("launcher.json"), Some(bootstrap(vec![allow.clone()])), vec![], false);
    assert_eq!(closed_reason_of(&r), Some("到那台的 設定 → 安全性，勾「允許我的其他設備替這台開新夥伴」"));
    let mut b = bootstrap(vec![allow.clone()]);
    b.0.retain(|id, _| id == "codex");
    let r = build_remote_config(&d.path().join("x.json"), Some(b), vec![], true);
    assert_eq!(closed_reason_of(&r), Some("那台還找不到 Claude，裝好後約一分鐘會自動更新"));
    // 勾了開關、但一個 CLI 都沒偵測到（沒有 launcher.json）：錯誤從 config.rs 的 loader 出來，仍算「找不到 Claude」
    let r = build_remote_config(&d.path().join("x.json"), Some((HashMap::new(), vec![allow.clone()], 6)), vec![], true);
    assert_eq!(r.as_ref().err().map(String::as_str), Some(crate::launch::config::ERR_NO_SETUP));
    assert_eq!(closed_reason_of(&r), Some("那台還找不到 Claude，裝好後約一分鐘會自動更新"));
    let r = build_remote_config(&d.path().join("x.json"), Some((HashMap::new(), vec![], 6)), vec![], false);
    assert_eq!(closed_reason_of(&r), Some("到那台的 設定 → 安全性，勾「允許我的其他設備替這台開新夥伴」"));
    let r = build_remote_config(&d.path().join("x.json"), Some(bootstrap(vec![])), vec![], true);
    assert_eq!(r.as_ref().err().map(String::as_str), Some(crate::launch::config::ERR_CWD_ALLOW_EMPTY));
    assert_eq!(closed_reason_of(&r), Some("到那台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾"));
    let gone = d.path().join("gone");
    let f = write_launcher(d.path(), &[&gone], 3);
    let r = build_remote_config(&f, None, vec![], false);
    assert_eq!(r.as_ref().err().map(String::as_str), Some(NO_CWD));
    assert_eq!(closed_reason_of(&r), Some("到那台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾"));
    let bad = d.path().join("bad.json");
    std::fs::write(&bad, "{ 壞掉").unwrap();
    let r = build_remote_config(&bad, None, vec![], false);
    assert!(r.is_err());
    assert_eq!(closed_reason_of(&r), None);
    // 開放中
    let ok = build_remote_config(&d.path().join("x.json"), Some(bootstrap(vec![allow.clone()])), vec![allow.display().to_string()], true);
    assert!(ok.is_ok());
    assert_eq!(closed_reason_of(&ok), None);
}

#[test]
fn 只有_launcher_json_時只認它_自動偵測的_profile_與額外資料夾都不加() {
    let d = tempfile::tempdir().unwrap();
    let (a, b) = (d.path().join("a"), d.path().join("b"));
    std::fs::create_dir_all(&a).unwrap();
    std::fs::create_dir_all(&b).unwrap();
    let f = write_launcher(d.path(), &[&a, &d.path().join("不存在")], 3);
    let c = build_remote_config(&f, Some(bootstrap(vec![b.clone()])), vec![b.display().to_string()], false).unwrap();
    assert_eq!(c.profiles.keys().collect::<Vec<_>>(), vec!["default"], "其他引擎、背景型的 profile 這一段不開放");
    assert_eq!(c.cwd_allow.len(), 1, "不存在的資料夾不列");
    assert!(c.cwd_allow[0].ends_with("a"));
    assert_eq!(c.max_per_hour, 3);
    let s = summary(&c);
    assert_eq!(s["profiles"], json!([{ "id": "default", "label": "一般（含 Chrome）", "engine": "claude", "mode": "window" }]));
    assert_eq!(s["max_per_hour"], 3);
    let text = s.to_string();
    assert!(!text.contains("secret") && !text.contains("skip-permissions") && !text.contains("claude.exe"), "摘要不含指令：{text}");
}

#[test]
fn 公司共用的網路資料夾_報給手機的路徑拿回來還開得了() {
    let share = r"\\nas\team\proj";
    for raw in [r"\\?\UNC\nas\team\proj", share, r"UNC\nas\team\proj"] {
        let c = LaunchConfig { profiles: Default::default(), cwd_allow: vec![PathBuf::from(raw)], max_per_hour: 6 };
        assert_eq!(summary(&c)["cwd_allow"], json!([share]), "{raw}");
        assert_eq!(crate::launch::switch::normalize_cwd(raw), share, "{raw}");
        #[cfg(windows)]
        assert_eq!(crate::launch::config::canonical_launch_cwd(raw).unwrap(), PathBuf::from(share), "{raw}");
    }
}

#[test]
fn 同意後加上偵測到的_claude_與額外資料夾_去重_claude_排第一() {
    let d = tempfile::tempdir().unwrap();
    let (a, b) = (d.path().join("a"), d.path().join("b"));
    std::fs::create_dir_all(&a).unwrap();
    std::fs::create_dir_all(&b).unwrap();
    let f = d.path().join("none.json");
    let extra = vec![b.display().to_string(), a.display().to_string(), b.display().to_string(), d.path().join("沒這個").display().to_string()];
    let c = build_remote_config(&f, Some(bootstrap(vec![a.clone()])), extra, true).unwrap();
    let mut keys: Vec<&String> = c.profiles.keys().collect();
    keys.sort();
    assert_eq!(keys, vec!["claude", "gemini", "grok", "pi"], "Claude、pi 視窗與 Grok、Gemini 背景；Codex 尚未實機驗證不收");
    assert_eq!(c.cwd_allow.len(), 2, "去重＋略過不存在的");
    let s = summary(&c);
    assert_eq!(s["profiles"][0]["id"], "claude");
    // 有 launcher.json 時同意只是「再加上」，檔案裡的 profile 仍在，排在 claude 後面
    let f2 = write_launcher(d.path(), &[&a], 4);
    let c2 = build_remote_config(&f2, Some(bootstrap(vec![b.clone()])), vec![], true).unwrap();
    assert_eq!(summary(&c2)["profiles"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["claude", "default", "gemini", "grok", "pi"]);
    assert_eq!(c2.max_per_hour, 4);
}

#[test]
fn 白名單全空或沒有可用_profile_回原因() {
    let d = tempfile::tempdir().unwrap();
    let gone = d.path().join("gone");
    let f = write_launcher(d.path(), &[&gone], 3);
    assert_eq!(build_remote_config(&f, None, vec![], false).err().as_deref(), Some(NO_CWD));
    let mut b = bootstrap(vec![d.path().to_path_buf()]);
    b.0.retain(|k, _| k == "codex");
    assert_eq!(build_remote_config(&d.path().join("x.json"), Some(b), vec![], true).err().as_deref(), Some(NO_REMOTE_PROFILE), "只剩 Codex 就是沒有可開的");
}

#[test]
fn 可開項目矩陣_claude_pi_視窗_grok_gemini_背景_codex_與自訂背景_停用_都不開() {
    let p = |engine: &str, mode: LaunchMode, disabled: bool| Profile { disabled, ..prof("x", engine, mode) };
    assert!(remote_allowed("claude", &p("claude", LaunchMode::Window, false)));
    assert!(remote_allowed("default", &p("", LaunchMode::Window, false)), "沒寫引擎視為 Claude");
    assert!(remote_allowed("pi", &p("pi", LaunchMode::Window, false)));
    assert!(remote_allowed("grok", &p("acp", LaunchMode::Background, false)));
    assert!(remote_allowed("gemini", &p("acp", LaunchMode::Background, false)));
    assert!(!remote_allowed("codex", &p("codex", LaunchMode::Window, false)), "Codex 尚未實機驗證");
    assert!(!remote_allowed("bg", &p("acp", LaunchMode::Background, false)), "自訂 id 的背景設定不開放");
    assert!(!remote_allowed("grok", &p("acp", LaunchMode::Background, true)));
    assert!(!remote_allowed("grok", &p("claude", LaunchMode::Background, false)), "引擎不對");
}

#[test]
fn 摘要帶引擎與模式_排序_claude_第一_不含指令() {
    let d = tempfile::tempdir().unwrap();
    let a = d.path().join("a");
    std::fs::create_dir_all(&a).unwrap();
    let c = build_remote_config(&d.path().join("none.json"), Some(bootstrap(vec![a])), vec![], true).unwrap();
    let s = summary(&c);
    let rows: Vec<(String, String, String)> = s["profiles"].as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap().into(), p["engine"].as_str().unwrap().into(), p["mode"].as_str().unwrap().into())).collect();
    assert_eq!(
        rows,
        vec![("claude".into(), "claude".into(), "window".into()), ("gemini".into(), "acp".into(), "background".into()), ("grok".into(), "acp".into(), "background".into()), ("pi".into(), "pi".into(), "window".into())]
    );
    assert_eq!(s["profiles"][2]["label"], "Grok（背景運行、內建通道）");
    assert!(!s.to_string().contains("tool.exe"), "摘要不含指令");
}

struct FakeQ {
    allow: PathBuf,
    bin: bool,
}
impl pq::QueueEnv for FakeQ {
    fn config(&self) -> Result<LaunchConfig, String> {
        let mut profiles = HashMap::new();
        profiles.insert("grok".to_string(), prof("Grok（背景運行、內建通道）", "acp", LaunchMode::Background));
        profiles.insert("claude".to_string(), prof("Claude", "claude", LaunchMode::Window));
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.allow.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        self.bin
    }
}

#[test]
fn 排進佇列前先驗_缺執行檔_未授權資料夾_壞名字_不是背景設定_都回中文原因且不寫佇列() {
    let d = tempfile::tempdir().unwrap();
    let (work, cwd, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let ok = FakeQ { allow: cwd.path().to_path_buf(), bin: true };
    let cwd_s = cwd.path().to_string_lossy().to_string();
    let queue = work.path().join(pq::QUEUE_FILE);
    let no_bin = FakeQ { allow: cwd.path().to_path_buf(), bin: false };
    let e = queue_background(&no_bin, "grok", "小格", &cwd_s, None, work.path()).unwrap_err();
    assert!(e.contains("這台電腦找不到「grok」") && e.contains("請先安裝"), "{e}");
    let e = queue_background(&ok, "grok", "小格", &other.path().to_string_lossy(), None, work.path()).unwrap_err();
    assert!(e.contains("不在允許清單"), "{e}");
    assert!(queue_background(&ok, "grok", "-壞", &cwd_s, None, work.path()).unwrap_err().contains("視窗名格式不對"));
    assert!(queue_background(&ok, "claude", "小格", &cwd_s, None, work.path()).unwrap_err().contains("不是內建通道"));
    assert!(queue_background(&ok, "nope", "小格", &cwd_s, None, work.path()).unwrap_err().contains("沒有這個啟動設定"));
    assert!(!queue.exists(), "驗不過一行都不能寫進佇列");
    queue_background(&ok, "grok", "小格", &cwd_s, None, work.path()).unwrap();
    let text = std::fs::read_to_string(&queue).unwrap();
    let v: Value = serde_json::from_str(text.trim()).unwrap();
    assert_eq!((v["profile"].as_str(), v["name"].as_str()), (Some("grok"), Some("小格")));
    assert!(v.get("model").is_none(), "沒指定型號時佇列那一行不能有 model 這個鍵");
    let _ = d;
}

#[test]
fn 排進佇列_型號寫進那一行_消化端_parse_line_讀得回同一個型號() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let ok = FakeQ { allow: cwd.path().to_path_buf(), bin: true };
    let cwd_s = cwd.path().to_string_lossy().to_string();
    let queue = work.path().join(pq::QUEUE_FILE);
    queue_background(&ok, "grok", "小格", &cwd_s, Some("grok-4.1-fast"), work.path()).unwrap();
    queue_background(&ok, "grok", "小格二", &cwd_s, None, work.path()).unwrap();
    let text = std::fs::read_to_string(&queue).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2);
    let with = pq::parse_line(lines[0]).unwrap();
    assert_eq!(with.model.as_deref(), Some("grok-4.1-fast"), "寫的一端帶了型號，讀的一端要讀得回");
    assert_eq!(with.name, "小格");
    let without = pq::parse_line(lines[1]).unwrap();
    assert_eq!(without.model, None, "沒帶型號就讀回 None");
    let v: Value = serde_json::from_str(lines[1]).unwrap();
    assert!(v.get("model").is_none());
}

#[test]
fn agy_清單核對_不是_ok_讀不到_清單沒有回_false_有才放行() {
    use crate::agent_tools::models::Status;
    for st in [Status::Unavailable, Status::Error, Status::Pending] {
        assert_eq!(agy_listed(st, ["gemini-3-pro"], "gemini-3-pro").unwrap_err(), AGY_LIST_UNREADABLE, "{st:?} 要回讀不到，就算清單裡有也一樣");
    }
    assert_eq!(agy_listed(Status::Ok, ["a", "b"], "gemini-3-pro"), Ok(false), "清單沒有這個型號不能放行");
    assert_eq!(agy_listed(Status::Ok, ["a", "gemini-3-pro"], "gemini-3-pro"), Ok(true));
    assert_eq!(agy_listed(Status::Ok, Vec::<&str>::new(), "x"), Ok(false));
}

/// SystemEnv 的轉傳不能在測試裡開真視窗、寫真佇列，用原始碼守門：型號要原樣傳下去，agy 核對要經 agy_listed
#[test]
fn system_env_轉傳型號_開窗_排佇列_agy_核對_都原樣經過() {
    let src = crate::settings::src_scan::module_source("bridge/launcher.rs").replace("\r\n", "\n");
    let imp = &src[src.find("impl LaunchEnv for SystemEnv").unwrap()..];
    let imp = &imp[..imp.find("\n}\n").unwrap()];
    let fn_body = |sig: &str| -> String {
        let from = imp.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
        let rest = &imp[from..];
        rest[..rest.find("\n    }\n").unwrap()].to_string()
    };
    // #2903：start 與 start_fresh 共用 open，型號在 open 裡原樣傳給 start_remote_window（後面多一個預先指定的對話編號）
    let start = {
        let from = src.find("fn open(&self, config").expect("找不到 open");
        let rest = &src[from..];
        rest[..rest.find("\n    }\n").unwrap()].to_string()
    };
    assert!(start.contains("RemoteShow::real(bg), pi_args, model, session)"), "SystemEnv::open 要把 model 原樣傳給 start_remote_window：{start}");
    let enq = fn_body("fn enqueue_background(&self");
    assert!(enq.contains("profile, name, cwd, model, work_dir)"), "SystemEnv::enqueue_background 要把 model 原樣傳給 queue_background：{enq}");
    let agy = fn_body("fn agy_model_listed(&self");
    assert!(agy.contains("agy_listed(v.status, v.models.iter().map(|m| m.id.as_str()), model)"), "SystemEnv::agy_model_listed 要經 agy_listed 核對：{agy}");
}

struct TwoLists;
impl LaunchEnv for TwoLists {
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        Err("測試不讀設定".into())
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, _n: &str, _cwd: &str, _a: &[String], _m: Option<&str>) -> Result<u32, String> {
        Err("測試不開視窗".into())
    }
    fn agy_model_listed(&self, model: &str) -> Result<bool, String> {
        Ok(model == "gemini-3.8-flash")
    }
    fn muse_model_listed(&self, model: &str) -> Result<bool, String> {
        Ok(model == "muse-spark")
    }
}

#[test]
fn 遠端指定型號_muse_查_muse_的清單_其他查_agy_的() {
    let ask = |profile: &str, model: &str| TwoLists.model_listed(profile, model).unwrap();
    assert!(ask("muse", "muse-spark") && !ask("muse", "gemini-3.8-flash"));
    assert!(ask("gemini", "gemini-3.8-flash") && !ask("gemini", "muse-spark"));
}

struct VerifyEnv {
    windowless: bool,
    allow: PathBuf,
    max: u32,
}
impl LaunchEnv for VerifyEnv {
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        let mut profiles = HashMap::new();
        profiles.insert("claude".to_string(), prof("Claude", "claude", LaunchMode::Window));
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.allow.to_string_lossy()).unwrap()], max_per_hour: self.max })
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, _n: &str, _cwd: &str, _a: &[String], _m: Option<&str>) -> Result<u32, String> {
        Err("測試不開視窗".into())
    }
    fn windowless(&self) -> bool {
        self.windowless
    }
}

fn verify_run(windowless: bool, max: u32, awaiting: bool, listed: bool) -> (Result<String, String>, Arc<BridgeLog>) {
    let (got, log, _l) = verify_keep(windowless, max, awaiting, listed);
    (got, log)
}

fn verify_keep(windowless: bool, max: u32, awaiting: bool, listed: bool) -> (Result<String, String>, Arc<BridgeLog>, Arc<Launcher>) {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = Arc::new(VerifyEnv { windowless, allow: cwd.path().to_path_buf(), max });
    let log = Arc::new(BridgeLog::new(None));
    let relay = Arc::new(Relay::new("http://127.0.0.1:1".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(|| Some(vec![]));
    let (l, _rx) = Launcher::new(relay, log.clone(), work.path().to_path_buf(), env.clone(), names);
    let cfg = env.config(true).unwrap();
    let req = json!({"profile": "claude", "name": "小甲", "cwd": cwd.path().display().to_string()});
    let listed_names: Vec<String> = if listed { vec!["小甲".into()] } else { vec![] };
    let got = l.verify_with(&cfg, &req, &listed_names, None, &|_| awaiting);
    (got, log, l)
}

#[test]
fn _3816_無頭版擋下等確認的同名夥伴_才寫一行自驗紀錄() {
    let (got, log) = verify_run(true, 6, true, false);
    assert_eq!(got, Err("已經有叫「小甲」的視窗".to_string()));
    assert_eq!(log.count("[自驗"), 1);
    assert!(log.has("[自驗 #3816] 先開一個停在確認畫面的夥伴再遠端開同名（應被擋） 過"), "{:?}", log.recent());
    let line = log.recent().into_iter().find(|l| l.contains("[自驗")).unwrap();
    assert_eq!(line, "[自驗 #3816] 先開一個停在確認畫面的夥伴再遠端開同名（應被擋） 過", "只有固定詞彙加結果，不帶夥伴名");
}

#[test]
fn _3816_沒擋下_或擋的不是等確認的同名_都不寫自驗紀錄() {
    let (got, log) = verify_run(true, 6, false, false);
    assert!(got.is_ok(), "{got:?}");
    assert_eq!(log.count("[自驗"), 0, "沒擋下不寫");
    let (got, log) = verify_run(true, 0, false, false);
    assert!(got.unwrap_err().contains("超過上限"));
    assert_eq!(log.count("[自驗"), 0, "擋的原因是一小時上限，不是同名");
    let (got, log) = verify_run(true, 6, false, true);
    assert!(got.unwrap_err().contains("已經有叫"));
    assert_eq!(log.count("[自驗"), 0, "名單上已有同名不是等確認那一條，不寫");
    let (got, log) = verify_run(false, 6, true, false);
    assert!(got.is_err());
    assert_eq!(log.count("[自驗"), 0, "有視窗的版本不寫");
}

const REOPEN_LINE: &str = "[自驗 #3816] 關掉第一個再開同名（應開得起來） 過";

fn req_of(id: &str, who: &str) -> Value {
    json!({"id": id, "name": who})
}

#[test]
fn _3816_先被擋過_後來同名開成功_才寫開得起來那一行_只寫一次() {
    let (got, log, l) = verify_keep(true, 6, true, false);
    assert!(got.is_err());
    assert_eq!(log.count(REOPEN_LINE), 0, "只被擋、還沒開成功不寫");
    l.reopen.spawned(&req_of("id1", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 0, "啟動那一點不寫");
    l.note_reopened(&req_of("id0", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 0, "開窗編號對不上不寫");
    l.note_reopened(&req_of("id1", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 1, "{:?}", log.recent());
    l.reopen.spawned(&req_of("id1", "小甲"));
    l.note_reopened(&req_of("id1", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 1, "寫過就清掉，再開不重寫");
    assert_eq!(log.recent().into_iter().find(|x| x.contains("開得起來")).unwrap(), REOPEN_LINE, "只有固定詞彙加結果");
}

#[test]
fn _3816_平常開新夥伴_或擋的是別的名字_或有視窗版_都不寫開得起來那一行() {
    let (got, log, l) = verify_keep(true, 6, false, false);
    assert!(got.is_ok());
    l.reopen.spawned(&req_of("id1", "小甲"));
    l.note_reopened(&req_of("id1", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 0, "沒被擋過，平常開新夥伴不寫");
    let (_, log, l) = verify_keep(true, 6, true, false);
    l.reopen.spawned(&req_of("id1", "小乙"));
    l.note_reopened(&req_of("id1", "小乙"));
    assert_eq!(log.count(REOPEN_LINE), 0, "被擋的是小甲，開成功的是小乙");
    let (_, log, l) = verify_keep(false, 6, true, false);
    l.reopen.spawned(&req_of("id1", "小甲"));
    l.note_reopened(&req_of("id1", "小甲"));
    assert_eq!(log.count(REOPEN_LINE), 0, "有視窗的版本不記被擋、不寫");
}

#[test]
fn _3816_大小寫不同的同名也算同名() {
    let (_, log, l) = verify_keep(true, 6, true, false);
    l.reopen.spawned(&req_of("id1", "Ａ小甲"));
    l.reopen.blocked(&req_of("b", "Abc"));
    l.reopen.spawned(&req_of("id2", "aBC"));
    l.note_reopened(&req_of("id2", "ABC"));
    assert_eq!(log.count(REOPEN_LINE), 1);
}
