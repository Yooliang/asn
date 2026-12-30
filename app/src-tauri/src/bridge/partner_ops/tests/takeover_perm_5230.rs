use super::takeover_4974::{args_of, case, run, set_cmd, site, transcript, Case};
use super::takeover_switch_7443::ops_over;
use super::*;
use crate::launch::auto_resume::perm_args_from_argv;
use crate::launch::resume::project_dir_name;

fn plain_cmd(c: &Case) {
    let args: Vec<String> = args_of(c).into_iter().filter(|a| a != "--dangerously-skip-permissions").collect();
    set_cmd(&c.r, &args);
}

fn modes(c: &Case, lines: &[&str]) {
    let text: String = lines.iter().map(|m| format!("{{\"type\":\"permission-mode\",\"permissionMode\":\"{m}\",\"sessionId\":\"sid-220\"}}\n{{\"type\":\"user\"}}\n")).collect();
    transcript(&c.r, &project_dir_name(&c.r.work.to_string_lossy()), &text);
}

fn launched(c: &Case, v: &Value) -> Vec<String> {
    assert_eq!(v["ok"].as_bool(), Some(true), "{v}");
    c.r.launched().remove(0).2
}

#[test]
fn _5230_命令列沒旗標_對話檔最後的模式是auto_接手後帶上() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["plan", "auto"]);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", "auto"], "{argv:?}");
    assert_eq!(v["note"], "", "{v}");
}

#[test]
fn _5230_其他可帶的模式_照對話檔的值() {
    for m in ["acceptEdits", "plan", "dontAsk"] {
        let c = case();
        plain_cmd(&c);
        modes(&c, &[m]);
        let argv = launched(&c, &run(&c));
        assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", m], "{argv:?}");
    }
}

#[test]
fn _5230_命令列已有權限旗標_以命令列為準_不重複加() {
    let c = case();
    let mut args = args_of(&c);
    args.retain(|a| a != "--dangerously-skip-permissions");
    args.splice(1..1, ["--permission-mode".to_string(), "acceptEdits".to_string()]);
    set_cmd(&c.r, &args);
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", "acceptEdits"], "{argv:?}");
    assert_eq!(argv.iter().filter(|a| a.as_str() == "--permission-mode").count(), 1, "{argv:?}");
}

#[test]
fn _5230_對話檔寫手動或預設_不亂加旗標() {
    for m in ["manual", "default"] {
        let c = case();
        plain_cmd(&c);
        modes(&c, &[m]);
        let v = run(&c);
        let argv = launched(&c, &v);
        assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
        assert_eq!(v["note"], "", "{v}");
    }
}

#[test]
fn _5230_略過所有確認不自動帶_白話講原因() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["bypassPermissions"]);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
    assert!(v["note"].as_str().unwrap().contains("略過所有確認"), "{v}");
}

#[test]
fn _5230_對話檔讀不到模式_白話提示且不加旗標() {
    let c = case();
    plain_cmd(&c);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
    assert!(v["note"].as_str().unwrap().contains("沒讀到原本視窗的權限模式"), "{v}");
}

#[test]
fn _5230_對話檔中間有一行壞掉_跳過那行_仍取最後的模式() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["auto"]);
    let dir = c.r.projects.join(project_dir_name(&c.r.work.to_string_lossy()));
    let file = std::fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let mut bytes = std::fs::read(&file).unwrap();
    bytes.extend_from_slice(b"{\"type\":\"user\",\"text\":\"\xff\xfe\"}\n");
    bytes.extend_from_slice(b"{\"type\":\"permission-mode\",\"permissionMode\":\"manual\",\"sessionId\":\"sid-220\"}\n");
    std::fs::write(&file, bytes).unwrap();
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
}

#[test]
fn _5465_命令列只有允許略過的旗標_照對話檔補模式_並保留原旗標() {
    let c = case();
    let mut args = args_of(&c);
    args.retain(|a| a != "--dangerously-skip-permissions");
    args.splice(1..1, ["--allow-dangerously-skip-permissions".to_string()]);
    set_cmd(&c.r, &args);
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert!(argv.iter().any(|a| a == "--permission-mode") && argv.iter().any(|a| a == "auto"), "{argv:?}");
    assert!(argv.iter().any(|a| a == "--allow-dangerously-skip-permissions"), "{argv:?}");
}

#[test]
fn _5465_命令列有略過確認的旗標_仍以命令列為準() {
    let c = case();
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert!(argv.iter().any(|a| a == "--dangerously-skip-permissions"), "{argv:?}");
    assert!(!argv.iter().any(|a| a == "--permission-mode"), "{argv:?}");
}

struct SaysLast(Arc<FakeEnv>, PathBuf, String);

impl Os for SaysLast {
    fn cmdline(&self, pid: u32) -> Option<String> { self.0.os.cmdline(pid) }
    fn cwd(&self, pid: u32) -> Option<String> { self.0.os.cwd(pid) }
    fn stdin_on_terminal(&self, pid: u32) -> Option<bool> { self.0.os.stdin_on_terminal(pid) }
    fn processes(&self) -> Vec<Proc> { self.0.os.processes() }
    fn alive(&self, pid: u32) -> bool { self.0.os.alive(pid) }
    fn close_window(&self, pid: u32) -> bool { self.0.os.close_window(pid) }
    fn own_pid(&self) -> u32 { self.0.os.own_pid() }
    fn started_ms(&self, pid: u32) -> Option<u64> { self.0.os.started_ms(pid) }
    fn sleep(&self, ms: u64) { self.0.os.sleep(ms) }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.0.os.terminate(pid)?;
        if pid == 220 {
            let said = std::fs::read_to_string(&self.1).unwrap();
            std::fs::write(&self.1, said + &self.2).unwrap();
        }
        Ok(())
    }
}

