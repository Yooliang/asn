use super::*;
use crate::bridge::engines::{pi, pi_hold, pi_session};
use crate::bridge::handover_next;
use crate::partner::id::SessionId;
use std::cell::{Cell, RefCell};

pub(super) const OLD: &str = "0198f000-1111-7222-8333-444444444444";
const NODE_PI: &str = r#""C:\Program Files\nodejs\node.exe" "C:\npm\node_modules\@earendil-works\pi-coding-agent\dist\cli.js""#;

#[derive(Clone, Debug)]
pub(super) struct Opened {
    name: String,
    args: Vec<String>,
    pub(super) sid: String,
    pub(super) first: String,
}

thread_local! {
    static OPENED: RefCell<Vec<Opened>> = const { RefCell::new(Vec::new()) };
    static NO_EXTENSION: Cell<bool> = const { Cell::new(false) };
    static ASKED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

fn put(home: &Path, sid: &str, pid: u32, extra: Value) {
    let dir = pi::windows_dir(home);
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": 5, "sessionId": sid, "name": "小丙", "pid": pid, "cwd": "D:/g/x", "state": "idle", "at": NOW });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(dir.join(format!("{sid}.json")), v.to_string()).unwrap();
}

pub(super) fn open(env: &FakeEnv, config: &LaunchConfig, name: &crate::partner::id::DisplayName, sid: &str, first: &str) -> Result<u32, String> {
    if let Some(f) = env.at_launch.lock().unwrap().as_ref() {
        f();
    }
    if env.pi_launch_fail.load(Ordering::SeqCst) {
        return Err("開不起來".into());
    }
    OPENED.with(|o| o.borrow_mut().push(Opened { name: name.to_string(), args: config.profiles["pi"].args.clone(), sid: sid.into(), first: first.into() }));
    if env.pi_launch_registers.load(Ordering::SeqCst) {
        put(&env.pi_home, sid, 4900, json!({}));
        env.os.alive.lock().unwrap().insert(4900);
    }
    Ok(4900)
}

pub(super) fn joinable() -> Result<(), String> {
    if NO_EXTENSION.get() { Err("找不到 pi 擴充".into()) } else { Ok(()) }
}

pub(super) fn opened() -> Vec<Opened> {
    OPENED.with(|o| o.borrow().clone())
}

fn project(r: &Rig) -> String {
    canonical_launch_cwd(&r.work.join("專案").to_string_lossy()).unwrap().to_string_lossy().into_owned()
}

fn scene_with(asn_host: bool, record: Value) -> Rig {
    let r = rig(Opt::default());
    put_pi_proc(&r, asn_host);
    std::fs::create_dir_all(r.work.join("專案")).unwrap();
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    put_pi_file(&r, OLD, OLD);
    r.os().cmd.lock().unwrap().insert(4001, NODE_PI.into());
    let mut v = json!({ "cwd": project(&r), "model": "MiniMax-M3.1", "provider": "minimax" });
    v.as_object_mut().unwrap().extend(record.as_object().unwrap().clone());
    put(&r.env.pi_home, OLD, 4001, v);
    pi_is_awake(&r, || {});
    r
}

pub(super) fn scene() -> Rig {
    scene_with(true, json!({}))
}

pub(super) fn hand_over(r: &Rig) -> OpResult {
    r.run("handover", json!({ "name": "小丙", "note": "先做甲" }))
}

pub(super) fn asked() -> Vec<String> {
    ASKED.with(|a| a.borrow().clone())
}

pub(super) fn inbox(home: &Path, sid: &str) -> PathBuf {
    pi::inbox_dir(home).join(sid)
}

pub(super) fn unread(home: &Path, sid: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(inbox(home, sid)).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".json")).collect();
    names.sort();
    names
}

fn pi_reads_one(home: &Path, writes: bool) {
    let Some(name) = unread(home, OLD).into_iter().next() else { return };
    let from = inbox(home, OLD).join(&name);
    let text = serde_json::from_str::<Value>(&std::fs::read_to_string(&from).unwrap()).unwrap()["text"].as_str().unwrap().to_string();
    let done = inbox(home, OLD).join("done");
    std::fs::create_dir_all(&done).unwrap();
    std::fs::rename(from, done.join(name)).unwrap();
    if let Some(path) = text.split("請把交接寫到 ").nth(1).and_then(|s| s.split("，寫完").next()).filter(|_| writes) {
        std::fs::write(path, "# 交接\n前任寫的內容").unwrap();
    }
    ASKED.with(|a| a.borrow_mut().push(text));
}

