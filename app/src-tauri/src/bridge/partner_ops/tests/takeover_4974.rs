use super::*;
use super::takeover::{Site, TakeoverReq};
use crate::launch::resume::project_dir_name;

const SID: &str = "sid-220";

struct Case {
    r: Rig,
    req: TakeoverReq,
    bin: PathBuf,
    extra: PathBuf,
}

fn args_of(c: &Case) -> Vec<String> {
    let extra = c.extra.to_string_lossy().into_owned();
    let bin = c.bin.to_string_lossy().into_owned();
    [&bin, "--dangerously-skip-permissions", "--model", "opus[1m]", "-n", "目標", "--resume", SID, "--add-dir", &extra, "--mcp-config", r#"{"a":"b c"}"#, "--append-system-prompt", ""].map(String::from).to_vec()
}

fn set_cmd(r: &Rig, args: &[String]) {
    r.os().cmd.lock().unwrap().insert(220, crate::launch::local::win_cmdline(args));
}

fn transcript(r: &Rig, folder: &str, text: &str) {
    let dir = r.projects.join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{SID}.jsonl")), text).unwrap();
}

fn case_with(o: Opt) -> Case {
    let r = rig(o);
    let dir = r.tmp.path().join("bin 資料夾");
    std::fs::create_dir_all(&dir).unwrap();
    let bin = dir.join("claude");
    std::fs::write(&bin, "#!/bin/sh\n{ printf '%s\\0' \"$PWD\" \"$CLAUDE_CONFIG_DIR\" \"$@\"; } > \"$(dirname \"$0\")/got\"\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let extra = r.tmp.path().join("加掛 it's $HOME");
    std::fs::remove_file(r.projects.join("D--Github-工作").join(format!("{SID}.jsonl"))).unwrap();
    transcript(&r, &project_dir_name(&r.work.to_string_lossy()), "{\"type\":\"user\"}\n");
    let partner_id = rig_partner(&r, "目標").parse().unwrap();
    *r.env.appear.lock().unwrap() = Some((501, SID.into()));
    let c = Case { r, req: TakeoverReq { partner_id, pid: 220, session_id: SID.into() }, bin, extra };
    set_cmd(&c.r, &args_of(&c));
    c
}

fn case() -> Case {
    case_with(Opt::default())
}

fn site(r: &Rig, os: &'static str) -> Site {
    Site { os, config_root: Some(r.tmp.path().to_path_buf()), home_root: r.tmp.path().join("home"), path: None }
}

fn run(c: &Case) -> Value {
    c.r.ops.takeover_at(&c.req, &site(&c.r, "linux"))
}

fn session(c: &Case, pid: u32, sid: &str, window_title: &str, status: &str) {
    write_session(&c.r.sessions, pid, sid, window_title, status, &c.r.work.to_string_lossy());
}

#[track_caller]
fn kept(c: &Case, v: &Value, why: &str) {
    assert_eq!((v["ok"].as_bool(), v["stage"].as_str(), v["closed"].as_bool()), (Some(false), Some("check"), Some(false)), "{v}");
    assert!(v["reason"].as_str().unwrap().contains(why), "{v}");
    assert_eq!(v["manual"], "", "舊的還開著，不給會開出第二扇的指令");
    assert!(c.r.terminated().is_empty() && c.r.os().closed.lock().unwrap().is_empty() && c.r.launched().is_empty(), "什麼都不能動：{v}");
}

#[test]
fn _4974_接手成功_只結束認得的那一棵_原本參數照舊帶回() {
    let c = case();
    let v = run(&c);
    assert_eq!((v["ok"].as_bool(), v["newPid"].as_u64(), v["sessionId"].as_str()), (Some(true), Some(501), Some(SID)), "{v}");
    assert_eq!(c.r.terminated(), vec![221, 220], "使用者的終端機 110、別人的 231 不碰");
    let (_, cwd, argv) = c.r.launched().remove(0);
    assert_eq!(cwd, c.r.work);
    let extra = c.extra.to_string_lossy().into_owned();
    let want = [&c.bin.to_string_lossy(), "-n", "目標", "--resume", SID, "--model", "opus[1m]", "--dangerously-skip-permissions", "--add-dir", &extra, "--mcp-config", r#"{"a":"b c"}"#, "--append-system-prompt", ""];
    assert_eq!(argv, want);
    assert!(!c.r.sessions.join("220.json").exists(), "舊記錄清掉");
}

#[test]
fn _4974_這台系統還不能接手_不關() {
    let c = case();
    let v = c.r.ops.takeover_at(&c.req, &site(&c.r, "macos"));
    kept(&c, &v, "還不能接手");
}

#[test]
fn _4974_同一位正在做別的操作_不關() {
    let c = case();
    let _turn = c.r.ops.turn_guard(c.req.partner_id.to_string()).unwrap();
    kept(&c, &run(&c), "正在做別的操作");
}

#[test]
fn _4974_別條路剛登記要開同一位_不關() {
    let c = case();
    assert!(c.r.env.claim_opening(SID, &c.req.partner_id));
    kept(&c, &run(&c), crate::launch::opening::BUSY);
}

#[test]
fn _4974_收發室與_asn_自己的視窗_不關() {
    let c = case();
    session(&c, 220, SID, "T-ASN", "idle");
    kept(&c, &run(&c), PROTECTED);
}

#[test]
fn _4974_這位沒有開著的視窗_不關() {
    let mut c = case();
    c.req.partner_id = crate::bridge::alert_key::test_partner("沒這位");
    kept(&c, &run(&c), NO_PARTNER_WINDOW);
}

#[test]
fn _4974_畫面查到之後視窗換了程序_不關() {
    let mut c = case();
    c.req.pid = 231;
    kept(&c, &run(&c), "視窗已經換了");
}

#[test]
fn _4974_畫面查到之後換了別段對話_不關() {
    let c = case();
    session(&c, 220, "sid-別段", "目標", "idle");
    kept(&c, &run(&c), "對話已經換了");
}

#[test]
fn _4974_asn_自己開的視窗_不用接手() {
    let c = case_with(Opt { asn_host: true, ..Opt::default() });
    kept(&c, &run(&c), "本來就是 ASN 開的");
}

#[test]
fn _4974_在忙或讀不到忙不忙_不關() {
    for status in ["busy", "waiting", ""] {
        let c = case();
        session(&c, 220, SID, "目標", status);
        kept(&c, &run(&c), "還在忙");
    }
}

#[test]
fn _4974_遠端管理開關關著_本機照樣接手() {
    let c = case_with(Opt { allow_first: 0, ..Opt::default() });
    assert_eq!(run(&c)["ok"], true);
}

#[test]
fn _4974_接手只有本機畫面的指令叫得到_別台經收發室叫不到() {
    fn walk(dir: &std::path::Path, root: &std::path::Path, hits: &mut std::collections::BTreeSet<String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if rel.contains("tests") {
                continue;
            }
            if path.is_dir() {
                walk(&path, root, hits);
            } else if rel.ends_with(".rs") {
                let src = std::fs::read_to_string(&path).unwrap();
                if ["takeover_claude(", "takeover_at(", "partner_ops::takeover", "claude_takeover_"].iter().any(|n| src.contains(n)) {
                    hits.insert(rel);
                }
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut hits = std::collections::BTreeSet::new();
    walk(&root, &root, &mut hits);
    let local = ["bridge/name_gate.rs", "bridge/partner_ops/takeover.rs", "lib.rs", "lib/partner_cmds.rs"];
    assert!(hits.iter().all(|f| local.contains(&f.as_str())), "接手只能從本機畫面叫：{hits:?}");
    for entry in std::fs::read_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities")).unwrap() {
        assert!(!std::fs::read_to_string(entry.unwrap().path()).unwrap().contains("\"remote\""), "本機指令不開放給遠端網頁");
    }
}

#[test]
fn _4974_終端服務開不了新視窗_不關() {
    let c = case();
    *c.r.env.blocked.lock().unwrap() = Some("缺元件".into());
    kept(&c, &run(&c), "原本的視窗沒有關閉。缺元件");
}

#[test]
fn _4974_工作資料夾不存在_不關() {
    let c = case();
    std::fs::remove_dir_all(&c.r.work).unwrap();
    kept(&c, &run(&c), "不存在了");
}

#[test]
fn _4974_資料夾不在允許清單_不關_寫出哪個資料夾和怎麼加_也不自動加() {
    let c = case();
    *c.r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[]));
    let v = run(&c);
    kept(&c, &v, "不在這台電腦允許的清單內");
    let reason = v["reason"].as_str().unwrap();
    assert!(reason.contains(&*c.r.work.to_string_lossy()) && reason.contains("設定 → 啟動設定") && reason.contains("可以開新夥伴的資料夾"), "{reason}");
    assert!(c.r.env.cfg.lock().unwrap().as_ref().unwrap().cwd_allow.is_empty());
}

#[test]
fn _4974_啟動設定讀不到或沒有_claude_不關() {
    let c = case();
    *c.r.env.cfg.lock().unwrap() = Err("設定壞了".into());
    kept(&c, &run(&c), "讀不到這台的啟動設定");
    let mut cfg = launch_cfg(&[&c.r.work]);
    cfg.profiles.clear();
    *c.r.env.cfg.lock().unwrap() = Ok(cfg);
    kept(&c, &run(&c), "沒有可用的 Claude");
}

#[test]
fn _4974_名字不合規則_不關() {
    let c = case();
    session(&c, 220, SID, "目 標!", "idle");
    kept(&c, &run(&c), "命名規則");
}

#[test]
fn _4974_claude_會當成同名的另一扇_不關() {
    let c = case();
    session(&c, 220, SID, "甲-乙", "idle");
    session(&c, 231, "sid-231", "甲 乙", "idle");
    kept(&c, &run(&c), "當成同一個名字");
}

#[test]
fn _4974_對話編號格式不對_不關() {
    let mut c = case();
    c.req.session_id = "../x".into();
    session(&c, 220, "../x", "目標", "idle");
    kept(&c, &run(&c), NO_SESSION_ID);
}

#[test]
fn _4974_名字被別的活視窗用著_不關() {
    let c = case();
    session(&c, 231, "sid-231", "目標", "idle");
    kept(&c, &run(&c), "另一個視窗叫");
}

#[test]
fn _4974_同一段對話還有另一扇_不關() {
    let c = case();
    session(&c, 231, SID, "別人", "idle");
    kept(&c, &run(&c), "另一個視窗開著");
}

#[test]
fn _4974_沒有對話紀錄或是空檔_不關() {
    let c = case();
    transcript(&c.r, &project_dir_name(&c.r.work.to_string_lossy()), "");
    kept(&c, &run(&c), "還沒講過話");
    std::fs::remove_dir_all(&c.r.projects).unwrap();
    kept(&c, &run(&c), "還沒講過話");
}

#[test]
fn _4974_紀錄在別的資料夾底下_重開接不回_不關() {
    let c = case();
    std::fs::remove_dir_all(&c.r.projects).unwrap();
    transcript(&c.r, "-somewhere-else", "{}\n");
    kept(&c, &run(&c), "讀不到原本的對話");
}

#[test]
fn _4974_啟動程式找不到_不關() {
    let c = case();
    std::fs::remove_file(&c.bin).unwrap();
    kept(&c, &run(&c), "找不到啟動 Claude 要用的程式");
}

#[test]
fn _4974_命令列只寫_claude_而找不到_改用啟動設定的那一支() {
    let c = case();
    let mut args = args_of(&c);
    args[0] = "claude".into();
    set_cmd(&c.r, &args);
    let mut cfg = launch_cfg(&[&c.r.work]);
    cfg.profiles.get_mut("claude").unwrap().command = c.bin.to_string_lossy().into_owned();
    *c.r.env.cfg.lock().unwrap() = Ok(cfg);
    assert_eq!(run(&c)["ok"], true);
    assert_eq!(c.r.launched()[0].2[0], c.bin.to_string_lossy());
}

#[test]
fn _4974_除錯旗標後面那段是它的篩選值要留著() {
    let c = case();
    set_cmd(&c.r, &[c.bin.to_string_lossy().into_owned(), "--debug".into(), "api".into()]);
    assert_eq!(run(&c)["ok"], true);
    assert!(c.r.launched()[0].2.windows(2).any(|w| w[0] == "--debug" && w[1] == "api"), "{:?}", c.r.launched()[0].2);
}

#[test]
fn _4974_開窗時帶的第一句話不再送一次() {
    for tail in [vec!["把資料刪掉"], vec!["--verbose", "把資料刪掉"], vec!["--", "把資料刪掉"], vec!["--resume", SID, "把資料刪掉"], vec!["--worktree", "新分支"], vec!["--model", "opus", "把資料刪掉"], vec!["--model=opus", "把資料刪掉"], vec!["--permission-mode", "plan", "把資料刪掉"], vec!["-n", "舊名", "把資料刪掉"], vec!["--chrome", "把資料刪掉"], vec!["--ide", "把資料刪掉"], vec!["--worktree", "新分支", "--tmux"], vec!["--worktree", "新分支", "--tmux=classic"]] {
        let c = case();
        let args: Vec<String> = std::iter::once(c.bin.to_string_lossy().into_owned()).chain(tail.iter().map(|s| s.to_string())).collect();
        set_cmd(&c.r, &args);
        assert_eq!(run(&c)["ok"], true, "{tail:?}");
        let argv = c.r.launched()[0].2.clone();
        assert!(!argv.iter().any(|a| a == "把資料刪掉" || a == "新分支" || a == "--worktree" || a.starts_with("--tmux")), "{argv:?}");
    }
}

#[test]
fn _4974_帶值旗標後面的第一句話不再送一次() {
    for flag in [
        "--resume", "-r", "--permission-mode", "--settings", "--effort", "--append-system-prompt", "--system-prompt", "--agent", "--fallback-model", "--debug-file", "--agents", "--autocompact", "--plugin-dir",
        "--plugin-url", "--setting-sources", "--system-prompt-snapshot", "--input-format", "--output-format", "--json-schema", "--max-budget-usd", "--permission-prompts", "--environment",
        "--remote-control-session-name-prefix", "--prompt-suggestions", "--from-pr", "--cloud", "--teleport", "--remote-control", "--debug", "-d",
    ] {
        let c = case();
        let value = if flag == "--resume" || flag == "-r" { SID } else { "值" };
        let args: Vec<String> = [c.bin.to_string_lossy().as_ref(), flag, value, "把資料刪掉"].iter().map(|s| s.to_string()).collect();
        set_cmd(&c.r, &args);
        assert_eq!(run(&c)["ok"], true, "{flag}");
        let argv = c.r.launched()[0].2.clone();
        assert!(!argv.iter().any(|a| a == "把資料刪掉"), "{flag}: {argv:?}");
    }
}

struct FlipOnClaim(Arc<FakeEnv>, Box<dyn Fn() + Send + Sync>);

impl OpsEnv for FlipOnClaim {
    fn os(&self) -> &dyn Os { self.0.os() }
    fn allow_remote(&self) -> bool { self.0.allow_remote() }
    fn launch(&self, plan: &Plan) -> Result<(), String> { self.0.launch(plan) }
    fn now_ms(&self) -> u64 { self.0.now_ms() }
    fn timing(&self) -> Timing { self.0.timing() }
    fn mod_wait_ms(&self) -> u64 { self.0.mod_wait_ms() }
    fn mod_probe_ms(&self) -> u64 { self.0.mod_probe_ms() }
    fn launch_config(&self) -> Result<LaunchConfig, String> { self.0.launch_config() }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> { self.0.tell(to, text) }
    fn progress(&self, id: &str, detail: &str) -> Result<(), String> { self.0.progress(id, detail) }
    fn handoff_wait_ms(&self) -> u64 { self.0.handoff_wait_ms() }
    fn handoff_poll_ms(&self) -> u64 { self.0.handoff_poll_ms() }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool {
        (self.1)();
        self.0.claim_opening(session, who)
    }
    fn release_opening(&self, session: &str, who: &PartnerId) { self.0.release_opening(session, who) }
}

#[test]
fn _4974_查完到關之前又忙起來_最後一次查擋下_不關() {
    let c = case();
    let (sessions, cwd) = (c.r.sessions.clone(), c.r.work.to_string_lossy().into_owned());
    let flip = Box::new(move || write_session(&sessions, 220, SID, "目標", "busy", &cwd));
    let env = Arc::new(FlipOnClaim(c.r.env.clone(), flip));
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let dirs = OpsDirs { sessions: (&c.r.sessions).into(), status: c.r.status.clone(), control: c.r.control.clone(), projects: (&c.r.projects).into() };
    let ops = PartnerOps::new(relay, c.r.log.clone(), c.r.handoff.clone(), env, dirs, Arc::new(|_, _| false));
    ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
    kept(&c, &ops.takeover_at(&c.req, &site(&c.r, "linux")), "還在忙");
    assert!(c.r.env.claim_opening(SID, &crate::bridge::alert_key::test_partner("下一位")), "沒做成要放掉登記");
}

#[test]
fn _4974_原本的關不掉_不開新的() {
    let c = case();
    c.r.os().immortal.lock().unwrap().extend([220, 221]);
    let v = run(&c);
    assert_eq!((v["stage"].as_str(), v["closed"].as_bool()), (Some("close"), Some(false)), "{v}");
    assert_eq!(v["manual"], "");
    assert!(c.r.launched().is_empty());
}

#[cfg(unix)]
fn assert_manual_resumes(c: &Case, v: &Value) {
    let manual = v["manual"].as_str().unwrap();
    let mut status = None;
    for _ in 0..50 {
        status = std::process::Command::new("/bin/sh").no_window().args(["-c", manual]).status().ok();
        if status.is_some_and(|s| s.success()) {
            break;
        }
    }
    assert!(status.is_some_and(|s| s.success()), "{manual}");
    let got = std::fs::read(c.bin.with_file_name("got")).unwrap();
    let got: Vec<String> = got.split(|b| *b == 0).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
    let extra = c.extra.to_string_lossy().into_owned();
    let want = [&c.r.work.to_string_lossy(), &c.r.tmp.path().to_string_lossy(), "-n", "目標", "--resume", SID, "--model", "opus[1m]", "--dangerously-skip-permissions", "--add-dir", &extra, "--mcp-config", r#"{"a":"b c"}"#, "--append-system-prompt", "", ""];
    assert_eq!(got, want, "{manual}");
}

#[cfg(unix)]
use crate::nowin::NoWindow;

#[cfg(unix)]
#[test]
fn _4974_關掉後開不起來_給的指令真的接回同一段對話() {
    let c = case();
    *c.r.env.appear.lock().unwrap() = None;
    *c.r.env.launch_err.lock().unwrap() = Some(("終端服務沒回應".into(), false));
    let v = run(&c);
    assert_eq!((v["stage"].as_str(), v["closed"].as_bool()), (Some("launch"), Some(true)), "{v}");
    let reason = v["reason"].as_str().unwrap();
    assert!(reason.contains("已經關掉了") && reason.contains("終端服務沒回應"), "{reason}");
    assert_manual_resumes(&c, &v);
    assert!(c.r.env.claim_opening(SID, &crate::bridge::alert_key::test_partner("下一位")), "沒開成要放掉登記");
}

#[cfg(unix)]
#[test]
fn _4974_送出開啟但一直沒上線_講舊的已經關了並給接回指令() {
    let c = case();
    *c.r.env.appear.lock().unwrap() = None;
    let v = run(&c);
    assert_eq!((v["ok"].as_bool(), v["stage"].as_str(), v["closed"].as_bool()), (Some(false), Some("verify"), Some(true)), "{v}");
    assert!(v["reason"].as_str().unwrap().contains("已經關掉了"), "{v}");
    assert_manual_resumes(&c, &v);
    assert!(!c.r.env.claim_opening(SID, &crate::bridge::alert_key::test_partner("下一位")), "新的可能只是開得慢，登記要留著，不然會開出第二扇");
}

#[test]
fn _4974_出現的是別段對話的視窗_不算接手成功() {
    let c = case();
    *c.r.env.appear.lock().unwrap() = Some((501, "sid-全新".into()));
    assert_eq!(run(&c)["stage"], "verify");
}

#[test]
fn _4974_windows_的接回指令是_powershell_寫法() {
    let c = case();
    *c.r.env.appear.lock().unwrap() = None;
    let v = c.r.ops.takeover_at(&c.req, &site(&c.r, "windows"));
    let manual = v["manual"].as_str().unwrap();
    assert!(manual.starts_with("$env:CLAUDE_CONFIG_DIR = '") && manual.contains("Set-Location -LiteralPath '") && manual.contains("--resume sid-220") && manual.contains("it''s $HOME"), "{manual}");
}

#[test]
fn _4974_收發室沒在跑_回白話_不是靜默() {
    let c = case();
    let v = super::takeover::takeover(None, &c.req);
    kept(&c, &v, "收發室還沒啟動好");
}

fn look(c: &Case, os: &'static str) -> Value {
    c.r.ops.takeover_look_at(&c.req.partner_id, &site(&c.r, os))
}

#[track_caller]
fn untouched(c: &Case) {
    assert!(c.r.terminated().is_empty() && c.r.os().closed.lock().unwrap().is_empty() && c.r.launched().is_empty(), "查詢什麼都不能動");
    assert!(c.r.env.claim_opening(SID, &crate::bridge::alert_key::test_partner("下一位")), "查詢不能佔住開窗登記");
    c.r.env.release_opening(SID, &crate::bridge::alert_key::test_partner("下一位"));
}

#[test]
fn _4974_查詢_別的終端開的_可以接手_什麼都不動() {
    let c = case();
    let v = look(&c, "linux");
    assert_eq!((v["external"].as_bool(), v["ok"].as_bool(), v["pid"].as_u64(), v["sessionId"].as_str()), (Some(true), Some(true), Some(220), Some(SID)), "{v}");
    untouched(&c);
}

#[test]
fn _4974_查詢的擋下原因和按下接手同一句() {
    let broken: [fn(&Case); 3] = [
        |c| session(c, 220, SID, "目標", "busy"),
        |c| *c.r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[])),
        |c| session(c, 220, SID, "目 標!", "idle"),
    ];
    for spoil in broken {
        let c = case();
        spoil(&c);
        let (seen, done) = (look(&c, "linux"), run(&c));
        assert_eq!((seen["external"].as_bool(), seen["ok"].as_bool()), (Some(true), Some(false)), "{seen}");
        assert_eq!(seen["reason"], done["reason"]);
        untouched(&c);
    }
}

#[test]
fn _4974_查詢_這台系統不能接手_寫原因() {
    let c = case();
    let v = look(&c, "macos");
    assert!(v["external"] == true && v["ok"] == false && v["reason"].as_str().unwrap().contains("還不能接手"), "{v}");
}

#[test]
fn _4974_查詢_asn_開的視窗和沒有視窗_不算別的終端開的() {
    let c = case_with(Opt { asn_host: true, ..Opt::default() });
    assert_eq!(look(&c, "linux"), json!({ "external": false }));
    let c = case();
    let other = crate::bridge::alert_key::test_partner("沒這位");
    assert_eq!(c.r.ops.takeover_look_at(&other, &site(&c.r, "linux")), json!({ "external": false }));
    assert_eq!(super::takeover::takeover_look(None, &super::takeover::TakeoverLookReq { partner_id: other }), json!({ "external": false }));
}
