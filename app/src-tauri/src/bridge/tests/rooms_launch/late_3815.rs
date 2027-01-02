use super::*;

pub(super) const PID: &str = "p_a1b2c3d4e5f60718293a";

pub(super) struct LateEnv {
    pub(super) base: Arc<FakeEnv>,
    pub(super) late: Mutex<Option<bool>>,
    pub(super) asked: Mutex<Vec<String>>,
}

impl LaunchEnv for LateEnv {
    fn config(&self, fresh: bool) -> Result<LaunchConfig, String> {
        self.base.config(fresh)
    }
    fn start(&self, config: &LaunchConfig, profile: &str, title: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
        self.base.start(config, profile, title, cwd, pi_args, model)
    }
    fn screen_code(&self, title: &str) -> Option<&'static str> {
        self.base.screen_code(title)
    }
    fn remote_consent(&self) -> bool {
        true
    }
    fn close_unmatched(&self, _session: &str, _paired: &dyn Fn(&str) -> bool) -> crate::launch::awaiting::Unmatched {
        crate::launch::awaiting::Unmatched::Closed
    }
    fn late_window(&self, session: &str) -> Option<bool> {
        self.asked.lock().unwrap().push(session.to_string());
        *self.late.lock().unwrap()
    }
}

pub(super) struct LH {
    pub(super) h: H,
    pub(super) env: Arc<LateEnv>,
    pub(super) l: Arc<Launcher>,
    pub(super) rx: UnboundedReceiver<Launched>,
    pub(super) proj: tempfile::TempDir,
    pub(super) hooked: Arc<Mutex<Vec<String>>>,
}

type Opened = (Arc<LateEnv>, Arc<Launcher>, UnboundedReceiver<Launched>, Arc<Mutex<Vec<String>>>);

pub(super) fn open(h: &H, base: Arc<FakeEnv>, wired: bool, late_ms: u64) -> Opened {
    let env = Arc::new(LateEnv { base, late: Mutex::new(None), asked: Mutex::new(vec![]) });
    let relay = Arc::new(Relay::new(h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let sessions = h.sessions.path().to_path_buf();
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(super::super::super::roster::read_sessions(&sessions, |p| p < 90_000, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
    let (l, rx) = Launcher::new_with(relay, h.core.log.clone(), h.work.path().to_path_buf(), env.clone(), names, (100, late_ms, 20));
    let hooked: Arc<Mutex<Vec<String>>> = Arc::default();
    if wired {
        let log = hooked.clone();
        l.set_inherit(Arc::new(move |session, _id| log.lock().unwrap().push(session.to_string())));
    }
    l.set_paired(Arc::new(|_| false));
    (env, l, rx, hooked)
}

pub(super) const LATE_MS: u64 = 300;

pub(super) async fn lharness(wired: bool) -> LH {
    lharness_waiting(wired, LATE_MS).await
}

pub(super) async fn lharness_waiting(wired: bool, late_ms: u64) -> LH {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let proj = tempfile::tempdir().unwrap();
    let base = FakeEnv::with(h.sessions.path(), proj.path(), |e| e.appear = false);
    let (env, l, rx, hooked) = open(&h, base, wired, late_ms);
    h.core.set_launcher(l.clone());
    LH { h, env, l, rx, proj, hooked }
}

pub(super) async fn settled(h: &H) {
    wait_until(|| results(h).last().is_some_and(|r| r["status"] != "unconfirmed" || r["detail"].as_str().unwrap_or("").starts_with("已停止等待"))).await;
}

pub(super) async fn launch(p: &mut LH, title: &str, extra: Value) {
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, title, &cwd, extra));
    p.h.core.pull("bell", T0).await;
    settled(&p.h).await;
}

pub(super) fn drain(rx: &mut UnboundedReceiver<Launched>) -> Vec<Launched> {
    let mut out = vec![];
    while let Ok(x) = rx.try_recv() {
        out.push(x);
    }
    out
}

#[tokio::test]
async fn _3815_放棄等待後才按確認_沒說過話_補送第一句話一次並回_ok() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-晚1", json!({"partner_id": PID, "first_message": "幫我看一下"})).await;
    let r = results(&p.h);
    assert_eq!(r.last().unwrap()["status"], "unconfirmed");
    assert_eq!(r.last().unwrap()["detail"], json!("已停止等待，視窗仍開著；第一句話還沒送出，按確認、視窗開好後會自動補送"));
    assert!(drain(&mut p.rx).is_empty(), "還沒開好不送第一句話");
    wait_until(|| !p.l.busy()).await;
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&p.h).last().unwrap()["status"] == "ok").await;
    let r = results(&p.h);
    assert_eq!(r.last().unwrap()["status"], "ok", "{r:?}");
    assert_eq!(r.last().unwrap()["detail"], json!("T-晚1 已開啟；晚按確認後開好了，第一句話已經補送"));
    wait_until(|| !p.rx.is_empty()).await;
    let sent = drain(&mut p.rx);
    assert_eq!(sent.len(), 1, "第一句話只送一次");
    assert_eq!(sent[0].first_message.as_deref(), Some("幫我看一下"));
    assert_eq!(sent[0].name, "T-晚1");
    assert_eq!(sent[0].partner_id.as_deref(), Some(PID), "補送要帶預留的夥伴代號，不靠名字找");
    let sid = p.hooked.lock().unwrap()[0].clone();
    assert!(p.env.asked.lock().unwrap().iter().all(|s| *s == sid), "只認預留的那段對話，不認同名的其他視窗");
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    assert!(drain(&mut p.rx).is_empty(), "補送後不再盯");
    assert_eq!(results(&p.h).iter().filter(|x| x["status"] == "ok").count(), 1);
}