impl OpsEnv for SaysLast {
    fn os(&self) -> &dyn Os { self }
    fn allow_remote(&self) -> bool { self.0.allow_remote() }
    fn launch(&self, plan: &Plan) -> Result<(), String> { self.0.launch(plan) }
    fn now_ms(&self) -> u64 { self.0.now_ms() }
    fn timing(&self) -> Timing { self.0.timing() }
    fn mod_wait_ms(&self) -> u64 { self.0.mod_wait_ms() }
    fn mod_probe_ms(&self) -> u64 { self.0.mod_probe_ms() }
    fn launch_config(&self) -> Result<LaunchConfig, String> { self.0.launch_config() }
    fn launch_config_here(&self) -> Result<LaunchConfig, String> { self.0.launch_config_here() }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> { self.0.tell(to, text) }
    fn progress(&self, id: &str, detail: &str) -> Result<(), String> { self.0.progress(id, detail) }
    fn handoff_wait_ms(&self) -> u64 { self.0.handoff_wait_ms() }
    fn handoff_poll_ms(&self) -> u64 { self.0.handoff_poll_ms() }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool { self.0.claim_opening(session, who) }
    fn release_opening(&self, session: &str, who: &PartnerId) { self.0.release_opening(session, who) }
}

fn run_leaving(c: &Case, mode: &str) -> Value {
    let file = c.r.projects.join(project_dir_name(&c.r.work.to_string_lossy())).join("sid-220.jsonl");
    let words = format!("{{\"type\":\"permission-mode\",\"permissionMode\":\"{mode}\",\"sessionId\":\"sid-220\"}}\n");
    ops_over(c, Arc::new(SaysLast(c.r.env.clone(), file, words))).takeover_at(&c.req, &site(&c.r, "linux"))
}

#[test]
fn _9114_換過模式還沒講話就接手_claude_關掉時才寫下的模式也算() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["auto"]);
    let v = run_leaving(&c, "plan");
    let argv = launched(&c, &v);
    assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", "plan"], "{argv:?}");
    assert_eq!(v["note"], "", "{v}");
    assert!(v["manual"].as_str().unwrap().contains("plan"), "{v}");
}

#[test]
fn _9114_關掉時換成手動_不再帶原本讀到的自動() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["auto"]);
    let v = run_leaving(&c, "default");
    assert!(perm_args_from_argv(&launched(&c, &v)).is_empty(), "{v}");
    assert_eq!(v["note"], "", "{v}");
}

#[test]
fn _9114_新的沒開起來_給的指令也帶關掉時才寫下的模式() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["auto"]);
    *c.r.env.launch_err.lock().unwrap() = Some(("終端服務沒回應".into(), false));
    let v = run_leaving(&c, "plan");
    assert_eq!((v["ok"].as_bool(), v["stage"].as_str(), v["closed"].as_bool()), (Some(false), Some("launch"), Some(true)), "{v}");
    let manual = v["manual"].as_str().unwrap();
    assert!(manual.contains("plan") && !manual.contains("auto"), "{v}");
}

#[test]
fn _9114_命令列指定過模式_照命令列開_跟對話紀錄不一樣就說明() {
    let (kept, bypass) = ("和這個視窗開啟時指定的不一樣", "做事之前不會先問你");
    for (flags, last, told) in [
        (vec!["--permission-mode", "acceptEdits"], "plan", kept),
        (vec!["--permission-mode=acceptEdits"], "acceptEdits", ""),
        (vec!["--permission-mode", "manual"], "default", ""),
        (vec!["--dangerously-skip-permissions"], "plan", bypass),
        (vec!["--dangerously-skip-permissions"], "bypassPermissions", ""),
    ] {
        let c = case();
        let mut args = args_of(&c);
        args.retain(|a| a != "--dangerously-skip-permissions");
        args.splice(1..1, flags.iter().map(|f| f.to_string()));
        set_cmd(&c.r, &args);
        let v = run_leaving(&c, last);
        let argv = launched(&c, &v);
        assert_eq!(perm_args_from_argv(&argv), perm_args_from_argv(&args), "{argv:?}");
        let note = v["note"].as_str().unwrap();
        assert!(note.contains(told), "{flags:?} {last}：{v}");
        assert_eq!(note.is_empty(), told.is_empty(), "{flags:?} {last}：{v}");
    }
}

#[test]
fn _9114_強制結束來不及寫_紀錄是上一次留下的_不說成後來換過() {
    let c = case();
    let mut args = args_of(&c);
    args.retain(|a| a != "--dangerously-skip-permissions");
    args.splice(1..1, ["--permission-mode".to_string(), "acceptEdits".to_string()]);
    set_cmd(&c.r, &args);
    modes(&c, &["plan"]);
    let v = run(&c);
    assert_eq!(perm_args_from_argv(&launched(&c, &v)), ["--permission-mode", "acceptEdits"]);
    let note = v["note"].as_str().unwrap();
    assert!(note.contains("對話紀錄裡最後的權限模式") && !note.contains("換過"), "{v}");
}
