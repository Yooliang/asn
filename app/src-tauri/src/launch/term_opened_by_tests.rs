use super::*;
use crate::launch::config::OPENED_BY_ENV;
use crate::launch::term::term_ident::TermSeen;

struct Procs(Vec<(u32, Option<u64>)>);

impl crate::launch::switch::Os for Procs {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<crate::launch::switch::Proc> {
        self.0.iter().map(|(pid, _)| crate::launch::switch::Proc { pid: *pid, ppid: 1, name: "claude".into() }).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.0.iter().any(|p| p.0 == pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.0.iter().find(|p| p.0 == pid)?.1
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("唯讀".into())
    }
}

type FakeSvc = TermService<FakeRunner, FakeFs>;

fn seen(pid: u32, session: Option<&str>) -> TermSeen {
    TermSeen { pid, session: session.map(String::from), partner: code_of("小乙"), waiting: false, before: vec![] }
}

fn signed_in(rig: &Rig, node: Option<&str>) -> FakeSvc {
    let mut svc = restarted(rig, true);
    svc.set_partner_shell(PartnerShell::PowerShell);
    svc.set_hold_config(true);
    svc.set_login(node.map(String::from));
    svc.reclaim().unwrap();
    svc
}

fn panes(rig: &Rig, count: u64) {
    let all: Vec<String> = (1..=count).map(|n| one_pane(&format!("asn-{n}"), &format!("ASN:{n}"), 8 + n, 0)).map(|one| one[1..one.len() - 1].to_string()).collect();
    *rig.runner.inner.list_json.borrow_mut() = format!("[{}]", all.join(","));
}

fn open(rig: &Rig, svc: &FakeSvc, n: u64, session: &str) -> String {
    *rig.runner.inner.spawn_out.borrow_mut() = format!("{}\n", 8 + n);
    panes(rig, n);
    svc.start_window(Path::new(&rig.cwd), &claude_spec(Some(session))).unwrap().0
}

fn saved(rig: &Rig) -> Vec<(String, Option<String>)> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let text = |row: &serde_json::Value, key: &str| row[key].as_str().map(String::from);
    v["terms"].as_array().unwrap().iter().map(|row| (text(row, "id").unwrap(), text(row, "opened_by"))).collect()
}

fn rows(svc: &FakeSvc) -> usize {
    svc.inner.lock().unwrap().sessions.len()
}

fn owned_by(rows: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
    rows.iter().map(|(id, node)| (id.to_string(), Some(node.to_string()))).collect()
}

fn last_spawn_env(rig: &Rig) -> Option<String> {
    let calls = rig.runner.inner.clean_calls.borrow();
    calls.iter().rev().find(|(args, _)| args.iter().any(|a| a == "spawn"))?.1.get(OPENED_BY_ENV).cloned()
}

const BOOK: &str = "wezterm-owners.json";

fn book(rig: &Rig) -> serde_json::Value {
    std::fs::read_to_string(rig.store.with_file_name(BOOK)).map_or(serde_json::Value::Null, |text| serde_json::from_str(&text).unwrap())
}

fn outside(rig: &Rig) -> serde_json::Value {
    book(rig)["outside"].clone()
}

fn talk_owner(rig: &Rig, talk: &str) -> Option<String> {
    book(rig)["talks"].as_array()?.iter().find(|t| t["talk"] == talk)?["opened_by"].as_str().map(String::from)
}

fn closed(rig: &Rig) {
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    *rig.runner.inner.pid_started.borrow_mut() = [(MUX_PID, vec![Some(1)])].into();
}

struct InPane {
    line: String,
    outsiders: Vec<u32>,
}

impl crate::launch::switch::Os for InPane {
    fn cmdline(&self, pid: u32) -> Option<String> {
        (pid == 200).then(|| self.line.clone())
    }
    fn processes(&self) -> Vec<crate::launch::switch::Proc> {
        let inside = [(MUX_PID, 1), (200, MUX_PID), (201, 200)].into_iter();
        inside.chain(self.outsiders.iter().map(|pid| (*pid, 1))).map(|(pid, ppid)| crate::launch::switch::Proc { pid, ppid, name: "claude".into() }).collect()
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        Some(if pid == MUX_PID { 1000 } else { 500_000 })
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("唯讀".into())
    }
}

fn in_pane(svc: &FakeSvc, outsiders: &[u32]) -> InPane {
    let nonce = svc.inner.lock().unwrap().sessions[0].exit_nonce.clone().unwrap();
    let argv: Vec<String> = vec!["claude".into()];
    InPane { line: crate::launch::local::win_cmdline(&crate::launch::local::mux_wrapped_argv_env(&argv, &nonce, None, &[])), outsiders: outsiders.to_vec() }
}