#[tokio::test]
async fn _8021_放棄等待後才開好_一樣忘掉開窗編號_同名又開的那扇不動() {
    use crate::launch::window_launch;
    let mut p = lharness(true).await;
    launch(&mut p, "T-晚忘", json!({"partner_id": PID})).await;
    assert_eq!(window_launch::lookup("T-晚忘"), Some(uid(1)), "還沒開好，框要接得到那一扇");
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&p.h).last().unwrap()["status"] == "ok").await;
    assert_eq!(results(&p.h).last().unwrap()["status"], "ok");
    assert_eq!(window_launch::lookup("T-晚忘"), None, "開好了就不再用開窗編號，之後在電腦上另開的同名視窗不算這次開的");
    let mut q = lharness(true).await;
    launch(&mut q, "T-晚又開", json!({"partner_id": PID})).await;
    window_launch::bind("T-晚又開", &uid(2));
    *q.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&q.h).last().unwrap()["status"] == "ok").await;
    assert_eq!(results(&q.h).last().unwrap()["status"], "ok");
    assert_eq!(window_launch::lookup("T-晚又開"), Some(uid(2)), "後來又開的同名視窗還在等，編號不能一起忘掉");
}

#[tokio::test]
async fn _3815_晚按確認前已在視窗裡說過話_不再送第一句話() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-晚2", json!({"partner_id": PID, "first_message": "幫我看一下"})).await;
    *p.env.late.lock().unwrap() = Some(true);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&p.h).last().unwrap()["status"] == "ok").await;
    let r = results(&p.h);
    assert_eq!(r.last().unwrap()["detail"], json!("T-晚2 已開啟；晚按確認後開好了；你已經在視窗裡說過話，第一句話就不再送"));
    wait_until(|| !p.rx.is_empty()).await;
    let sent = drain(&mut p.rx);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].first_message, None, "說過話就不補送");
}

#[tokio::test]
async fn _3815_一直沒按確認_不回_ok_也不送第一句話() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-晚3", json!({"partner_id": PID, "first_message": "幫我看一下"})).await;
    tokio::time::sleep(std::time::Duration::from_millis(900)).await;
    wait_until(|| p.env.asked.lock().unwrap().len() >= 2).await;
    assert!(results(&p.h).iter().all(|x| x["status"] == "unconfirmed"));
    assert!(drain(&mut p.rx).is_empty());
}