pub(super) fn pi_is_awake(r: &Rig, then: impl Fn() + Send + 'static) {
    let (home, env) = (r.env.pi_home.clone(), r.env.clone());
    ASKED.with(|a| a.borrow_mut().clear());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if env.os.alive(4001) {
            pi_reads_one(&home, env.write_on_tell.load(Ordering::SeqCst));
        }
        then();
    }));
}

pub(super) fn untouched(r: &Rig) {
    assert!(r.terminated().is_empty() && opened().is_empty(), "舊的還開著，也沒有開新的");
}

#[test]
fn pi_換班_請它寫好交接才關_新的同名同資料夾同型號_第一句話帶上交接() {
    let r = scene();
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let asked = asked();
    assert!(asked.len() == 1 && asked[0].contains("請把交接寫到 "), "{asked:?}");
    assert!(r.terminated().contains(&4001) && r.terminated().contains(&4002));
    let [new] = opened().try_into().unwrap();
    assert_eq!(new.name, "小丙");
    assert_eq!(new.args, ["--provider", "minimax", "--model", "MiniMax-M3.1"]);
    assert!(new.sid != OLD && pi_session::looks_like_pi_sid(&new.sid), "{}", new.sid);
    let v = res.result.unwrap();
    let handoff = v["handoff_path"].as_str().unwrap();
    assert!(new.first.contains(handoff) && new.first.contains(&format!("{OLD}.jsonl")) && new.first.contains("前任交代：先做甲"), "{}", new.first);
    assert_eq!((v["model"].as_str(), v["model_basis"].as_str(), v["handoff_done"].as_bool()), (Some("minimax/MiniMax-M3.1"), Some("record"), Some(true)));
    let steps: Vec<String> = r.env.progress.lock().unwrap().iter().filter(|s| !s.contains("agents")).cloned().collect();
    assert_eq!(steps, ["stage:handoff", "stage:closing", "stage:opening"]);
}

#[test]
fn pi_換班_開窗當下已經登記新對話是同一位() {
    let r = scene();
    let dir = r.env.handover_next_dir().unwrap();
    let seen: Arc<Mutex<Vec<(SessionId, PartnerId)>>> = Arc::default();
    let noted: Arc<Mutex<Vec<handover_next::Next>>> = Arc::default();
    let (ops, into, file) = (r.ops.clone(), seen.clone(), noted.clone());
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        *into.lock().unwrap() = ops.inherits.lock().unwrap().clone();
        *file.lock().unwrap() = handover_next::load(&dir, NOW);
    }));
    let id = rig_engine(&r, "pi", "小丙", Some(OLD), Some(4001));
    let res = r.ops.execute(&mk_op("handover", json!({ "name": "小丙", "partner_id": id.to_string() })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let sid = opened().remove(0).sid;
    assert_eq!(*seen.lock().unwrap(), vec![(sid.parse().unwrap(), id.clone())]);
    let file = noted.lock().unwrap().clone();
    assert_eq!(file, vec![handover_next::Next { partner_id: id.to_string(), old: OLD.into(), new: sid, at: NOW }]);
}

#[test]
fn pi_換班_開不成新的就先說_不請它寫也不關它() {
    let wrong: [(&str, fn(&Rig)); 8] = [
        ("不在允許", |r| r.env.cfg.lock().unwrap().as_mut().unwrap().cwd_allow.clear()),
        ("沒有 pi", |r| drop(r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("pi"))),
        ("找不到 pi 擴充", |_| NO_EXTENSION.set(true)),
        ("同名", |r| {
            put(&r.env.pi_home, "0198f000-9999-7222-8333-444444444444", 4003, json!({}));
        }),
        ("程序跟名單上的對不上", |r| drop(r.os().started.lock().unwrap().insert(4001, NOW + 1))),
        ("--api-key", |r| drop(r.os().cmd.lock().unwrap().insert(4001, format!("{NODE_PI} --api-key sk-真的金鑰")))),
        ("看不出這個 pi 現在用哪個型號", |r| put(&r.env.pi_home, OLD, 4001, json!({ "cwd": project(r) }))),
        ("原本的視窗沒有關閉", |r| *r.env.blocked.lock().unwrap() = Some("這台現在開不了新視窗".into())),
    ];
    for (why, spoil) in wrong {
        NO_EXTENSION.set(false);
        let r = scene();
        spoil(&r);
        let id = rig_engine(&r, "pi", "小丙", Some(OLD), Some(4001)).to_string();
        let res = r.ops.execute(&mk_op("handover", json!({ "name": "小丙", "partner_id": id })));
        assert_eq!(res.status, "failed", "{why}");
        assert!(res.detail.contains(why), "{why}：{}", res.detail);
        assert!(asked().is_empty() && unread(&r.env.pi_home, OLD).is_empty(), "{why}：還沒請它寫");
        untouched(&r);
    }
}

#[test]
fn pi_換班_交接沒寫出來_或等的時候換了一段對話_舊的都不關() {
    let r = scene();
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("舊視窗還在"), "{}", res.detail);
    untouched(&r);
    assert!(unread(&r.env.pi_home, OLD).is_empty());

    let r = scene();
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    *r.os().on_sleep.lock().unwrap() = None;
    assert_eq!(hand_over(&r).status, "failed");
    assert!(unread(&r.env.pi_home, OLD).is_empty(), "它一直沒看到的請求要收回，免得之後才照做");

    let r = scene();
    let home = r.env.pi_home.clone();
    let cwd = project(&r);
    pi_is_awake(&r, move || {
        let _ = std::fs::remove_file(pi::windows_dir(&home).join(format!("{OLD}.json")));
        put(&home, "0198f000-7777-7222-8333-444444444444", 4001, json!({ "cwd": cwd.clone() }));
    });
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("在等待交接期間換了"), "{}", res.detail);
    untouched(&r);
}