#[test]
fn _9042_甲開三個_換乙登入後開一個_重開後歸屬都沒變() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    for n in 1..=3 {
        open(&rig, &first, n, &format!("sid-{n}"));
        assert_eq!(last_spawn_env(&rig).as_deref(), Some("jia"));
    }
    let second = signed_in(&rig, Some("yi"));
    open(&rig, &second, 4, "sid-4");
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("yi"));
    assert_eq!((talk_owner(&rig, "sid-1").as_deref(), talk_owner(&rig, "sid-4").as_deref()), (Some("jia"), Some("yi")), "開好就記，不等重開");
    let want = owned_by(&[("1", "jia"), ("2", "jia"), ("3", "jia"), ("4", "yi")]);
    assert_eq!(saved(&rig), want);
    let again = signed_in(&rig, Some("yi"));
    assert_eq!(rows(&again), 4);
    assert_eq!(saved(&rig), want);
}

#[test]
fn _9042_改名與換對話之後歸屬不變_換過的對話接回也是原主人() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = signed_in(&rig, Some("yi"));
    assert_eq!(second.relabel_partner("小乙", "小甲"), Relabel::Done { rows: 1 });
    second.note_partners(&in_pane(&second, &[]), &[seen(201, Some("sid-new"))]).unwrap();
    assert_eq!(saved(&rig), owned_by(&[("1", "jia")]));
    assert_eq!(outside(&rig), serde_json::json!([]));
    closed(&rig);
    let again = signed_in(&rig, Some("yi"));
    open(&rig, &again, 2, "sid-new");
    assert_eq!(saved(&rig), owned_by(&[("2", "jia")]));
}

#[test]
fn _9042_乙登入時接回甲的對話_還是甲的_中間又重開過也一樣() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    closed(&rig);
    assert_eq!(rows(&signed_in(&rig, Some("yi"))), 0, "原本的窗格已經不在");
    let second = signed_in(&rig, Some("yi"));
    open(&rig, &second, 2, "sid-1");
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("jia"));
    open(&rig, &second, 3, "sid-9");
    assert_eq!(saved(&rig), owned_by(&[("2", "jia"), ("3", "yi")]));
}

#[test]
fn _9042_換班開的新對話沿用舊對話的主人() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = signed_in(&rig, Some("yi"));
    second.inherit_talk("sid-1", "sid-next").unwrap();
    second.inherit_talk("沒看過的", "sid-else").unwrap();
    open(&rig, &second, 2, "sid-next");
    assert_eq!(saved(&rig), owned_by(&[("1", "jia"), ("2", "jia")]));
    assert_eq!(talk_owner(&rig, "sid-else"), None);
    let src = crate::settings::src_scan::module_source("bridge/partner_ops.rs");
    let body = src.split("fn note_handover_next(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(body.contains("launch::term::inherit_talk(old, &new.to_string())"), "換班開窗前要把主人交給新對話");
}

#[test]
fn _9042_乙喚醒甲的_pi_還是甲的() {
    let (rig, _) = mux_rig();
    let id = "01a171c3-5056-751a-8c6f-1c725d8daadf";
    let first = signed_in(&rig, Some("jia"));
    first.note_partners(&Procs(vec![(71, Some(5))]), &[seen(71, Some(id))]).unwrap();
    let second = signed_in(&rig, Some("yi"));
    let env: EnvVars = [("ASN_PI_NAME".to_string(), "小皮".to_string())].into();
    let argv = |file: &str| ["C:/bin/pi.exe", "--session", file].map(String::from).to_vec();
    second.start_pi(Path::new(&rig.cwd), &argv(&format!(r"C:\pi\2026-10-25T06-33-07-927Z_{id}.jsonl")), &env).unwrap();
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("jia"));
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    panes(&rig, 2);
    second.start_pi(Path::new(&rig.cwd), &argv("C:/pi/2026-10-25T06-33-07-927Z_別段.jsonl"), &env).unwrap();
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("yi"));
}

