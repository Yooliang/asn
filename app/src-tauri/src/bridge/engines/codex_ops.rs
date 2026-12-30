use super::codex_state::TurnSettings;
use crate::launch::switch::{asn_host_of, close_session, in_windows_terminal, is_idle, kill_set_with, manual_command_here, opened_by_asn, parse_cmdline, wait_until, Os, Plan, Proc, Timing};
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};
use std::path::PathBuf;

/// Codex 模型名稱：英數與 . _ : - /（例如 gpt-5.5、gpt-5.6-sol），不能以 - 開頭（免得被當成旗標），最長 64
pub fn valid_codex_model(m: &str) -> bool {
    !m.is_empty() && m.chars().count() <= 64 && !m.starts_with('-') && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-' | '/'))
}

/// 找到的 Codex 程序（已確認是目標視窗）
#[derive(Clone, Debug)]
pub struct CodexTarget {
    pub pid: u32,
    /// 完整命令列（含程式本身）
    pub args: Vec<String>,
    /// 接續目標（`resume` 後面那個：名字或 thread 編號）
    pub resume_target: String,
}

fn exe_stem(token: &str) -> String {
    let base = token.rsplit(['/', '\\']).next().unwrap_or(token).to_ascii_lowercase();
    base.strip_suffix(".exe").or_else(|| base.strip_suffix(".cmd")).or_else(|| base.strip_suffix(".js")).unwrap_or(&base).to_string()
}

/// 這個命令列是不是 codex：第一個字或第二個字（node／bun 包著跑 codex.js）的檔名主體是 codex
fn is_codex_cmd(args: &[String]) -> bool {
    args.first().map(|a| exe_stem(a) == "codex").unwrap_or(false) || (args.len() >= 2 && matches!(exe_stem(&args[0]).as_str(), "node" | "bun") && exe_stem(&args[1]) == "codex")
}

/// `resume` 後面第一個不是旗標的字（接續目標）。沒有 resume、或 resume 後面沒給目標＝None
pub fn resume_target(args: &[String]) -> Option<String> {
    let i = args.iter().position(|a| a == "resume")?;
    args[i + 1..].iter().find(|a| !a.starts_with('-')).cloned()
}

/// 目前的模型：最後一個 `-m <值>`／`--model <值>`／`--model=<值>`；沒有＝None
pub fn current_model(args: &[String]) -> Option<String> {
    crate::launch::switch::last_flag_value(args, &["-m", "--model"], "--model=")
}

const EFFORT_KEY: &str = "model_reasoning_effort";

pub fn valid_codex_effort(e: &str) -> bool {
    (1..=16).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_lowercase())
}

fn effort_override(kv: &str) -> Option<&str> {
    kv.split_once('=').filter(|(k, _)| k.trim() == EFFORT_KEY).map(|(_, v)| v.trim().trim_matches(['"', '\'']))
}

fn effort_at(args: &[String], i: usize) -> Option<(&str, usize)> {
    let a = args[i].as_str();
    if a == "-c" || a == "--config" {
        return effort_override(args.get(i + 1)?).map(|e| (e, 2));
    }
    a.strip_prefix("--config=").or_else(|| a.strip_prefix("-c")).and_then(effort_override).map(|e| (e, 1))
}

pub fn current_effort(args: &[String]) -> Option<String> {
    (1..args.len()).filter_map(|i| effort_at(args, i)).last().map(|(e, _)| e.to_string())
}

pub fn rewrite_args(args: &[String], resume_to: &str, model: &str, effort: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(args.len() + 5);
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if i > 0 && (a == "-m" || a == "--model") {
            i += 2;
            continue;
        }
        if i > 0 && a.starts_with("--model=") {
            i += 1;
            continue;
        }
        if let Some((_, taken)) = effort_at(args, i).filter(|_| i > 0) {
            i += taken;
            continue;
        }
        out.push(a.clone());
        i += 1;
    }
    let mut add = vec!["-m".to_string(), model.to_string()];
    if let Some(e) = effort {
        add.extend(["-c".to_string(), format!("{EFFORT_KEY}={e}")]);
    }
    let at = out.iter().position(|a| a == "resume");
    if at.is_none() {
        add.extend(["resume".to_string(), resume_to.to_string()]);
    }
    let at = at.unwrap_or(out.len());
    out.splice(at..at, add);
    out
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Pick<'a> {
    pub model: &'a str,
    pub effort: &'a str,
}

