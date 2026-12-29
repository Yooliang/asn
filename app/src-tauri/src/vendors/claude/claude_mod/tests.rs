use super::*;
use std::cell::RefCell;

/// 假的 Runner：記下每次呼叫的參數，依序回預先排好的結果（排完了就回成功＋空輸出）
struct Fake {
    calls: RefCell<Vec<Vec<String>>>,
    replies: RefCell<Vec<Result<RunOut, String>>>,
}
fn ok(out: &str) -> Result<RunOut, String> {
    Ok(RunOut { code: Some(0), stdout: out.into(), stderr: String::new(), truncated: false })
}
fn bad(err: &str) -> Result<RunOut, String> {
    Ok(RunOut { code: Some(1), stdout: String::new(), stderr: err.into(), truncated: false })
}
impl Fake {
    fn new(replies: Vec<Result<RunOut, String>>) -> Self {
        Fake { calls: RefCell::new(vec![]), replies: RefCell::new(replies.into_iter().rev().collect()) }
    }
    fn log(&self) -> Vec<String> {
        self.calls.borrow().iter().map(|c| c.join(" ")).collect()
    }
}
impl Runner for Fake {
    fn run(&self, _c: &Path, args: &[&str]) -> Result<RunOut, String> {
        self.calls.borrow_mut().push(args.iter().map(|s| s.to_string()).collect());
        self.replies.borrow_mut().pop().unwrap_or_else(|| ok(""))
    }
}

pub(super) fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let m = t.path().join("claude-mod");
    std::fs::create_dir_all(m.join(".claude-plugin")).unwrap();
    std::fs::write(m.join(".claude-plugin").join("plugin.json"), r#"{"name":"asn","version":"1.2.3"}"#).unwrap();
    let d = t.path().join("data");
    std::fs::create_dir_all(&d).unwrap();
    (t, m, d)
}
pub(super) fn marker(d: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(d.join(MARKER_FILE)).ok()?).ok()
}
const CLAUDE: &str = "claude";

#[test]
fn 沒裝過_先查再加來源再安裝_參數與順序正確_且不帶disable() {
    let (_t, m, d) = dirs();
    let f = Fake::new(vec![ok("[]")]);
    let r = install_with(&f, Path::new(CLAUDE), &m, &d, 77, (true, false));
    assert_eq!(r, Outcome::Installed("1.2.3".into()));
    assert_eq!(r.line(), "Claude 外掛：已安裝（版本 1.2.3）");
    assert_eq!(f.log(), vec!["plugin list --json".to_string(), format!("plugin marketplace add {}", m.display()), "plugin install asn@asn --scope user".to_string()]);
    assert!(!f.log().iter().any(|l| l.contains("disable")));
    let mk = marker(&d).expect("要留標記");
    assert_eq!(mk["installedVersion"], "1.2.3");
    assert_eq!(mk["installedAt"], 77);
}

/// 一個舊標記（版本 1.0.0）：模擬「ASN 更新了，外掛資料夾是 1.2.3」
fn old_marker(d: &Path, m: &Path) {
    let body = serde_json::json!({ "installedVersion": "1.0.0", "installedAt": 1, "dir": m.to_string_lossy() });
    std::fs::write(d.join(MARKER_FILE), body.to_string()).unwrap();
}
fn no_toggle(f: &Fake) {
    assert!(!f.log().iter().any(|l| l.contains("enable") || l.contains("disable") || l.contains("install ")), "不可 enable／disable／install：{:?}", f.log());
}