#[test]
fn _9042_別的終端接著同一段舊對話_不算表上那一列_連交兩次不再寫檔() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = signed_in(&rig, Some("yi"));
    let os = in_pane(&second, &[300]);
    let now = [seen(201, Some("sid-new")), seen(300, Some("sid-1")), seen(301, Some("sid-他開的"))];
    second.note_partners(&os, &now).unwrap();
    assert_eq!(talk_owner(&rig, "sid-new").as_deref(), Some("jia"));
    assert_eq!(talk_owner(&rig, "sid-他開的").as_deref(), Some("yi"));
    let pids: Vec<_> = outside(&rig).as_array().unwrap().iter().map(|o| (o["pid"].as_u64().unwrap(), o["opened_by"].as_str().unwrap().to_string())).collect();
    assert_eq!(pids, [(300, "jia".to_string()), (301, "yi".to_string())]);
    std::fs::remove_file(rig.store.with_file_name(BOOK)).unwrap();
    second.note_partners(&os, &now).unwrap();
    assert_eq!(book(&rig), serde_json::Value::Null, "沒有變就不寫");
}

#[test]
fn _9042_開窗逾時先擱著的列也有主人() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    *rig.runner.inner.clean_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".into());
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    assert!(first.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).is_err());
    assert_eq!(saved(&rig), owned_by(&[("1", "jia")]));
}

#[test]
fn _9042_啟動時先記登入的節點才認回與接終端() {
    let term = crate::settings::src_scan::module_source("launch/term.rs");
    let live = term.split("fn live_with(").nth(1).unwrap();
    let (set, reclaim) = (live.find("svc.set_login_with(owner::login_node());").unwrap(), live.find("svc.reclaim()").unwrap());
    assert!(set < reclaim);
    for (src, set, start) in [
        (include_str!("../lib.rs"), "launch::term::set_login_node(&node, people::same_person(&identity::relay_home(), &node));", "launch::term::live(&term_data_dir)"),
        (include_str!("../headless.rs"), "launch::term::set_login_node(&id.node, crate::people::same_person(&id.relay_home, &id.node));", "connect_terminal(&work_dir);"),
    ] {
        assert!(src.find(set).expect(set) < src.find(start).expect(start), "{set}");
    }
}

#[test]
fn _9042_更新前就開著的視窗_算給更新後第一個登入的人_暫時接不回的也算() {
    let (rig, _) = mux_rig();
    let old = signed_in(&rig, None);
    open(&rig, &old, 1, "sid-1");
    open(&rig, &old, 2, "sid-2");
    assert_eq!(saved(&rig), [("1".to_string(), None), ("2".to_string(), None)]);
    assert_eq!(last_spawn_env(&rig), None);
    panes(&rig, 1);
    let first = signed_in(&rig, Some("jia"));
    assert_eq!((rows(&first), first.waiting_count()), (1, 1));
    assert_eq!((talk_owner(&rig, "sid-1"), talk_owner(&rig, "sid-2")), (Some("jia".into()), Some("jia".into())), "對話的主人也一起補");
    assert_eq!(saved(&rig), owned_by(&[("1", "jia"), ("2", "jia")]));
    signed_in(&rig, Some("yi"));
    assert_eq!(saved(&rig), owned_by(&[("1", "jia"), ("2", "jia")]));
}

#[test]
fn _9042_對照表裡不合格式的歸屬當作沒有() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let text = std::fs::read_to_string(&rig.store).unwrap();
    std::fs::write(&rig.store, text.replace(r#""jia""#, r#""../jia""#)).unwrap();
    signed_in(&rig, Some("yi"));
    assert_eq!(saved(&rig), owned_by(&[("1", "jia")]), "列上的歸屬不見了，照對話的主人補");
    std::fs::write(&rig.store, text.replace(r#""jia""#, r#""../jia""#)).unwrap();
    std::fs::remove_file(rig.store.with_file_name(BOOK)).unwrap();
    signed_in(&rig, Some("yi"));
    assert_eq!(saved(&rig), owned_by(&[("1", "yi")]));
}

#[test]
fn _9042_另外那份寫不進去_先照記憶體的算_下次交名單再補寫() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = signed_in(&rig, Some("yi"));
    let file = rig.store.with_file_name(BOOK);
    second.note_partners(&Procs(vec![]), &[]).unwrap();
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    assert!(second.inherit_talk("sid-1", "sid-next").unwrap_err().contains("not saved"));
    open(&rig, &second, 2, "sid-next");
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("jia"));
    std::fs::remove_dir(&file).unwrap();
    second.note_partners(&Procs(vec![]), &[]).unwrap();
    assert_eq!(talk_owner(&rig, "sid-next").as_deref(), Some("jia"));
}

#[test]
fn _9042_自己開的視窗照程序編號加建立時間記_第一次看到時登入的人才算() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    let row = |pid: u32, at: u64, node: &str| serde_json::json!({ "pid": pid, "started_ms": at, "opened_by": node });
    first.note_partners(&Procs(vec![(71, Some(5)), (72, None)]), &[seen(71, None), seen(72, None), seen(73, None), seen(0, Some("沒有程序"))]).unwrap();
    assert_eq!(outside(&rig), serde_json::json!([row(71, 5, "jia")]));
    let second = signed_in(&rig, Some("yi"));
    second.note_partners(&Procs(vec![(71, Some(5)), (72, Some(6000))]), &[seen(71, None), seen(72, None)]).unwrap();
    assert_eq!(outside(&rig), serde_json::json!([row(71, 5, "jia"), row(72, 6000, "yi")]));
    second.note_partners(&Procs(vec![(71, None), (72, Some(900_000))]), &[seen(72, None)]).unwrap();
    assert_eq!(outside(&rig), serde_json::json!([row(71, 5, "jia"), row(72, 900_000, "yi")]), "查不到建立時間但還活著的留著；編號換人用的重記");
    second.note_partners(&Procs(vec![]), &[seen(0, None)]).unwrap();
    assert_eq!(outside(&rig), serde_json::json!([]));
}