#[test]
fn pi_換班_它寫不了交接_馬上說原因_不等三小時_信還給它() {
    for (error, told) in [("429 Too Many Requests", "額度用完了"), ("aborted", "中途被停止")] {
        let r = scene();
        r.env.write_on_tell.store(false, Ordering::SeqCst);
        r.env.wait_ms.store(1_000_000, Ordering::SeqCst);
        let (home, cwd) = (r.env.pi_home.clone(), project(&r));
        mail(&home, OLD, "early");
        pi_is_awake(&r, move || {
            let read: Vec<String> = std::fs::read_dir(inbox(&home, OLD).join("done")).into_iter().flatten().flatten().filter_map(|e| Some(e.path().file_stem()?.to_str()?.to_string())).collect();
            let failed: Vec<Value> = read.iter().map(|id| json!({ "mail": id, "error": error })).collect();
            put(&home, OLD, 4001, json!({ "cwd": cwd.clone(), "model": "MiniMax-M3.1", "provider": "minimax", "failedMails": failed }));
        });
        let res = hand_over(&r);
        assert!(res.status == "failed" && res.detail.contains(told) && res.detail.contains("舊視窗還在"), "{}", res.detail);
        assert!(r.os().slept.load(Ordering::SeqCst) < 100_000, "{error}");
        untouched(&r);
    }
}

#[test]
fn pi_換班_別的程式在用的_pi_不關它() {
    let r = scene_with(true, json!({ "mode": "rpc" }));
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("別的程式在用"), "{}", res.detail);
    assert!(asked().is_empty());
    untouched(&r);
}

#[test]
fn pi_換班_等的時候改了名字_新的用新名字() {
    let r = scene();
    let (home, cwd) = (r.env.pi_home.clone(), project(&r));
    pi_is_awake(&r, move || put(&home, OLD, 4001, json!({ "cwd": cwd.clone(), "name": "小丁", "model": "MiniMax-M3.1", "provider": "minimax" })));
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(opened().remove(0).name, "小丁");
}