#[test]
fn 第一次且已安裝版本相同_只補標記_不動任何東西() {
    let (_t, m, d) = dirs();
    let f = Fake::new(vec![ok(r#"[{"id":"asn@asn","enabled":false,"scope":"user","version":"1.2.3"}]"#)]);
    assert_eq!(install_with(&f, Path::new(CLAUDE), &m, &d, 1, (true, false)), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log(), vec!["plugin list --json".to_string()]);
    assert!(marker(&d).is_some());
}

#[test]
fn 版本變了_已安裝且被使用者停用_走更新_不enable_scope照list() {
    let (_t, m, d) = dirs();
    old_marker(&d, &m);
    let f = Fake::new(vec![ok(r#"[{"id":"other@x","enabled":true,"scope":"user"},{"id":"asn@asn","enabled":false,"scope":"project","version":"1.0.0","installPath":"x"}]"#)]);
    let r = run_with_claude(&f, &m, &d);
    assert_eq!(r, Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log(), vec!["plugin list --json".to_string(), "plugin marketplace update asn".to_string(), "plugin update asn@asn --scope project".to_string()]);
    no_toggle(&f);
    assert_eq!(marker(&d).unwrap()["installedVersion"], "1.2.3", "成功才更新標記");
}

#[test]
fn 版本變了_已安裝且啟用_同樣走更新() {
    let (_t, m, d) = dirs();
    old_marker(&d, &m);
    let f = Fake::new(vec![ok(r#"[{"id":"asn@asn","enabled":true,"scope":"user","version":"1.0.0"}]"#)]);
    assert_eq!(run_with_claude(&f, &m, &d), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log().last().unwrap(), "plugin update asn@asn --scope user");
    no_toggle(&f);
}

#[test]
fn 版本變了_使用者已解除安裝_不重裝_只更新標記() {
    let (_t, m, d) = dirs();
    old_marker(&d, &m);
    let f = Fake::new(vec![ok(r#"[{"id":"other@x","enabled":true,"scope":"user"}]"#)]);
    let r = run_with_claude(&f, &m, &d);
    assert_eq!(r, Outcome::Uninstalled);
    assert_eq!(f.log(), vec!["plugin list --json".to_string()], "不 marketplace add、不 install、不 update");
    assert_eq!(marker(&d).unwrap()["installedVersion"], "1.2.3");
    // 下次啟動標記版本一致，就完全不碰 claude
    let f2 = Fake::new(vec![]);
    assert_eq!(run_with_claude(&f2, &m, &d), Outcome::Installed("1.2.3".into()));
    assert!(f2.log().is_empty());
}

#[test]
fn 更新失敗_不更新標記_顯示原因_下次再試() {
    let (_t, m, d) = dirs();
    old_marker(&d, &m);
    let f = Fake::new(vec![ok(r#"[{"id":"asn@asn","enabled":true,"scope":"user","version":"1.0.0"}]"#), ok(""), bad("network down")]);
    let r = run_with_claude(&f, &m, &d);
    assert_eq!(r, Outcome::UpdateFailed("更新外掛失敗：network down".into()));
    assert_eq!(r.line(), "Claude 外掛：更新失敗：更新外掛失敗：network down");
    assert_eq!(marker(&d).unwrap()["installedVersion"], "1.0.0");
    // 下次啟動會再試
    let f2 = Fake::new(vec![ok(r#"[{"id":"asn@asn","enabled":true,"scope":"user","version":"1.0.0"}]"#)]);
    assert_eq!(run_with_claude(&f2, &m, &d), Outcome::Installed("1.2.3".into()));
    assert!(f2.log().iter().any(|l| l.starts_with("plugin update")));
}

#[test]
fn 來源重新整理失敗_就不跑update_也不更新標記() {
    let (_t, m, d) = dirs();
    old_marker(&d, &m);
    let f = Fake::new(vec![ok(r#"[{"id":"asn@asn","enabled":true,"scope":"user","version":"1.0.0"}]"#), bad("no such marketplace")]);
    let r = run_with_claude(&f, &m, &d);
    assert_eq!(r, Outcome::UpdateFailed("重新整理外掛來源失敗：no such marketplace".into()));
    assert_eq!(f.log().len(), 2);
    assert_eq!(marker(&d).unwrap()["installedVersion"], "1.0.0");
}

#[test]
fn 解析list輸出() {
    let j = r#"[{"id":"asn@asn","enabled":false,"scope":"user","version":"0.1.5","installPath":"C:/x"}]"#;
    assert_eq!(parse_listing(j), Some(Listed { scope: "user".into(), version: Some("0.1.5".into()) }));
    assert_eq!(parse_listing("[]"), None);
    assert_eq!(parse_listing(r#"[{"id":"asn@other"}]"#), None, "JSON 要比對 id，不是找子字串");
    assert_eq!(parse_listing("  asn@asn  v0.1.0  enabled"), Some(Listed { scope: "user".into(), version: None }));
    assert_eq!(parse_listing("No plugins installed"), None);
}

fn run_with_claude(f: &Fake, m: &Path, d: &Path) -> Outcome {
    run_asked(f, m, d, false)
}

fn run_asked(f: &Fake, m: &Path, d: &Path, again: bool) -> Outcome {
    let bin = d.parent().unwrap().join("fakebin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join(if cfg!(windows) { "claude.exe" } else { "claude" }), "").unwrap();
    run(f, bin.as_os_str(), &[], m, d, 9, again)
}

#[test]
fn 有標記就完全不碰claude() {
    let (_t, m, d) = dirs();
    write_marker(&d, &m, 5);
    let f = Fake::new(vec![]);
    let r = run(&f, OsStr::new(""), &[], &m, &d, 9, false);
    assert_eq!(r, Outcome::Installed("1.2.3".into()));
    assert!(f.log().is_empty());
    assert_eq!(marker(&d).unwrap()["installedAt"], 5, "標記不被改寫");
}

#[test]
fn _7931_按裝回來_沒有外掛就照第一次裝_沒裝成就下次開啟再試() {
    let (_t, m, d) = dirs();
    write_marker(&d, &m, 5);
    let bad_try = Fake::new(vec![ok("[]"), ok(""), bad("network down")]);
    assert_eq!(run_asked(&bad_try, &m, &d, true), Outcome::Failed("安裝外掛失敗：network down".into()));
    assert!(marker(&d).is_none(), "不留標記，下次開啟 ASN 會自己再試");
    let f = Fake::new(vec![ok("[]")]);
    assert_eq!(run_asked(&f, &m, &d, true), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log().last().map(String::as_str), Some("plugin install asn@asn --scope user"));
    assert_eq!(marker(&d).unwrap()["installedAt"], 9);
}

#[test]
fn _7931_ASN_換了資料夾_外掛來源改指到新的_不去讀舊資料夾() {
    const HERE: &str = r#"[{"id":"asn@asn","enabled":true,"scope":"user","version":"1.2.3"}]"#;
    let (t, m, d) = dirs();
    let add = format!("plugin marketplace add {}", m.display());
    write_marker(&d, &m, 5);
    let old = t.path().join("old").join("claude-mod");
    let body = serde_json::json!({ "installedVersion": "1.2.3", "installedAt": 1, "dir": old.to_string_lossy() });
    std::fs::write(d.join(MARKER_FILE), body.to_string()).unwrap();
    let f = Fake::new(vec![ok(HERE)]);
    assert_eq!(run_with_claude(&f, &m, &d), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log(), vec!["plugin list --json".to_string(), add.clone(), "plugin update asn@asn --scope user".to_string()]);
    assert_eq!(marker(&d).unwrap()["dir"].as_str(), Some(m.to_string_lossy().as_ref()));
    let again = Fake::new(vec![ok(HERE)]);
    assert_eq!(run_asked(&again, &m, &d, true), Outcome::Installed("1.2.3".into()));
    assert!(again.log().contains(&add), "清單上有、來源壞了也修得回來：{:?}", again.log());
    std::fs::write(d.join(MARKER_FILE), body.to_string()).unwrap();
    let older = Fake::new(vec![ok(HERE), bad("already exists")]);
    assert_eq!(run_with_claude(&older, &m, &d), Outcome::Installed("1.2.3".into()));
    assert_eq!(older.log()[2], "plugin marketplace update asn", "舊版 Claude 不讓重加，就照原本的做法");
}

#[test]
fn 找不到claude_安靜略過_不留標記() {
    let (t, m, d) = dirs();
    let f = Fake::new(vec![]);
    let r = run(&f, t.path().as_os_str(), &[], &m, &d, 1, false);
    assert_eq!(r, Outcome::NoClaude);
    assert_eq!(r.line(), "Claude 外掛：未安裝（找不到 Claude Code）");
    assert!(f.log().is_empty() && marker(&d).is_none());
}

#[test]
fn list不支援json_退回純文字查詢_版本不明就走更新() {
    let (_t, m, d) = dirs();
    let f = Fake::new(vec![bad("unknown option --json"), ok("  asn@asn  v0.1.0  enabled")]);
    assert_eq!(install_with(&f, Path::new(CLAUDE), &m, &d, 1, (true, false)), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log(), vec!["plugin list --json".to_string(), "plugin list".to_string(), "plugin marketplace update asn".to_string(), "plugin update asn@asn --scope user".to_string()]);
    no_toggle(&f);
}

#[test]
fn 來源已存在_加入失敗但列表有asn_就繼續安裝() {
    let (_t, m, d) = dirs();
    let f = Fake::new(vec![ok("[]"), bad("marketplace asn already exists"), ok("asn  (local)")]);
    assert_eq!(install_with(&f, Path::new(CLAUDE), &m, &d, 1, (true, false)), Outcome::Installed("1.2.3".into()));
    assert_eq!(f.log().last().unwrap(), "plugin install asn@asn --scope user");
}

#[test]
fn 安裝失敗_回報原因_不留標記_下次啟動會再試() {
    let (_t, m, d) = dirs();
    let f = Fake::new(vec![ok("[]"), ok(""), bad("\nboom: 需要互動設定\nmore")]);
    let r = install_with(&f, Path::new(CLAUDE), &m, &d, 1, (true, false));
    assert_eq!(r, Outcome::Failed("安裝外掛失敗：boom: 需要互動設定".into()));
    assert_eq!(r.line(), "Claude 外掛：安裝失敗：安裝外掛失敗：boom: 需要互動設定");
    assert!(marker(&d).is_none());
}

#[test]
fn 沒有外掛檔案_回報失敗_不跑任何指令() {
    let (t, _m, d) = dirs();
    let bin = t.path().join(if cfg!(windows) { "claude.exe" } else { "claude" });
    std::fs::write(&bin, "").unwrap();
    let f = Fake::new(vec![]);
    let r = run(&f, t.path().as_os_str(), &[], &t.path().join("沒有這個"), &d, 1, false);
    assert_eq!(r, Outcome::Failed("安裝資料夾裡找不到外掛檔案".into()));
    assert!(f.log().is_empty());
}

#[test]
fn 狀態文字都是純中文() {
    for o in [Outcome::Installed("1.0.0".into()), Outcome::Uninstalled, Outcome::NoClaude, Outcome::Failed("逾時".into()), Outcome::UpdateFailed("逾時".into())] {
        assert!(o.line().starts_with("Claude 外掛："));
    }
}

// ---- 以下用「假的 claude 執行檔」（腳本）驗證真的子程序：參數、乾淨環境、逾時 ----
pub(super) fn script(dir: &Path, body_win: &str, body_unix: &str) -> PathBuf {
    if cfg!(windows) {
        let p = dir.join("claude.cmd");
        std::fs::write(&p, format!("@echo off\r\n{body_win}\r\n")).unwrap();
        p
    } else {
        let p = dir.join("claude");
        std::fs::write(&p, format!("#!/bin/sh\n{body_unix}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }
}
pub(super) fn test_env(extra: &[(&str, &str)]) -> HashMap<String, String> {
    // 真的系統變數（cmd 需要 SystemRoot 等）＋幾個一定要被清掉的；再疊上測試用的暫存 home
    let mut vars: Vec<(String, String)> = std::env::vars().collect();
    vars.push(("CLAUDECODE".into(), "1".into()));
    vars.push(("CLAUDE_CODE_ENTRYPOINT".into(), "cli".into()));
    vars.push(("ASN_RELAY_KEY".into(), "secret-test".into()));
    let mut env = crate::launch::config::child_env_from(vars.into_iter());
    for (k, v) in extra {
        env.insert(k.to_string(), v.to_string());
    }
    env
}

#[test]
fn 真子程序_完整流程的參數順序_環境乾淨_用暫存home不碰真的設定() {
    let (t, m, d) = dirs();
    let fake_home = t.path().join("home");
    std::fs::create_dir_all(&fake_home).unwrap();
    let log = t.path().join("calls.log");
    let envlog = t.path().join("env.log");
    let bin_dir = t.path().join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    script(
        &bin_dir,
        // .cmd 是 UTF-8，路徑可能有中文（暫存資料夾在中文帳號底下，#762）：先切字碼頁，cmd 才讀得對
        &format!("chcp 65001 >nul\r\necho %*>> \"{}\"\r\necho CC[%CLAUDECODE%] EP[%CLAUDE_CODE_ENTRYPOINT%] KEY[%ASN_RELAY_KEY%] HOME[%USERPROFILE%]>> \"{}\"\r\nexit /b 0", log.display(), envlog.display()),
        &format!("echo \"$@\" >> '{}'\necho \"CC[$CLAUDECODE] EP[$CLAUDE_CODE_ENTRYPOINT] KEY[$ASN_RELAY_KEY] HOME[$USERPROFILE]\" >> '{}'\nexit 0", log.display(), envlog.display()),
    );
    let home_s = fake_home.to_string_lossy().into_owned();
    let runner = RealRunner { env: test_env(&[("USERPROFILE", &home_s), ("HOME", &home_s)]), timeout: Duration::from_secs(30) };
    let r = run(&runner, bin_dir.as_os_str(), &[], &m, &d, 3, false);
    assert_eq!(r, Outcome::Installed("1.2.3".into()), "{r:?}");
    let calls: Vec<String> = std::fs::read_to_string(&log).unwrap().lines().map(|l| l.trim().to_string()).collect();
    assert_eq!(calls, vec!["plugin list --json".to_string(), format!("plugin marketplace add {}", m.display()), "plugin install asn@asn --scope user".to_string()]);
    let envs = std::fs::read_to_string(&envlog).unwrap();
    assert_eq!(envs.lines().count(), 3);
    for l in envs.lines() {
        // Windows 沒設的變數會原樣印出 %名稱%，其他系統印空字串；兩者都不可出現我們塞進去的值
        assert!(!l.contains("CC[1]") && !l.contains("EP[cli]") && !l.contains("secret-test"), "環境沒清乾淨：{l}");
        assert!(l.contains(&format!("HOME[{home_s}]")), "子程序看到的 home 要是暫存的：{l}");
    }
    assert!(marker(&d).is_some());
    assert!(!fake_home.join(".claude").exists());
}

#[test]
fn 真子程序_逾時會中止並回報() {
    let (t, _m, _d) = dirs();
    let bin_dir = t.path().join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let claude = script(&bin_dir, "ping -n 41 127.0.0.1 >nul", "sleep 40");
    let runner = RealRunner { env: test_env(&[]), timeout: Duration::from_millis(600) };
    let t0 = Instant::now();
    let r = runner.run(&claude, &["plugin", "list"]);
    // 假程式睡 40 秒、逾時 600ms；上限 25 秒容納機器忙碌時的啟動延遲。逾時機制失效時會跑滿 40 秒而紅
    assert!(t0.elapsed() < Duration::from_secs(25), "逾時要在 600ms 附近就中止：{:?}", t0.elapsed());
    assert!(r.err().unwrap().contains("沒有回應"));
}

// ---- 守門：子程序的做法不能被改壞（改了要看到測試紅） ----
#[test]
fn 守門_子程序一律不開視窗_乾淨環境_stdin接空() {
    let src = include_str!("../claude_mod.rs");
    let body = &crate::settings::src_scan::prod_source(src);
    for needle in [".no_window()", ".env_clear()", "Stdio::null()", "child_env()"] {
        assert!(body.contains(needle), "claude_mod.rs 少了 {needle}");
    }
    let pat = format!("{}{}", "Command::", "new("); // 拆開寫，免得被 nowin.rs 的掃描器當成真的呼叫
    assert_eq!(body.matches(pat.as_str()).count(), 1, "所有子程序都要走 RealRunner 這一個入口");
}

#[test]
fn 守門_程式裡沒有任何enable或disable指令() {
    let src = include_str!("../claude_mod.rs");
    let body = &crate::settings::src_scan::prod_source(src);
    let calls: Vec<&str> = body.lines().filter(|l| l.contains("runner.run(")).collect();
    assert!(calls.len() >= 7, "少看到呼叫：{}", calls.len());
    assert!(calls.iter().all(|l| !l.contains("\"enable\"") && !l.contains("\"disable\"")), "不可自動啟用或停用外掛");
    // 只有更新路徑可以呼叫 update；重裝（install）只准出現在 first_install 一處
    assert_eq!(body.matches("\"install\"").count(), 1);
    assert_eq!(body.matches("fn first_install").count(), 1);
}

fn mk_cache(names: &[&str]) -> (tempfile::TempDir, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("cache").join("asn").join("asn");
    for n in names {
        std::fs::create_dir_all(root.join(n).join("sub")).unwrap();
        std::fs::write(root.join(n).join("sub").join("f.txt"), "x").unwrap();
    }
    (t, root)
}
fn left(root: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

#[test]
fn 清舊版_非版本名稱與檔案不碰_目前版本不存在就一個都不刪() {
    let (_t, root) = mk_cache(&["1.0.0", "1.1.0", "1.2.0", "latest", "1.2.0-beta", "..x", "tmp.1"]);
    std::fs::write(root.join("9.9.9"), "我是檔案").unwrap();
    prune_with(&root, "1.2.0", std::time::SystemTime::now(), &|_| Some(std::time::UNIX_EPOCH));
    assert_eq!(left(&root), vec!["..x", "1.1.0", "1.2.0", "1.2.0-beta", "9.9.9", "latest", "tmp.1"]);
    let (_t2, root2) = mk_cache(&["1.0.0", "1.1.0", "1.2.0"]);
    assert!(prune_plugin_cache(&root2, "2.0.0").is_empty(), "目前版本資料夾不存在＝新版沒裝好，不刪");
    assert!(prune_plugin_cache(&root2, "../x").is_empty());
    assert_eq!(left(&root2).len(), 3);
    assert!(prune_plugin_cache(&root2.join("不存在"), "1.2.0").is_empty());
}

#[test]
fn 清舊版_只動快取資料夾底下_連結指到外面的不跟著刪() {
    let (t, root) = mk_cache(&["1.0.0", "1.1.0", "1.2.0"]);
    let outside = t.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("keep.txt"), "別碰").unwrap();
    // 最舊的 0.5.0 是指向外面的連結（建立失敗的平台就略過這段）
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&outside, root.join("0.5.0")).is_ok();
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_dir(&outside, root.join("0.5.0")).is_ok();
    let gone = prune_with(&root, "1.2.0", std::time::SystemTime::now(), &|_| Some(std::time::UNIX_EPOCH));
    assert_eq!(gone, vec!["1.0.0".to_string()]);
    assert!(outside.join("keep.txt").is_file(), "連結目標不可被刪");
    if linked {
        assert!(root.join("0.5.0").exists() || std::fs::symlink_metadata(root.join("0.5.0")).is_ok(), "連結本身也不處理");
    }
    // 別的外掛與上層資料夾原封不動
    std::fs::create_dir_all(root.parent().unwrap().join("other").join("0.0.1")).unwrap();
    prune_with(&root, "1.2.0", std::time::SystemTime::now(), &|_| Some(std::time::UNIX_EPOCH));
    assert!(root.parent().unwrap().join("other").join("0.0.1").is_dir());
}

#[test]
fn 清舊版_快取路徑與守門() {
    assert_eq!(plugin_cache_root(Path::new("H")), Path::new("H").join(".claude").join("plugins").join("cache").join("asn").join("asn"));
    let src = include_str!("../claude_mod.rs");
    let body = &crate::settings::src_scan::prod_source(src);
    assert!(body.contains("prune_plugin_cache(&plugin_cache_root(&home), v)"), "run_real 要在新版裝好後清舊版");
}
fn days(n: u64) -> Duration {
    Duration::from_secs(n * 24 * 3600)
}

#[test]
fn 清舊版_保留目前版本_前一版_與七天內的版本_只刪超過七天的舊版_用數字排序() {
    let (_t, root) = mk_cache(&["0.9.0", "0.10.0", "0.10.1", "0.10.2", "0.2.0", "0.3.0"]);
    let now = std::time::SystemTime::now();
    // 0.10.0 兩天前、0.3.0 六天又 23 小時前＝仍在保護期；其餘 10 天以上
    let age = |p: &Path| -> Option<std::time::SystemTime> {
        let d = match p.file_name().unwrap().to_str().unwrap() {
            "0.10.0" => days(2),
            "0.3.0" => days(7) - Duration::from_secs(3600),
            _ => days(10),
        };
        Some(now - d)
    };
    let gone = prune_with(&root, "0.10.2", now, &age);
    assert_eq!(left(&root), vec!["0.10.0".to_string(), "0.10.1".to_string(), "0.10.2".to_string(), "0.3.0".to_string()]);
    assert_eq!(gone.len(), 2);
    // 剛好滿 7 天就可以刪
    let (_t2, root2) = mk_cache(&["1.0.0", "1.1.0", "1.2.0", "1.3.0"]);
    let gone2 = prune_with(&root2, "1.3.0", now, &|_| Some(now - days(7)));
    assert_eq!(left(&root2), vec!["1.2.0".to_string(), "1.3.0".to_string()]);
    assert_eq!(gone2.len(), 2);
}

#[test]
fn 清舊版_讀不到修改時間或時間在未來_一律保留_剛建好的資料夾不會被刪() {
    let (_t, root) = mk_cache(&["1.0.0", "1.1.0", "1.2.0", "1.3.0"]);
    let now = std::time::SystemTime::now();
    assert!(prune_with(&root, "1.3.0", now, &|_| None).is_empty());
    assert!(prune_with(&root, "1.3.0", now, &|_| Some(now + days(3))).is_empty());
    assert!(prune_plugin_cache(&root, "1.3.0").is_empty(), "真的修改時間＝剛剛，在保護期內");
    assert_eq!(left(&root).len(), 4);
}

#[test]
fn 回報給後台的外掛狀態_代號固定_版本只有已安裝才有_原因只留第一行且截斷() {
    use serde_json::json;
    assert_eq!(Outcome::Installed("0.4.2".into()).report(), json!({"state":"installed","version":"0.4.2"}));
    assert_eq!(Outcome::Installed(String::new()).report(), json!({"state":"installed"}));
    assert_eq!(Outcome::Uninstalled.report(), json!({"state":"removed"}));
    assert_eq!(Outcome::NoClaude.report(), json!({"state":"no_claude"}));
    assert_eq!(Outcome::Failed("安裝外掛失敗：網路不通\n第二行".into()).report(), json!({"state":"failed","reason":"安裝外掛失敗：網路不通"}));
    assert_eq!(Outcome::UpdateFailed("更新外掛失敗：x".into()).report(), json!({"state":"update_failed","reason":"更新外掛失敗：x"}));
    let long = Outcome::Failed("字".repeat(500)).report();
    assert_eq!(long["reason"].as_str().unwrap().chars().count(), 100, "後台上限 120 字，這邊先截 100");
}

#[test]
fn 全域狀態_設定後讀得到_清掉就是沒有() {
    set_report(Some(serde_json::json!({"state":"checking"})));
    assert_eq!(current_report(), Some(serde_json::json!({"state":"checking"})));
    set_report(None);
    assert_eq!(current_report(), None);
}

#[test]
fn 外掛裝在跑的這個帳號底下_查裝了沒也看同一處_不跟著_ASN_CLAUDE_HOME_8607() {
    let d = tempfile::tempdir().unwrap();
    let before = std::env::var_os("ASN_CLAUDE_HOME");
    std::env::set_var("ASN_CLAUDE_HOME", d.path());
    let (home, dir) = (plugin_home(), plugin_config_dir());
    match before {
        Some(v) => std::env::set_var("ASN_CLAUDE_HOME", v),
        None => std::env::remove_var("ASN_CLAUDE_HOME"),
    }
    assert_eq!(home, crate::identity::home_dir());
    assert_eq!(dir, crate::compact_window::config_dir_from(std::env::var_os("CLAUDE_CONFIG_DIR"), &home));
    assert!(!dir.unwrap().starts_with(d.path()), "裝在跑的帳號底下，卻去 ASN_CLAUDE_HOME 那邊查");
}

#[test]
fn 跑的帳號底下列著外掛_就算已安裝_沒列才算使用者拿掉了_8607() {
    let d = tempfile::tempdir().unwrap();
    let cfg = d.path().join(".claude");
    std::fs::create_dir_all(cfg.join("plugins")).unwrap();
    std::fs::write(cfg.join("plugins/installed_plugins.json"), serde_json::json!({ "plugins": { PLUGIN_ID: [] } }).to_string()).unwrap();
    let at = crate::compact_window::config_dir_from(None, d.path());
    assert!(matches!(plugin_file::settle(Outcome::Installed("1".into()), plugin_file::listed(at.as_deref())), Outcome::Installed(_)));
    std::fs::write(cfg.join("plugins/installed_plugins.json"), r#"{"plugins":{}}"#).unwrap();
    assert!(matches!(plugin_file::settle(Outcome::Installed("1".into()), plugin_file::listed(at.as_deref())), Outcome::Uninstalled));
}