#[tokio::test]
async fn _3815_沒有預留對話編號_照舊請使用者自己送_不盯() {
    let mut p = lharness(false).await;
    launch(&mut p, "T-晚4", json!({"partner_id": PID, "first_message": "幫我看一下"})).await;
    assert_eq!(results(&p.h).last().unwrap()["detail"], json!("已停止等待，視窗仍開著；第一句話還沒送出，開好後請自己送"));
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    assert!(p.env.asked.lock().unwrap().is_empty(), "認不出是哪段對話就不盯");
    assert!(drain(&mut p.rx).is_empty());
    assert!(results(&p.h).iter().all(|x| x["status"] == "unconfirmed"));
}

#[test]
fn _3815_守門_正式環境用對話編號找視窗_看有沒有對話紀錄判斷說過話() {
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs"));
    let imp = &src[src.find("impl LaunchEnv for SystemEnv").unwrap()..];
    assert!(imp.contains("late::system_late_window(session)"), "SystemEnv 要接上晚開好的偵測");
    let late = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher/late.rs"));
    let body = late.split("fn system_late_window(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("f.sid.as_deref() == Some(session)"), "只認預留的那段對話：{body}");
    assert!(body.contains("live_claude_sessions(") && !body.contains("all_session_files("), "只認還活著的視窗，關掉留下的殘檔不算：{body}");
    assert!(body.contains("has_transcript("), "說過話看對話紀錄：{body}");
}

#[tokio::test]
async fn _3815_補送帶夥伴代號_同名已另開一扇_第一句話送到預留的那扇() {
    let mut h = harness(&[("T-乙", "idle"), ("T-乙", "idle")]).await;
    let id_of = |h: &H, pid: u32| h.core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.clone()).expect("名單上有這個視窗、而且有代號");
    let late = id_of(&h, 5001);
    let ev = Launched { id: uid(9), requested_by: "PC1".into(), name: "T-乙".into(), first_message: Some("幫我看一下".into()), partner_id: Some(late.to_string()) };
    h.core.on_launched(ev, T0).await;
    let p = h.core.pending.iter().find(|p| p.id == uid(9)).expect("第一句話已轉交");
    assert_eq!(p.target_id.as_ref(), Some(&late), "要送到預留代號那扇，不是同名排第一的那扇");
}

#[tokio::test]
async fn _3816_晚按確認才開好_先前被擋過_寫一次_放棄等待時不寫() {
    let mut p = lharness(true).await;
    p.l.hold_same_name_for_test(&json!({"id": uid(9), "name": "T-晚3"}));
    launch(&mut p, "T-晚3", json!({"partner_id": PID})).await;
    const REOPEN: &str = "[自驗 #3816] 關掉第一個再開同名（應開得起來） 過";
    assert_eq!(p.h.core.log.count(REOPEN), 0, "放棄等待、還沒按確認：不寫");
    assert!(p.l.held_for_test(), "名字還留著");
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&p.h).last().unwrap()["status"] == "ok").await;
    assert_eq!(results(&p.h).last().unwrap()["status"], "ok");
    wait_until(|| p.h.core.log.count(REOPEN) == 1).await;
    assert!(!p.l.held_for_test());
}

#[tokio::test]
async fn _3816_被擋之前啟動的第一個晚按確認開好_不寫_之後真的重開成功才寫() {
    const REOPEN: &str = "[自驗 #3816] 關掉第一個再開同名（應開得起來） 過";
    let mut p = lharness(true).await;
    launch(&mut p, "T-晚4", json!({"partner_id": PID})).await;
    p.l.hold_same_name_for_test(&json!({"id": uid(9), "name": "T-晚4"}));
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    wait_until(|| results(&p.h).last().unwrap()["status"] == "ok").await;
    assert_eq!(results(&p.h).last().unwrap()["status"], "ok", "第一個晚按確認開好了");
    assert_eq!(p.h.core.log.count(REOPEN), 0, "第一個是被擋之前啟動的，不是關掉重開，不能寫過");
    assert!(p.l.held_for_test(), "名字還留著");
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(2, "T-晚4", &cwd, json!({"partner_id": "p_b1b2c3d4e5f60718293a"})));
    p.h.core.pull("bell", T0).await;
    wait_until(|| p.h.core.log.count(REOPEN) == 1).await;
    assert!(!p.l.held_for_test());
}