#[test]
fn pi_換班_舊的關了新的沒開起來_說得清楚還能接回_沒登記上回未確認() {
    let r = scene();
    r.env.pi_launch_fail.store(true, Ordering::SeqCst);
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("新的沒開起來") && res.detail.contains("喚醒"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["old_closed"], true);

    let r = scene();
    r.env.pi_launch_registers.store(false, Ordering::SeqCst);
    let res = hand_over(&r);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    assert!(res.result.unwrap()["handoff_path"].is_string(), "交接檔在哪還是要說");
}

#[test]
fn pi_換班_舊的關不掉就不開新的() {
    let r = scene();
    r.os().immortal.lock().unwrap().insert(4001);
    let res = hand_over(&r);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(opened().is_empty());
}

pub(super) fn mail(home: &Path, sid: &str, id: &str) {
    pi::write_inbox(home, sid, id, "小丙", "來信", NOW).unwrap();
}

#[test]
fn pi_換班_等交接時進來的信先留著_不讓舊的看一半就被關_全部交給新的() {
    let r = scene();
    let home = r.env.pi_home.clone();
    mail(&home, OLD, "before");
    let (late, waited) = (home.clone(), std::sync::Arc::new(AtomicBool::new(false)));
    let seen = waited.clone();
    pi_is_awake(&r, move || {
        seen.fetch_or(pi_hold::holding(&late, "before"), Ordering::SeqCst);
        if !inbox(&late, OLD).join("held").join("during.json").exists() && inbox(&late, OLD).join("held").exists() {
            mail(&late, OLD, "during");
        }
        assert_eq!(pi_hold::settle_held(&late, |_| true).unwrap(), 0, "等交接的時候，巡檢搬不動");
    });
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(asked().len(), 1, "舊的只看到請它寫交接那一封：{:?}", asked());
    let sid = opened().remove(0).sid;
    assert_eq!(unread(&home, &sid), ["before.json", "during.json"]);
    assert!(waited.load(Ordering::SeqCst) && !pi_hold::holding(&home, "before"), "留著的時候不當成逾時，放回去就照平常算");
    assert!(!inbox(&home, OLD).join("held").exists());
}

#[test]
fn pi_換班_沒換成_信還給舊的_舊的關了新的沒開成_等喚醒時還在() {
    let r = scene();
    mail(&r.env.pi_home, OLD, "m1");
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    assert_eq!(hand_over(&r).status, "failed");
    assert_eq!(unread(&r.env.pi_home, OLD), ["m1.json"]);

    let r = scene();
    mail(&r.env.pi_home, OLD, "m1");
    r.env.pi_launch_fail.store(true, Ordering::SeqCst);
    assert_eq!(hand_over(&r).status, "failed");
    assert_eq!(pi_hold::settle_held(&r.env.pi_home, |sid| sid == OLD).unwrap(), 1);
    assert_eq!(unread(&r.env.pi_home, OLD), ["m1.json"]);
}

#[test]
fn pi_換班_新的晚一點才登記_信照樣跟過去() {
    let r = scene();
    mail(&r.env.pi_home, OLD, "m1");
    r.env.pi_launch_registers.store(false, Ordering::SeqCst);
    assert_eq!(hand_over(&r).status, "unconfirmed");
    let sid = opened().remove(0).sid;
    assert_eq!(pi_hold::settle_held(&r.env.pi_home, |_| false).unwrap(), 0, "都還沒上線先留著");
    assert_eq!(pi_hold::settle_held(&r.env.pi_home, |s| s == sid || s == OLD).unwrap(), 1, "舊對話又被喚醒，信還是給接手的");
    assert_eq!(unread(&r.env.pi_home, &sid), ["m1.json"]);
}

#[test]
fn pi_換班_等的時候這台變成開不了視窗_舊的不關() {
    let r = scene();
    let env = r.env.clone();
    pi_is_awake(&r, move || *env.blocked.lock().unwrap() = Some("這台現在開不了新視窗".into()));
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("原本的視窗沒有關閉"), "{}", res.detail);
    untouched(&r);
}

#[test]
fn pi_換班_等的時候主人關掉遠端管理_舊的不關() {
    let r = scene();
    let env = r.env.clone();
    pi_is_awake(&r, move || env.allow_first.store(0, Ordering::SeqCst));
    let res = hand_over(&r);
    assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    assert_eq!(asked().len(), 1);
    untouched(&r);
}

