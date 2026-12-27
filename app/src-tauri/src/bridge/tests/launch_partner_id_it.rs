//! #2903：手機開新夥伴，後台預留編號（指令帶 `partner_id`）。電腦端開 Claude 視窗前先產新對話編號、登記「這段對話是預留的編號」、
//! 命令列帶 `--session-id`；新視窗出現就被認回預留的編號，不走待編號、不向後台要號。
//! 還原驗證（各測試改壞→紅）：拿掉 `plan_fresh_session` 的登記 → 登記與順序那支紅；先開窗後登記 → 順序那支紅；
//! 拿掉 `with_fresh_session` 的呼叫 → 命令列那支紅；拿掉 `claim_partners` 的 `holding_claims` → 第一輪不要號那支紅；拿掉 `update_hold` 的逾時 → 逾時那支紅。
use super::*;
use crate::bridge::partner_ops::PartnerOps;
use crate::bridge::{LaunchEnv, Launcher};
use std::path::PathBuf;
use crate::launch::config::{build_spawn_spec, LaunchConfig, LaunchReq};
use crate::launch::profiles::{LaunchMode, Profile};
use crate::partner::id::{PartnerId, SessionId};

const RESERVED: &str = "p_a1b2c3d4e5f60718293a";
const WINDOW: &str = "T-新乙";

type Hooked = Arc<Mutex<Vec<(String, String)>>>;

/// 假環境：start_fresh 當下把「登記清單」拍下來、記下最後的命令列；start 記下一般開窗
struct Env {
    cwd: PathBuf,
    engine: &'static str,
    hook_log: Hooked,
    at_start: Mutex<Option<Vec<(String, String)>>>,
    argv: Mutex<Vec<Vec<String>>>,
    plain: Mutex<Vec<String>>,
    fail: bool,
}

impl LaunchEnv for Env {
    fn own_logins(&self) -> Vec<(String, &'static str)> {
        vec![("claude".into(), "out")]
    }
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        let mut profiles = std::collections::HashMap::new();
        // 舊的接續與對話編號都要被清掉；名字照原樣
        let args = ["--resume", "舊對話", "--session-id", "舊編號", "-n", "{name}", "--remote-control", "{name}"].iter().map(|s| s.to_string()).collect();
        profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: "C:\\fake\\claude.exe".into(), args, engine: self.engine.into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.cwd.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, title: &str, _cwd: &str, _pi: &[String], _m: Option<&str>) -> Result<u32, String> {
        self.plain.lock().unwrap().push(title.to_string());
        if self.fail { Err("找不到執行檔".into()) } else { Ok(4242) }
    }
    fn start_fresh(&self, c: &LaunchConfig, profile: &str, title: &str, cwd: &str, _pi: &[String], _m: Option<&str>, session: &str) -> Result<u32, String> {
        // 開窗這一刻登記清單裡有什麼（順序釘死：登記在開窗之前）
        *self.at_start.lock().unwrap() = Some(self.hook_log.lock().unwrap().clone());
        let (cmd, args, _) = build_spawn_spec(c, &LaunchReq { profile, name: title, cwd: cwd.to_string() })?;
        self.argv.lock().unwrap().push(crate::launch::local::with_fresh_session(&cmd, &args, session, title));
        if self.fail { Err("找不到執行檔".into()) } else { Ok(4242) }
    }
}

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
    proj: tempfile::TempDir,
    env: Arc<Env>,
    hooked: Hooked,
    ops: Mutex<Option<Arc<PartnerOps>>>,
}

impl Rig {
    fn new(engine: &'static str, fail: bool) -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let (work, sessions, proj) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let hooked: Hooked = Arc::default();
        let env = Arc::new(Env { cwd: proj.path().to_path_buf(), engine, hook_log: hooked.clone(), at_start: Mutex::new(None), argv: Mutex::new(vec![]), plain: Mutex::new(vec![]), fail });
        Rig { fr, work, sessions, proj, env, hooked, ops: Mutex::new(None) }
    }