fn both(args: &[String], want: Pick, now: Option<&TurnSettings>) -> Result<(String, Option<String>), String> {
    let model = if want.model.is_empty() { now.map(|n| n.model.clone()).or_else(|| current_model(args)).ok_or_else(|| crate::i18n::text("zh-Hant", "partner.codex_model_unread", &[]))? } else { want.model.to_string() };
    let effort = if want.effort.is_empty() { now.and_then(|n| n.effort.clone()).or_else(|| current_effort(args)) } else { Some(want.effort.to_string()) };
    Ok((model, effort.filter(|e| valid_codex_effort(e))))
}

fn wire_text(directory: &PartnerDirectory, id: &PartnerId) -> String {
    directory.wire_name(id).map(|n| n.to_string()).unwrap_or_default()
}

/// 在正在跑的程序裡找出夥伴 `id` 的 Codex：命令列的 resume 目標先照這一位的對話編號找（獨一無二），
/// 沒有程序對得上才用這一位的視窗現名找（`codex resume <名字>` 開的視窗命令列上只有名字）。
/// 同名的另一位只有名字對得上，所以有對話編號可認時不會被誤認。每一輪都是剛好一個才算；
/// 包裝程序與它的子程序同時符合時取最上層（沒有符合的祖先）那個。目錄不認得這位＝找不到，不退回用名字猜。
pub(crate) fn resolve(os: &dyn Os, table: &[Proc], directory: &PartnerDirectory, id: &PartnerId) -> Result<CodexTarget, String> {
    let session = directory.session_of(id).map(|s| s.to_string());
    let wire = wire_text(directory, id);
    if wire.is_empty() && session.is_none() {
        return Err("找不到這位夥伴（目錄裡沒有，可能已經關了很久）".into());
    }
    let words: Vec<&str> = session.iter().map(String::as_str).chain(Some(wire.as_str()).filter(|w| !w.is_empty())).collect();
    let mut last = Err("找不到這個 Codex 視窗的程序（可能已經關了，或不是用 codex resume 開的）".to_string());
    for word in words {
        match find_resuming(os, table, word) {
            Err(e) if e.contains("找不到") => last = Err(e),
            found => return found,
        }
    }
    last
}

/// 命令列的 resume 目標等於 `word` 的 Codex 程序：剛好一個才算，多個或沒有都回錯
fn find_resuming(os: &dyn Os, table: &[Proc], word: &str) -> Result<CodexTarget, String> {
    let mut hits: Vec<CodexTarget> = vec![];
    for p in table {
        if p.pid == 0 || !os.alive(p.pid) {
            continue;
        }
        let Some(line) = os.cmdline(p.pid) else { continue };
        let args = parse_cmdline(&line);
        if !is_codex_cmd(&args) {
            continue;
        }
        let Some(t) = resume_target(&args) else { continue };
        if t == word && crate::bridge::own_windows::is_own(p.pid, Some(word)) {
            hits.push(CodexTarget { pid: p.pid, args, resume_target: t });
        }
    }
    let pids: Vec<u32> = hits.iter().map(|h| h.pid).collect();
    let tops: Vec<CodexTarget> = hits.into_iter().filter(|h| !crate::launch::switch::ancestors(table, h.pid).iter().any(|a| *a != h.pid && pids.contains(a))).collect();
    match tops.len() {
        0 => Err("找不到這個 Codex 視窗的程序（可能已經關了，或不是用 codex resume 開的）".into()),
        1 => Ok(tops.into_iter().next().unwrap()),
        _ => Err("有不只一個符合的 Codex 視窗，無法確定是哪一個，請先在電腦上處理".into()),
    }
}

