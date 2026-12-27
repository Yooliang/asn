use super::*;
use crate::bridge::engines::pi;
use crate::bridge::handover_next;
use crate::partner::id::SessionId;
use std::cell::{Cell, RefCell};

const OLD: &str = "0198f000-1111-7222-8333-444444444444";
const NODE_PI: &str = r#""C:\Program Files\nodejs\node.exe" "C:\npm\node_modules\@earendil-works\pi-coding-agent\dist\cli.js""#;

#[derive(Clone, Debug)]
struct Opened {
    name: String,
    args: Vec<String>,
    sid: String,
    first: String,
}

thread_local! {
    static OPENED: RefCell<Vec<Opened>> = const { RefCell::new(Vec::new()) };
    static NO_EXTENSION: Cell<bool> = const { Cell::new(false) };
}

fn put(home: &Path, sid: &str, pid: u32, extra: Value) {
    let dir = pi::windows_dir(home);
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": 5, "sessionId": sid, "name": "小丙", "pid": pid, "cwd": "D:/g/x", "state": "idle", "at": NOW });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(dir.join(format!("{sid}.json")), v.to_string()).unwrap();
}

pub(super) fn open(env: &FakeEnv, config: &LaunchConfig, name: &str, sid: &str, first: &str) -> Result<u32, String> {
    if let Some(f) = env.at_launch.lock().unwrap().as_ref() {
        f();
    }
    if env.pi_launch_fail.load(Ordering::SeqCst) {
        return Err("開不起來".into());
    }
    OPENED.with(|o| o.borrow_mut().push(Opened { name: name.into(), args: config.profiles["pi"].args.clone(), sid: sid.into(), first: first.into() }));
    if env.pi_launch_registers.load(Ordering::SeqCst) {
        put(&env.pi_home, sid, 4900, json!({}));
        env.os.alive.lock().unwrap().insert(4900);
    }
    Ok(4900)
}

pub(super) fn joinable() -> Result<(), String> {
    if NO_EXTENSION.get() { Err("找不到 pi 擴充".into()) } else { Ok(()) }
}

fn opened() -> Vec<Opened> {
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
    r
}

fn scene() -> Rig {
    scene_with(true, json!({}))
}

fn hand_over(r: &Rig) -> OpResult {
    r.run("handover", json!({ "name": "小丙", "note": "先做甲" }))
}

fn told(r: &Rig) -> Vec<(String, String)> {
    r.env.told.lock().unwrap().clone()
}

fn untouched(r: &Rig) {
    assert!(r.terminated().is_empty() && opened().is_empty(), "舊的還開著，也沒有開新的");
}

#[test]
fn pi_換班_請它寫好交接才關_新的同名同資料夾同型號_第一句話帶上交接() {
    let r = scene();
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let asked = told(&r);
    assert_eq!(asked.len(), 1);
    assert!(asked[0].0 == "小丙" && asked[0].1.contains("請把交接寫到 "), "{asked:?}");
    assert_eq!(*r.env.terminated_at_tell.lock().unwrap(), Some(0), "請它寫交接的時候舊的還開著");
    assert!(r.terminated().contains(&4001) && r.terminated().contains(&4002));
    let [new] = opened().try_into().unwrap();
    assert_eq!(new.name, "小丙");
    assert_eq!(new.args, ["--provider", "minimax", "--model", "MiniMax-M3.1"]);
    assert!(new.sid != OLD && looks_like_pi_sid(&new.sid), "{}", new.sid);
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
    let wrong: [(&str, fn(&Rig)); 6] = [
        ("不在允許", |r| r.env.cfg.lock().unwrap().as_mut().unwrap().cwd_allow.clear()),
        ("沒有 pi", |r| drop(r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("pi"))),
        ("找不到 pi 擴充", |_| NO_EXTENSION.set(true)),
        ("同名", |r| {
            put(&r.env.pi_home, "0198f000-9999-7222-8333-444444444444", 4003, json!({}));
        }),
        ("程序跟名單上的對不上", |r| drop(r.os().started.lock().unwrap().insert(4001, NOW + 1))),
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
        assert!(told(&r).is_empty(), "{why}：還沒請它寫");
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

    let r = scene();
    let home = r.env.pi_home.clone();
    let cwd = project(&r);
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let _ = std::fs::remove_file(pi::windows_dir(&home).join(format!("{OLD}.json")));
        put(&home, "0198f000-7777-7222-8333-444444444444", 4001, json!({ "cwd": cwd }));
    }));
    let res = hand_over(&r);
    assert!(res.status == "failed" && res.detail.contains("在等待交接期間換了"), "{}", res.detail);
    untouched(&r);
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

#[test]
fn pi_換班_還沒看的信跟到新的_看過的不重送_沒換成就留在原位() {
    for opens in [true, false] {
        let r = scene();
        r.env.pi_launch_fail.store(!opens, Ordering::SeqCst);
        pi::write_inbox(&r.env.pi_home, OLD, "mail-unread", "小丙", "還沒看", NOW).unwrap();
        let old = pi::inbox_dir(&r.env.pi_home).join(OLD);
        std::fs::create_dir_all(old.join("done")).unwrap();
        std::fs::write(old.join("done").join("mail-read.json"), "{}").unwrap();
        assert_eq!(hand_over(&r).status == "ok", opens);
        assert_eq!(old.join("mail-unread.json").exists(), !opens);
        if opens {
            let new = pi::inbox_dir(&r.env.pi_home).join(opened().remove(0).sid);
            assert!(new.join("mail-unread.json").exists());
            assert_eq!(std::fs::read_dir(&new).unwrap().count(), 1, "看過的不搬");
        }
    }
}

#[test]
fn pi_換班_型號照現在用的_其他啟動參數沒帶就說_金鑰不外流_asn_自己加的不算() {
    let r = scene_with(false, json!({}));
    let own = r"C:\ASN\pi-extension\index.ts";
    r.os().cmd.lock().unwrap().insert(4001, format!("{NODE_PI} -e {own} --approve --session-id {OLD} --provider openrouter --model old --thinking high --api-key sk-真的金鑰 -- 開場"));
    let res = hand_over(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(opened().remove(0).args, ["--provider", "minimax", "--model", "MiniMax-M3.1"]);
    let v = res.result.unwrap();
    assert_eq!(v["dropped_args"], json!(["--thinking", "--api-key"]));
    assert_eq!(v["kept_terminal"], true);
    assert!(res.detail.contains("2 個參數沒帶過來") && !res.detail.contains("sk-") && !v.to_string().contains("sk-"), "{}", res.detail);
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
fn pi_換班_開新的用_pi_的指定編號參數_第一句話跟著帶() {
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let fresh = local.split("pub fn start_pi_fresh").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(fresh.contains(r#"["--session-id", session_id], first_words"#), "{fresh}");
}

#[tokio::test]
async fn pi_換班_跟_claude_一樣在對話裡記一行() {
    for (fails, code) in [(false, "handover_ok"), (true, "handover_noshow")] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        put_pi_proc(&r, true);
        std::fs::create_dir_all(r.work.join("專案")).unwrap();
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        put(&r.env.pi_home, OLD, 4001, json!({ "cwd": project(&r) }));
        r.env.pi_launch_fail.store(fails, Ordering::SeqCst);
        let id = rig_engine(&r, "pi", "小丙", Some(OLD), Some(4001)).to_string();
        st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "小丙", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
        r.ops.pull().await;
        wait_results(&st, 1).await;
        let notes = st.lock().unwrap().notes.clone();
        assert_eq!(notes, [json!({ "partner_id": id, "code": code })]);
    }
}