#[test]
fn _9042_對照表認得的視窗不另外記_沒登入過也不記() {
    let (rig, _) = mux_rig();
    let nobody = signed_in(&rig, None);
    nobody.note_partners(&Procs(vec![(71, Some(5))]), &[seen(71, None)]).unwrap();
    assert_eq!(book(&rig), serde_json::Value::Null);
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    first.note_partners(&Procs(vec![(201, Some(500_000))]), &[seen(201, None)]).unwrap();
    assert_eq!(outside(&rig).as_array().unwrap().len(), 1);
    first.note_partners(&in_pane(&first, &[]), &[seen(201, Some("sid-1"))]).unwrap();
    assert_eq!(outside(&rig), serde_json::json!([]), "後來認到列就從另外那份拿掉");
    first.note_partners(&Procs(vec![]), &[seen(0, Some("codex-1"))]).unwrap();
    assert_eq!(talk_owner(&rig, "codex-1").as_deref(), Some("jia"), "沒有程序編號的照對話記");
}

#[test]
fn _9042_另外那份壞掉就重新記_不影響對照表() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    std::fs::write(rig.store.with_file_name(BOOK), "壞掉").unwrap();
    let first = signed_in(&rig, Some("jia"));
    first.note_partners(&Procs(vec![(71, Some(5))]), &[seen(71, None)]).unwrap();
    assert_eq!(outside(&rig)[0]["opened_by"], "jia");
    assert_eq!(saved(&rig), owned_by(&[("1", "jia")]));
    let bad = serde_json::json!({ "outside": [{ "pid": 71, "started_ms": 5, "opened_by": "../jia" }], "talks": [{ "talk": "sid-7", "opened_by": "../jia" }] });
    std::fs::write(rig.store.with_file_name(BOOK), bad.to_string()).unwrap();
    let second = signed_in(&rig, Some("yi"));
    second.note_partners(&Procs(vec![(71, Some(5))]), &[seen(71, Some("sid-7"))]).unwrap();
    assert_eq!((outside(&rig)[0]["opened_by"].as_str(), talk_owner(&rig, "sid-7").as_deref()), (Some("yi"), Some("yi")), "不合格式的當作沒有");
}

#[test]
fn _9042_各自一扇視窗也帶歸屬_不把別的窗格的變數傳下去() {
    let (mut rig, _) = mux_rig();
    rig.svc.set_use_mux(false);
    rig.svc.set_login(Some("jia".into()));
    let mut spec = claude_spec(Some("sid-1"));
    spec.env.insert(OPENED_BY_ENV.into(), "別人".into());
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 0);
    rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
    let calls = rig.runner.inner.calls.borrow();
    let start = calls.iter().find(|(args, _)| args.iter().any(|a| a == "start")).unwrap();
    assert_eq!(start.1.get(OPENED_BY_ENV).map(String::as_str), Some("jia"));
    let inherited = crate::launch::config::child_env_from([(OPENED_BY_ENV, "別人"), ("asn_opened_by", "別人"), ("PATH", "p")].map(|(k, v)| (k.to_string(), v.to_string())).into_iter());
    assert!(!inherited.keys().any(|k| k.eq_ignore_ascii_case(OPENED_BY_ENV)));
}

#[path = "term_own_windows_tests.rs"]
mod own_windows;