#[test]
fn pi_換班_型號照現在用的_其他啟動參數沒帶就說_asn_自己加的和啟動設定裡有的不算() {
    let r = scene_with(false, json!({}));
    let own = r"C:\ASN\pi-extension\index.ts";
    r.os().cmd.lock().unwrap().insert(4001, format!("{NODE_PI} -e {own} --approve --session-id {OLD} --provider openrouter --model old --thinking high --tools read -- 開場"));
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(opened().remove(0).args, ["--provider", "minimax", "--model", "MiniMax-M3.1"]);
    let v = res.result.unwrap();
    assert_eq!(v["dropped_args"], json!(["--thinking", "--tools"]));
    assert_eq!(v["kept_terminal"], true);
    assert!(res.detail.contains("2 個參數沒帶過來"), "{}", res.detail);

    let r = scene_with(false, json!({}));
    r.os().cmd.lock().unwrap().insert(4001, format!("{NODE_PI} --thinking high --tools read"));
    r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.get_mut("pi").unwrap().args = vec!["--thinking".into(), "high".into()];
    assert_eq!(hand_over(&r).result.unwrap()["dropped_args"], json!(["--tools"]));
}

#[test]
fn pi_換班_linux_上_pi_把自己的命令列蓋成_pi_就說讀不到_不說沒有() {
    let r = scene();
    r.os().cmd.lock().unwrap().insert(4001, "pi".into());
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["dropped_args"], Value::Null);
}

#[test]
fn pi_換班_擴充太舊沒報型號_照它啟動時給的() {
    let r = scene_with(true, json!({ "model": null, "provider": null }));
    r.os().cmd.lock().unwrap().insert(4001, format!("{NODE_PI} --provider minimax-cn --model MiniMax-M2.7"));
    let v = hand_over(&r).result.unwrap();
    assert_eq!(opened().remove(0).args, ["--provider", "minimax-cn", "--model", "MiniMax-M2.7"]);
    assert_eq!((v["model"].as_str(), v["model_basis"].as_str()), (Some("MiniMax-M2.7"), Some("launch")));
}

#[test]
fn pi_換班_開新的命令列_帶指定的對話編號與第一句話_啟動設定裡接舊對話的參數拿掉() {
    use crate::launch::pi::{plan, ExtState};
    let profile = ["--session", "/old.jsonl", "-c", "--thinking", "high", "--resume", "--session-id", "x"].map(String::from);
    let args = crate::launch::local::pi_session_args(&profile, ["--session-id", OLD]);
    assert_eq!(args, ["--thinking", "high", "--session-id", OLD]);
    let files = tempfile::tempdir().unwrap();
    let all = plan("小丙", &args, ExtState::Installed, "先讀交接\n再做", files.path(), 1).unwrap().args;
    assert_eq!(&all[..6], ["--thinking", "high", "--session-id", OLD, "--approve", "--"]);
    assert_eq!(std::fs::read_to_string(all[6].strip_prefix('@').unwrap()).unwrap(), "先讀交接\n再做");
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let body = |head: &str| local.split(head).nth(1).unwrap().split("\n}").next().unwrap().to_string();
    assert!(body("pub fn start_pi_fresh").contains(r#"["--session-id", session_id], first_words"#));
    assert!(body("fn start_pi_in").contains("pi_session_args(&args, session)") && body("fn start_pi_in").contains("resolve_ext_state(), first_words,"));
}

#[tokio::test]
async fn pi_換班_跟_claude_一樣在對話裡記一行() {
    for (fails, code) in [(false, "handover_ok"), (true, "handover_noshow")] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        put_pi_proc(&r, true);
        std::fs::create_dir_all(r.work.join("專案")).unwrap();
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        put(&r.env.pi_home, OLD, 4001, json!({ "cwd": project(&r), "model": "MiniMax-M3.1", "provider": "minimax" }));
        pi_is_awake(&r, || {});
        r.env.pi_launch_fail.store(fails, Ordering::SeqCst);
        let id = rig_engine(&r, "pi", "小丙", Some(OLD), Some(4001)).to_string();
        st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "小丙", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
        r.ops.pull().await;
        wait_results(&st, 1).await;
        let notes = st.lock().unwrap().notes.clone();
        assert_eq!(notes, [json!({ "partner_id": id, "code": code })]);
    }
}