    /// 橋核心：不回報 ASN 自己的視窗（它也會要號）。`wired`＝接上登記入口（正式環境同樣接 `PartnerOps::note_launch_inherit`）
    fn core(&self, now: u64, wired: bool) -> Core {
        let mut c = cfg(self.work.path(), self.sessions.path());
        c.report_asn_window = false;
        let relay = Arc::new(Relay::new(self.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut core = Core::new(c, relay.clone(), Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), Arc::new(|p| p < 90_000), now);
        core.set_created(Arc::new(|p| Some(u64::from(p))));
        core.set_elevated_check(Arc::new(|_| false));
        let dir = self.sessions.path().to_path_buf();
        let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(crate::bridge::roster::read_sessions(&dir, |p| p < 90_000, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
        let (l, _rx) = Launcher::new_with(relay.clone(), core.log.clone(), self.work.path().to_path_buf(), self.env.clone(), names, (60_000, 90_000, 100));
        if wired {
            let ops = PartnerOps::system(relay, core.log.clone(), self.work.path().to_path_buf(), self.work.path().join("handoff"), self.sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
            let (ops2, log) = (ops.clone(), self.hooked.clone());
            l.set_inherit(Arc::new(move |session: SessionId, id: PartnerId| {
                log.lock().unwrap().push((session.to_string(), id.to_string()));
                ops2.note_launch_inherit(session, &id);
            }));
            *self.ops.lock().unwrap() = Some(ops.clone());
            core.set_partner_ops(ops);
        }
        core.set_launcher(l);
        core
    }

    fn queue(&self, extra: Value) {
        let mut v = json!({"id": uid(1), "requested_by": "PC1", "profile": "claude", "name": WINDOW, "cwd": self.proj.path().display().to_string(), "first_message": null});
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        self.fr.st.lock().unwrap().launches.push(v);
    }
    fn results(&self) -> Vec<Value> {
        self.fr.st.lock().unwrap().launch_results.clone()
    }
    fn claim_posts(&self) -> usize {
        self.fr.st.lock().unwrap().claims.posts.len()
    }
    fn posted(&self) -> Vec<Value> {
        let posts = self.fr.st.lock().unwrap().partner_posts.clone();
        posts.last().expect("送過夥伴同步")["windows"].as_array().unwrap().clone()
    }
    /// 到目前為止夥伴同步送過的每個視窗名
    fn reported_names(&self) -> Vec<String> {
        let posts = self.fr.st.lock().unwrap().partner_posts.clone();
        posts.iter().filter_map(|p| p["windows"].as_array()).flatten().filter_map(|w| w["name"].as_str().map(String::from)).collect()
    }
    fn started_session(&self) -> String {
        self.hooked.lock().unwrap().first().expect("有登記").0.clone()
    }
}

fn session_args(argv: &[String]) -> Vec<String> {
    argv.windows(2).filter(|w| w[0] == "--session-id").map(|w| w[1].clone()).collect()
}

fn id_of(core: &Core) -> String {
    assert_eq!(core.roster.len(), 1, "名單上恰好一位");
    core.roster[0].partner_id.as_ref().map(|i| i.to_string()).expect("有代號")
}

#[tokio::test]
async fn _2903_指令帶預留編號_開窗當下登記已在_命令列恰好一個同樣的_session_id_舊的接續被清掉() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    let at = rig.env.at_start.lock().unwrap().clone().expect("走了預先指定對話編號的開窗");
    assert_eq!(at.len(), 1, "開窗那一刻登記就已經在（順序：先登記再開窗）");
    assert_eq!(at[0].1, RESERVED);
    let argv = rig.env.argv.lock().unwrap()[0].clone();
    assert_eq!(session_args(&argv), vec![at[0].0.clone()], "命令列恰好一個 --session-id，就是登記的那一個：{argv:?}");
    assert!(!argv.iter().any(|a| a == "--resume" || a == "舊對話" || a == "舊編號"), "{argv:?}");
    assert!(argv.windows(2).any(|w| w[0] == "-n" && w[1] == WINDOW), "名字照舊：{argv:?}");
    assert!(rig.env.plain.lock().unwrap().is_empty(), "沒走一般開窗");
    // 登記交給收發橋（同一筆），回報給後台的內容不變：沒有 partner_id、沒有對話編號
    let r = rig.results();
    assert!(r.iter().all(|b| b.get("partner_id").is_none() && b.get("session_id").is_none()), "{r:?}");
}

#[tokio::test]
async fn _2903_沒有預留編號_格式不對_不是_claude_沒接登記入口_都和以前一樣() {
    // (引擎, 指令欄位, 有沒有接登記入口)
    let cases: Vec<(&'static str, Value, bool)> = vec![
        ("claude", json!({}), true),                                  // 舊後台：沒有這個鍵
        ("claude", json!({"partner_id": null}), true),                // 沒預留
        ("claude", json!({"partner_id": "p_ZZ"}), true),              // 格式不對
        ("claude", json!({"partner_id": 5}), true),                   // 不是字串
        ("claude", json!({"partner_id": "p_a1b2c3d4e5f60718293a "}), true), // 多一個空白
        ("pi", json!({"partner_id": RESERVED}), true),                // 不是 claude
        ("codex", json!({"partner_id": RESERVED}), true),             // 不是 claude
        ("claude", json!({"partner_id": RESERVED}), false),           // 沒有登記入口（無橋的環境）
    ];
    for (engine, extra, wired) in cases {
        let rig = Rig::new(engine, false);
        let mut core = rig.core(T0, wired);
        rig.queue(extra.clone());
        core.pull("bell", T0).await;
        assert_eq!(rig.env.plain.lock().unwrap().len(), 1, "{engine} {extra} 走一般開窗");
        assert!(rig.env.argv.lock().unwrap().is_empty(), "{engine} {extra} 不帶 --session-id");
        assert!(rig.hooked.lock().unwrap().is_empty(), "{engine} {extra} 不登記");
    }
}

#[tokio::test]
async fn _2903_開窗失敗_照舊回_failed_不當掉_登記留在待寫清單只有這一筆() {
    let rig = Rig::new("claude", true);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    let r = rig.results();
    assert_eq!(r.len(), 1);
    assert_eq!(r[0]["status"], json!("failed"));
    assert_eq!(r[0]["detail"], json!("開不起來：找不到執行檔"), "和以前同一句");
    assert_eq!(rig.hooked.lock().unwrap().len(), 1, "只登記這一次專用的編號（沒有別的對話會帶它）");
}

#[tokio::test]
async fn _2903_新視窗一出現就帶預留的對話編號_認回預留編號_不要號_清單恰好一位() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    let sid = rig.started_session();
    put_session_with_id(rig.sessions.path(), 6001, WINDOW, &sid);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(id_of(&core), RESERVED);
    assert_eq!(rig.claim_posts(), 0, "不向後台要號");
    let dir = core.directory_handle();
    assert!(!dir.is_pending(&RESERVED.parse().unwrap()) && dir.pending_claims(10).is_empty(), "不登記進待編號");
    assert_eq!(dir.list().len(), 1);
    let w = rig.posted();
    assert_eq!(w.len(), 1);
    assert_eq!(w[0]["partner_id"], json!(RESERVED), "夥伴同步帶的就是預留編號");
    assert_eq!(w[0]["session_id"], json!(sid));
}

#[tokio::test]
async fn _2903_新視窗第一輪只認得到程序_對話編號晚一輪才出現_不先要號_最後只有預留那一位() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    let sid = rig.started_session();
    // 第 1 輪：視窗已經在，只有程序（建立時間查得到），sessions 檔還沒有對話編號
    put_session(rig.sessions.path(), 6001, WINDOW, "idle", 500);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(rig.claim_posts(), 0, "第 1 輪沒有向後台要號");
    assert_ne!(id_of(&core), RESERVED, "前提：這一輪它只是本機的暫時編號");
    assert!(rig.reported_names().iter().all(|n| n != WINDOW), "暫時編號不上報");
    // 第 2 輪：對話編號出現
    put_session_with_id(rig.sessions.path(), 6001, WINDOW, &sid);
    core.refresh_roster(T0 + 11_000).await;
    assert_eq!(id_of(&core), RESERVED, "認回預留的編號");
    assert_eq!(rig.claim_posts(), 0, "從頭到尾沒有要號");
    let dir = core.directory_handle();
    assert!(!dir.is_pending(&RESERVED.parse().unwrap()) && dir.pending_claims(10).is_empty(), "claims 沒有它，暫時編號的登記也清掉了");
    assert_eq!(dir.list().len(), 1, "目錄裡只有預留的那一位，沒留下暫時編號的列");
    assert_eq!(rig.posted().iter().map(|w| w["partner_id"].clone()).collect::<Vec<_>>(), vec![json!(RESERVED)]);
    // 之後也不要號
    core.refresh_roster(T0 + 21_000).await;
    assert_eq!(rig.claim_posts(), 0);
}

#[tokio::test]
async fn _2903_等太久視窗一直沒帶對話編號_放手_待編號的視窗照常要號() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    put_session(rig.sessions.path(), 6001, WINDOW, "idle", 500);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(rig.claim_posts(), 0, "暫緩中");
    core.refresh_roster(T0 + 60_000).await;
    assert_eq!(rig.claim_posts(), 0, "還在暫緩期內");
    core.refresh_roster(T0 + 200_000).await;
    assert_eq!(rig.claim_posts(), 1, "過了暫緩期，照常向後台要號，不會永遠擋住");
}