/// 守門：算出這次允許結束的 pid（含它的後代與直接父殼）。目標不在允許清單裡（例如是 ASN 自己或它的祖先）就拒絕
fn guard(os: &dyn Os, table: &[Proc], t: &CodexTarget) -> Result<(Option<u32>, Vec<u32>, bool), String> {
    let host = asn_host_of(os, table, t.pid);
    let allowed = kill_set_with(table, t.pid, host, os.own_pid(), &|p| os.started_ms(p));
    if !allowed.contains(&t.pid) {
        return Err("守門：這個程序不允許結束".into());
    }
    Ok((host, allowed, in_windows_terminal(table, t.pid)))
}

/// 關閉 Codex 視窗。使用者自己開的視窗（沒有 ASN 承載殼）不送關閉訊息，只結束 codex 與子孫，留下終端機
pub(crate) fn close(os: &dyn Os, timing: &Timing, directory: &PartnerDirectory, id: &PartnerId, status: Option<&str>) -> Result<Value, String> {
    if !is_idle(status) {
        return Err("對話進行中，等它閒置再關閉".into());
    }
    let table = os.processes();
    let t = resolve(os, &table, directory, id)?;
    let (host, allowed, _) = guard(os, &table, &t)?;
    // 使用者自己開的才會留下終端機分頁；ASN 開的（自帶終端或舊式主控台）整扇收掉
    let kept = !opened_by_asn(os, &table, t.pid);
    close_session(os, timing, t.pid, &allowed, host, host.is_some())?;
    Ok(json!({ "pid": t.pid, "kept_terminal": kept, "detail": if kept { "已結束 Codex；原本的終端機分頁會留下" } else { "已關閉視窗" } }))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn switch_model(os: &dyn Os, timing: &Timing, directory: &PartnerDirectory, id: &PartnerId, status: Option<&str>, cwd: &str, want: Pick, now: Option<&TurnSettings>, launch: &dyn Fn(&Plan) -> Result<(), String>) -> Result<Value, String> {
    if want.model.is_empty() && want.effort.is_empty() {
        return Err(crate::i18n::text("zh-Hant", "partner.codex_nothing_picked", &[]));
    }
    if !want.model.is_empty() && !valid_codex_model(want.model) {
        return Err("模型名稱不合法".into());
    }
    if !want.effort.is_empty() && !valid_codex_effort(want.effort) {
        return Err(crate::i18n::text("zh-Hant", "partner.codex_effort_invalid", &[]));
    }
    if !is_idle(status) {
        return Err("對話進行中，等它閒置再切換".into());
    }
    let dir = PathBuf::from(crate::launch::local::strip_verbatim_prefix(cwd));
    if cwd.is_empty() || !dir.is_dir() {
        return Err(format!("工作資料夾不存在：{cwd}"));
    }
    let table = os.processes();
    let t = resolve(os, &table, directory, id)?;
    let (host, allowed, in_wt) = guard(os, &table, &t)?;
    let (model, effort) = both(&t.args, want, now)?;
    let argv = rewrite_args(&t.args, &t.resume_target, &model, effort.as_deref());
    let manual = manual_command_here(&dir.to_string_lossy(), &argv, None);
    let old: Vec<u32> = table.iter().map(|p| p.pid).collect();
    close_session(os, timing, t.pid, &allowed, host, host.is_some()).map_err(|e| format!("{e}（手動：{manual}）"))?;
    let plan = Plan { name: wire_text(directory, id), cwd: dir, argv, in_wt };
    launch(&plan).map_err(|e| format!("原視窗已關閉，但重開失敗：{e}（手動：{manual}）"))?;
    let mut found: Option<u32> = None;
    let appeared = wait_until(os, timing.appear_wait_ms, timing.poll_ms, || {
        for p in os.processes() {
            if old.contains(&p.pid) || !os.alive(p.pid) {
                continue;
            }
            let Some(line) = os.cmdline(p.pid) else { continue };
            let args = parse_cmdline(&line);
            if is_codex_cmd(&args) && resume_target(&args).as_deref() == Some(t.resume_target.as_str()) && current_model(&args).as_deref() == Some(model.as_str()) && current_effort(&args) == effort {
                found = Some(p.pid);
                return true;
            }
        }
        false
    });
    match (appeared, found) {
        (true, Some(pid)) => Ok(json!({ "pid": pid, "old_pid": t.pid, "model": model, "effort": effort, "manual": manual })),
        _ => Err(format!("原視窗已關閉、新視窗已送出，但一直沒看到帶著新模型的 Codex 出現（手動：{manual}）")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    mod effort_6996;
    mod manual_5013;

    struct FakeOs {
        procs: RefCell<Vec<Proc>>,
        cmd: RefCell<HashMap<u32, String>>,
        dead: RefCell<Vec<u32>>,
        terminated: RefCell<Vec<u32>>,
        closed_msgs: RefCell<Vec<u32>>,
        own: u32,
        refuse_terminate: bool,
    }
    impl FakeOs {
        fn new(own: u32) -> Self {
            FakeOs { procs: RefCell::new(vec![]), cmd: RefCell::new(HashMap::new()), dead: RefCell::new(vec![]), terminated: RefCell::new(vec![]), closed_msgs: RefCell::new(vec![]), own, refuse_terminate: false }
        }
        fn add(&self, pid: u32, ppid: u32, exe: &str, line: &str) {
            self.procs.borrow_mut().push(Proc { pid, ppid, name: exe.to_string() });
            self.cmd.borrow_mut().insert(pid, line.to_string());
        }
    }
    impl Os for FakeOs {
        fn cmdline(&self, pid: u32) -> Option<String> {
            self.cmd.borrow().get(&pid).cloned()
        }
        fn processes(&self) -> Vec<Proc> {
            self.procs.borrow().iter().filter(|p| !self.dead.borrow().contains(&p.pid)).cloned().collect()
        }
        fn alive(&self, pid: u32) -> bool {
            self.procs.borrow().iter().any(|p| p.pid == pid) && !self.dead.borrow().contains(&pid)
        }
        fn close_window(&self, pid: u32) -> bool {
            self.closed_msgs.borrow_mut().push(pid);
            false // 假的主控台視窗：關閉訊息沒用，逼它走強制結束
        }
        fn terminate(&self, pid: u32) -> Result<(), String> {
            if self.refuse_terminate {
                return Err("拒絕存取".into());
            }
            self.terminated.borrow_mut().push(pid);
            self.dead.borrow_mut().push(pid);
            Ok(())
        }
        fn own_pid(&self) -> u32 {
            self.own
        }
        fn sleep(&self, _ms: u64) {}
    }
    fn only(model: &str) -> Pick<'_> {
        Pick { model, effort: "" }
    }
    fn fast() -> Timing {
        Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 }
    }
    const LINE: &str = r#""C:\Users\u\codex.exe" -c check_for_update_on_startup=false -s workspace-write -a on-request resume 小乙"#;
    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    /// 夥伴目錄與裡面的幾位：每一列是（視窗現名, 對話編號），回各自的代號。各列給不同的程序編號，目錄才認得出是不同的人
    struct Book {
        dir: PartnerDirectory,
        ids: Vec<PartnerId>,
        _work: tempfile::TempDir,
    }
    impl Book {
        fn new(rows: &[(&str, Option<&str>)]) -> Book {
            use crate::bridge::core::DirectoryToken;
            use crate::partner::id::SourceName;
            use crate::partner::record::{Engine, Observation, Presence, ProcRef};
            let token = DirectoryToken::for_test();
            let dir = PartnerDirectory::new(&token);
            let gen = dir.claim_generation(&token);
            let work = tempfile::tempdir().unwrap();
            dir.load(&token, gen, work.path(), 1);
            let seen = |i: usize, (shown, session): &(&str, Option<&str>)| Observation {
                name: SourceName::from(shown.to_string()),
                engine: Engine("codex".into()),
                presence: Presence::Online,
                session: session.and_then(|s| s.parse().ok()),
                process: Some(ProcRef(1000 + i as u32, 1_000)),
                terminal: None,
                worker_id: None,
            };
            let ids = dir.ingest(&token, gen, rows.iter().enumerate().map(|(i, r)| seen(i, r)).collect(), 10).unwrap();
            Book { dir, ids, _work: work }
        }
        fn one(shown: &str) -> Book {
            Book::new(&[(shown, None)])
        }
        fn first(&self) -> &PartnerId {
            &self.ids[0]
        }
    }

    #[test]
    fn 命令列_辨認_codex_接續目標_目前模型() {
        let a = parse_cmdline(LINE);
        assert!(is_codex_cmd(&a));
        assert_eq!(resume_target(&a).as_deref(), Some("小乙"));
        assert_eq!(current_model(&a), None);
        assert!(is_codex_cmd(&v(&["node", "C:/x/bin/codex.js", "resume", "a"])), "node 包著跑");
        assert!(!is_codex_cmd(&v(&["claude", "--resume", "a"])));
        assert!(!is_codex_cmd(&v(&["node", "server.js"])));
        assert_eq!(resume_target(&v(&["codex", "resume"])), None, "resume 後面沒給目標");
        assert_eq!(resume_target(&v(&["codex", "resume", "--last"])), None);
        assert_eq!(resume_target(&v(&["codex", "chat"])), None);
        assert_eq!(current_model(&v(&["codex", "-m", "a", "--model", "b", "resume", "x"])).as_deref(), Some("b"));
        assert_eq!(current_model(&v(&["codex", "--model=c", "resume", "x"])).as_deref(), Some("c"));
    }

    #[test]
    fn 重開參數_去舊模型_resume_前插入新模型_其餘原樣() {
        let a = v(&["codex", "-m", "old", "-s", "workspace-write", "--model=older", "resume", "小乙"]);
        assert_eq!(rewrite_args(&a, "小乙", "gpt-5.5", None), v(&["codex", "-s", "workspace-write", "-m", "gpt-5.5", "resume", "小乙"]));
        let b = v(&["codex", "-s", "x", "resume", "t-1"]);
        assert_eq!(rewrite_args(&b, "t-1", "m", None), v(&["codex", "-s", "x", "-m", "m", "resume", "t-1"]));
        let c = v(&["codex", "chat"]);
        assert_eq!(rewrite_args(&c, "t-9", "m", None), v(&["codex", "chat", "-m", "m", "resume", "t-9"]), "沒有 resume 就補上，保證接續同一段對話");
        assert_eq!(rewrite_args(&v(&["-m"]), "t", "m", None)[0], "-m", "第一個字（程式本身）不當旗標");
    }

    #[test]
    fn 模型名稱() {
        for ok in ["gpt-5.5", "gpt-5.6-sol", "o3", "openai/gpt-5"] {
            assert!(valid_codex_model(ok), "{ok}");
        }
        for bad in ["", "-m", "a b", "x;y", "a\"b", &"x".repeat(65)] {
            assert!(!valid_codex_model(bad), "{bad}");
        }
    }

    #[test]
    fn 找程序_剛好一個才算_包裝程序與子程序取最上層_多個或沒有都回錯() {
        let os = FakeOs::new(1);
        os.add(10, 5, "node.exe", r#"node "C:\x\codex.js" resume 小乙"#);
        os.add(11, 10, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        os.add(20, 5, "codex.exe", r#"C:\x\codex.exe resume thread-bing1"#);
        os.add(30, 5, "claude.exe", "claude --resume 小乙");
        let b = Book::new(&[("小乙", None), ("別名", Some("thread-bing1")), ("沒這個", None), ("小丙", None)]);
        let t = resolve(&os, &os.processes(), &b.dir, &b.ids[0]).unwrap();
        assert_eq!(t.pid, 10, "包裝程序與子程序同時符合，取最上層");
        assert_eq!(resolve(&os, &os.processes(), &b.dir, &b.ids[1]).unwrap().pid, 20, "thread 編號也行");
        assert!(resolve(&os, &os.processes(), &b.dir, &b.ids[2]).unwrap_err().contains("找不到"));
        os.add(40, 6, "codex.exe", r#"C:\x\codex.exe resume 小丙"#);
        os.add(41, 6, "codex.exe", r#"C:\x\codex.exe resume 小丙"#);
        assert!(resolve(&os, &os.processes(), &b.dir, &b.ids[3]).unwrap_err().contains("不只一個"));
        let stranger: PartnerId = "p_00000000000000000000".parse().unwrap();
        assert!(resolve(&os, &os.processes(), &b.dir, &stranger).unwrap_err().contains("找不到這位夥伴"), "目錄不認得的代號：找不到，不退回用名字猜");
    }

    #[test]
    fn _9043_同名的別人那一扇不會被照名字認到() {
        let os = FakeOs::new(1);
        os.add(10, 5, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        let b = Book::new(&[("小乙", None)]);
        assert_eq!(resolve(&os, &os.processes(), &b.dir, &b.ids[0]).unwrap().pid, 10);
        crate::bridge::own_windows::set_for_test(Some(Box::new(|pid, _| pid != 10)));
        let theirs = resolve(&os, &os.processes(), &b.dir, &b.ids[0]);
        crate::bridge::own_windows::set_for_test(None);
        assert!(theirs.unwrap_err().contains("找不到"));
    }

    #[test]
    fn 同名的兩位_有對話編號的照編號認_只動被指定的那一位() {
        let os = FakeOs::new(1);
        os.add(5, 4, "powershell.exe", "powershell");
        os.add(10, 5, "codex.exe", r#"C:\x\codex.exe resume thread-AAAA"#);
        os.add(20, 5, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        let b = Book::new(&[("小乙", Some("thread-AAAA")), ("小乙", Some("thread-BBBB"))]);
        assert_eq!(resolve(&os, &os.processes(), &b.dir, &b.ids[0]).unwrap().pid, 10, "A 照對話編號找到自己的程序，不會因為同名而不確定");
        assert_eq!(resolve(&os, &os.processes(), &b.dir, &b.ids[1]).unwrap().pid, 20, "B 沒有程序用它的對話編號，退回現名，剛好一個");
        let r = close(&os, &fast(), &b.dir, &b.ids[0], Some("idle")).unwrap();
        assert_eq!(r["pid"], 10);
        assert_eq!(*os.terminated.borrow(), vec![10], "同名的另一位（pid 20）沒被動到");
        // 兩個視窗命令列上都只有名字：分不出來就拒絕，不猜
        let os2 = FakeOs::new(1);
        os2.add(10, 5, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        os2.add(20, 5, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        assert!(resolve(&os2, &os2.processes(), &b.dir, &b.ids[0]).unwrap_err().contains("不只一個"));
    }

    #[test]
    fn 關閉_只結束目標與後代_留下終端機_忙碌不動_守門擋自己() {
        let os = FakeOs::new(1);
        os.add(5, 4, "powershell.exe", "powershell");
        os.add(10, 5, "node.exe", r#"node "C:\x\codex.js" resume 小乙"#);
        os.add(11, 10, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        os.add(50, 5, "codex.exe", r#"C:\x\codex.exe resume 別人"#);
        let b = Book::one("小乙");
        assert!(close(&os, &fast(), &b.dir, b.first(), Some("busy")).unwrap_err().contains("閒置"));
        assert!(os.terminated.borrow().is_empty(), "忙碌時一個都沒動");
        let r = close(&os, &fast(), &b.dir, b.first(), Some("idle")).unwrap();
        assert_eq!(r["pid"], 10);
        assert_eq!(r["kept_terminal"], true, "沒有 ASN 承載殼＝使用者自己開的，終端機留下");
        assert_eq!(*os.terminated.borrow(), vec![11, 10], "子先孫後，只動目標與它的後代");
        assert!(os.alive(5) && os.alive(50), "終端機殼與別人的 codex 都還在");
        assert!(os.closed_msgs.borrow().is_empty(), "使用者自己開的視窗不送關閉訊息");

        // 目標是 ASN 自己的祖先 → 守門拒絕
        let me = FakeOs::new(11);
        me.add(10, 4, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        me.add(11, 10, "asn.exe", "asn");
        assert!(close(&me, &fast(), &b.dir, b.first(), Some("idle")).unwrap_err().contains("守門"));
        assert!(me.terminated.borrow().is_empty());
    }

    #[test]
    fn 關閉_結束失敗回原因() {
        let mut os = FakeOs::new(1);
        os.refuse_terminate = true;
        os.add(10, 4, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        let b = Book::one("小乙");
        assert!(close(&os, &fast(), &b.dir, b.first(), Some("idle")).unwrap_err().contains("結束程序失敗"));
    }

    #[test]
    fn 切換模型_關舊的_照原命令列加新模型重開_確認新程序出現() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_string_lossy().to_string();
        let os = FakeOs::new(1);
        os.add(5, 4, "powershell.exe", "powershell");
        os.add(10, 5, "codex.exe", r#"C:\x\codex.exe -m old -s workspace-write resume 小乙"#);
        let launched: RefCell<Vec<Vec<String>>> = RefCell::new(vec![]);
        let launch = |plan: &Plan| -> Result<(), String> {
            launched.borrow_mut().push(plan.argv.clone());
            assert_eq!(plan.name, "小乙");
            assert!(plan.cwd.is_dir());
            // 假的 Codex：照 argv 開出新程序
            os.add(99, 5, "codex.exe", &plan.argv.join(" "));
            Ok(())
        };
        let b = Book::one("小乙");
        let r = switch_model(&os, &fast(), &b.dir, b.first(), Some("idle"), &cwd, only("gpt-5.5"), None, &launch).unwrap();
        assert_eq!(r["pid"], 99);
        assert_eq!(r["old_pid"], 10);
        assert_eq!(r["model"], "gpt-5.5");
        assert_eq!(launched.borrow().len(), 1);
        assert_eq!(launched.borrow()[0][1..], v(&["-s", "workspace-write", "-m", "gpt-5.5", "resume", "小乙"])[..], "舊模型被換掉，其餘參數照舊");
        assert_eq!(*os.terminated.borrow(), vec![10]);
        assert!(r["manual"].as_str().unwrap().contains("gpt-5.5"), "附手動指令，失敗時使用者自己能開");
    }

    #[test]
    fn 切換模型_各種拒絕與失敗() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_string_lossy().to_string();
        let os = FakeOs::new(1);
        os.add(10, 4, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        let never = |_: &Plan| -> Result<(), String> { panic!("不該重開") };
        let b = Book::new(&[("小乙", None), ("沒這個", None)]);
        let me = b.first();
        assert!(switch_model(&os, &fast(), &b.dir, me, Some("idle"), &cwd, only("bad model"), None, &never).unwrap_err().contains("不合法"));
        assert!(switch_model(&os, &fast(), &b.dir, me, Some("busy"), &cwd, only("m"), None, &never).unwrap_err().contains("閒置"));
        assert!(switch_model(&os, &fast(), &b.dir, me, Some("idle"), "", only("m"), None, &never).unwrap_err().contains("工作資料夾不存在"));
        assert!(switch_model(&os, &fast(), &b.dir, me, Some("idle"), "Z:/nope/nope", only("m"), None, &never).unwrap_err().contains("工作資料夾不存在"));
        assert!(switch_model(&os, &fast(), &b.dir, &b.ids[1], Some("idle"), &cwd, only("m"), None, &never).unwrap_err().contains("找不到"));
        assert!(os.terminated.borrow().is_empty(), "前面的拒絕都沒動到任何程序");
        let fail = |_: &Plan| -> Result<(), String> { Err("沒有 wt".into()) };
        let e = switch_model(&os, &fast(), &b.dir, me, Some("idle"), &cwd, only("m"), None, &fail).unwrap_err();
        assert!(e.contains("原視窗已關閉，但重開失敗") && e.contains("手動："), "{e}");
        let os2 = FakeOs::new(1);
        os2.add(10, 4, "codex.exe", r#"C:\x\codex.exe resume 小乙"#);
        let wrong = |plan: &Plan| -> Result<(), String> {
            os2.add(77, 4, "codex.exe", &format!("{} resume 小乙", plan.argv[0]));
            Ok(())
        };
        assert!(switch_model(&os2, &fast(), &b.dir, me, Some("idle"), &cwd, only("m"), None, &wrong).unwrap_err().contains("一直沒看到帶著新模型的 Codex"));
    }
}