#[tokio::test]
async fn _2903_沒預留編號的新視窗_第一輪照舊要號() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    put_session(rig.sessions.path(), 6001, WINDOW, "idle", 500);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(rig.claim_posts(), 1, "沒有開窗登記，不暫緩（#2922 的做法不變）");
}

const CHAIN_FIXTURE: &str = include_str!("../../../../../supabase/test/fixtures/partner-sync-launch-2727.json");
const CHAIN_SESSION: &str = "00000000-0000-4000-8000-000000002727";

fn remote_op(action: &str, partner_id: &str) -> crate::bridge::partner_ops::Op {
    crate::bridge::partner_ops::Op { id: "op-2727".into(), name: "舊名".into(), op: action.into(), new_name: String::new(), model: String::new(), effort: String::new(), session_id: String::new(), note: String::new(), with_handoff: false, by: "PC1".into(), by_label: String::new(), created_at: String::new(), partner_id: partner_id.into(), ask: Default::default(), abandon: None }
}

#[tokio::test]
async fn _2727_整鏈_電腦送出的夥伴同步原文與共用檔逐字相同_手機拿到的編號電腦認得() {
    let rig = Rig::new("claude", false);
    let mut core = rig.core(T0, true);
    rig.queue(json!({"partner_id": RESERVED}));
    core.pull("bell", T0).await;
    let ops = rig.ops.lock().unwrap().clone().expect("接了夥伴遠端操作");
    let sid = rig.started_session();
    put_session(rig.sessions.path(), 6001, WINDOW, "idle", 500);
    core.refresh_roster(T0 + 1_000).await;
    assert!(ops.addressed_op(&remote_op("close", RESERVED)).is_err(), "視窗還沒帶對話編號：手機拿著預留編號，這一輪電腦還不認");
    put_session_with_id(rig.sessions.path(), 6001, WINDOW, &sid);
    core.refresh_roster(T0 + 11_000).await;
    core.refresh_roster(T0 + 21_000).await;
    let posts: Vec<Value> = rig.fr.st.lock().unwrap().partner_posts.clone();
    let posts: Vec<Value> = posts.iter().map(|p| serde_json::from_str(&p.to_string().replace(&sid, CHAIN_SESSION)).unwrap()).collect();
    let got = json!({"reserved": RESERVED, "session": CHAIN_SESSION, "window": WINDOW, "posts": posts});
    let want: Value = serde_json::from_str(CHAIN_FIXTURE).unwrap();
    assert_eq!(got, want, "電腦送出的夥伴同步跟 supabase/test/fixtures/partner-sync-launch-2727.json 不一致：{got}");
    let done = ops.addressed_op(&remote_op("close", RESERVED)).expect("手機名單上的編號（後台段測試斷言它就是預留編號）電腦認得");
    assert_eq!((done.name.as_str(), done.partner_id.as_str()), (WINDOW, RESERVED));
    assert!(ops.addressed_op(&remote_op("close", "p_00000000000000000000")).is_err(), "對照：認不得的編號照樣退回");
}

#[tokio::test]
async fn _1917_名單帶的啟動設定_寫上自己的程式登入了沒() {
    let rig = Rig::new("claude", false);
    let relay = Arc::new(Relay::new(rig.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let (l, _rx) = Launcher::new_with(relay, Arc::new(BridgeLog::new(None)), rig.work.path().to_path_buf(), rig.env.clone(), Arc::new(|| None), (60_000, 90_000, 100));
    assert_eq!(l.summary()["profiles"][0]["login"], "out");
}
