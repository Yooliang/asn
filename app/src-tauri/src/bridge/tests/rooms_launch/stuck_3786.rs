use super::*;
use crate::launch::stuck_notice::WhereStuck;
use std::collections::VecDeque;

struct PeekEnv {
    base: Arc<FakeEnv>,
    script: Mutex<VecDeque<Option<WhereStuck>>>,
    last: Mutex<Option<WhereStuck>>,
    reads: std::sync::atomic::AtomicUsize,
}

impl PeekEnv {
    fn new(base: Arc<FakeEnv>, script: Vec<Option<WhereStuck>>) -> Arc<PeekEnv> {
        Arc::new(PeekEnv { base, script: Mutex::new(script.into()), last: Mutex::new(None), reads: std::sync::atomic::AtomicUsize::new(0) })
    }
}

impl LaunchEnv for PeekEnv {
    fn config(&self, fresh: bool) -> Result<LaunchConfig, String> {
        self.base.config(fresh)
    }
    fn start(&self, config: &LaunchConfig, profile: &str, title: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
        self.base.start(config, profile, title, cwd, pi_args, model)
    }
    fn screen_code(&self, title: &str) -> Option<&'static str> {
        self.base.screen_code(title)
    }
    fn peek_screen(&self, _title: &str) -> Option<WhereStuck> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut q = self.script.lock().unwrap();
        let mut last = self.last.lock().unwrap();
        if let Some(next) = q.pop_front() {
            *last = next;
        }
        last.clone()
    }
}

fn seen(code: &'static str) -> Option<WhereStuck> {
    Some(WhereStuck { code, excerpt: format!("畫面摘錄 {code}"), why: String::new() })
}

struct PH {
    h: H,
    env: Arc<PeekEnv>,
    rx: UnboundedReceiver<Launched>,
    proj: tempfile::TempDir,
    l: Arc<Launcher>,
}

async fn pharness(script: Vec<Option<WhereStuck>>, appear: bool, timing: (u64, u64, u64)) -> PH {
    pharness_with(script, appear, timing, false).await
}

async fn pharness_with(script: Vec<Option<WhereStuck>>, appear: bool, timing: (u64, u64, u64), extra_profiles: bool) -> PH {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let proj = tempfile::tempdir().unwrap();
    let base = FakeEnv::with(h.sessions.path(), proj.path(), |e| {
        e.appear = appear;
        e.extra_profiles = extra_profiles;
    });
    let env = PeekEnv::new(base, script);
    let relay = Arc::new(Relay::new(h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let sessions = h.sessions.path().to_path_buf();
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(super::super::super::roster::read_sessions(&sessions, |p| p < 90_000, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
    let (l, rx) = Launcher::new_with(relay, h.core.log.clone(), h.work.path().to_path_buf(), env.clone(), names, timing);
    h.core.set_launcher(l.clone());
    PH { h, env, rx, proj, l }
}

async fn ask(p: &mut PH, title: &str, extra: Value) {
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, title, &cwd, extra));
    p.h.core.pull("bell", T0).await;
}

async fn run_one(p: &mut PH, title: &str, extra: Value) -> Vec<Value> {
    ask(p, title, extra).await;
    late_3815::settled(&p.h).await;
    wait_until(|| !p.l.busy()).await;
    results(&p.h)
}

fn codes(r: &[Value]) -> Vec<Option<String>> {
    r.iter().map(|x| x.get("stuck_code").and_then(Value::as_str).map(String::from)).collect()
}

#[tokio::test]
async fn _3786_開窗逾時_讀一次回報代號_代號變了才重報_沒變不重報_放棄時再報一次() {
    let mut p = pharness(vec![seen("trust"), seen("trust"), seen("bypass_warning")], false, (100, 4_000, 20)).await;
    let r = run_one(&mut p, "T-卡1", json!({})).await;
    assert_eq!(codes(&r), vec![Some("trust".into()), Some("bypass_warning".into()), Some("bypass_warning".into())], "{r:?}");
    assert!(r.iter().all(|x| x["status"] == "unconfirmed"));
    assert_eq!(r[0]["detail"], json!(crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("T-卡1"))));
    assert_eq!(r[1]["detail"], json!(crate::launch::stuck_notice::bypass_message(&crate::partner::id::DisplayName::new("T-卡1"))));
    assert!(p.env.reads.load(std::sync::atomic::Ordering::SeqCst) >= 4, "之後每隔一段時間再讀，同代號不重報");
    assert!(p.h.core.log.has("stuck code=trust") && !p.h.core.log.has("畫面摘錄"), "{:?}", p.h.core.log.recent());
    assert!(p.h.core.log.has("stuck code=bypass_warning"));
    assert_eq!(p.h.core.log.count("stuck code=trust"), 1, "代號沒變不重寫 log");
}

#[tokio::test]
async fn _3786_畫面不是每個輪詢都讀_要隔一段時間才再讀一次() {
    let mut p = pharness(vec![seen("trust")], false, (100, 4_000, 20)).await;
    let t0 = std::time::Instant::now();
    run_one(&mut p, "T-節流", json!({})).await;
    let (reads, most) = (p.env.reads.load(std::sync::atomic::Ordering::SeqCst), t0.elapsed().as_millis() as usize / 100 + 1);
    assert!((4..=most).contains(&reads), "輪詢每 20 毫秒一次，讀畫面應該每 100 毫秒才一次（最多 {most} 次），實際 {reads} 次");
}

#[tokio::test]
async fn _3786_代號一直沒變_只回報兩次_第一次與放棄() {
    let mut p = pharness(vec![seen("unknown")], false, (100, 4_000, 20)).await;
    let r = run_one(&mut p, "T-卡2", json!({})).await;
    assert_eq!(codes(&r), vec![Some("unknown".into()), Some("unknown".into())], "{r:?}");
    assert!(p.env.reads.load(std::sync::atomic::Ordering::SeqCst) >= 4);
}

#[tokio::test]
async fn _3786_放棄時的說明以停止等待開頭_有第一句話才補還沒送出() {
    let mut p = pharness(vec![seen("unknown")], false, (100, 2_000, 20)).await;
    let r = run_one(&mut p, "T-卡3", json!({})).await;
    assert_eq!(r.last().unwrap()["detail"], json!("已停止等待，視窗仍開著"), "沒有第一句話就不提第一句話");
    let mut q = pharness(vec![seen("unknown")], false, (100, 2_000, 20)).await;
    let r = run_one(&mut q, "T-卡4", json!({"first_message": "嗨"})).await;
    assert_eq!(r.last().unwrap()["detail"], json!("已停止等待，視窗仍開著；第一句話還沒送出，開好後請自己送"));
    assert_eq!(r.last().unwrap()["status"], "unconfirmed");
    let mut t = pharness(vec![seen("trust")], false, (100, 2_000, 20)).await;
    let r = run_one(&mut t, "T-卡5", json!({"first_message": "嗨"})).await;
    let d = r.last().unwrap()["detail"].as_str().unwrap().to_string();
    assert!(d.starts_with("已停止等待，視窗仍開著；第一句話還沒送出，開好後請自己送。") && d.contains("是否信任這個資料夾"), "{d}");
}

#[tokio::test]
async fn _3786_讀不到_回_read_failed_並把原文寫進_log() {
    let failed = Some(WhereStuck::failed("read_failed", "WezTerm 逾時：三十秒沒有回應"));
    let mut p = pharness(vec![failed], false, (100, 2_000, 20)).await;
    let r = run_one(&mut p, "T-卡6", json!({})).await;
    assert_eq!(codes(&r)[0].as_deref(), Some("read_failed"), "{r:?}");
    assert!(p.h.core.log.has("stuck code=read_failed") && p.h.core.log.has("why=\"WezTerm 逾時：三十秒沒有回應\""), "{:?}", p.h.core.log.recent());
    assert!(!r[0]["detail"].as_str().unwrap().contains("逾時"), "畫面上的說明不放原文");
}

#[tokio::test]
async fn _3786_沒有終端服務_請求體與以前逐位元組相同_不多任何欄位() {
    let mut p = pharness(vec![None], false, (100, 2_000, 20)).await;
    let r = run_one(&mut p, "T-卡7", json!({})).await;
    assert_eq!(r[0], json!({"id": uid(1), "status": "unconfirmed", "detail": crate::bridge::launcher::TRUST_HINT.as_str()}));
    assert_eq!(serde_json::to_string(&r[0]).unwrap(), format!("{{\"id\":\"{}\",\"status\":\"unconfirmed\",\"detail\":{}}}", uid(1), serde_json::to_string(crate::bridge::launcher::TRUST_HINT.as_str()).unwrap()));
    assert!(r.iter().all(|x| x.get("stuck_code").is_none()), "{r:?}");
    assert_eq!(r.last().unwrap()["detail"], json!("已停止等待，視窗仍開著"));
}

#[tokio::test]
async fn _3786_很快出現在名單上_回_ok_不帶代號() {
    let mut p = pharness(vec![seen("trust")], true, (30_000, 60_000, 20)).await;
    let r = run_one(&mut p, "T-快", json!({})).await;
    assert_eq!(r, vec![json!({"id": uid(1), "status": "ok", "detail": "T-快 已開啟"})]);
    assert_eq!(p.env.reads.load(std::sync::atomic::Ordering::SeqCst), 0, "還沒逾時就不讀畫面");
    assert_eq!(p.rx.recv().await.unwrap().name, "T-快");
}

#[tokio::test]
async fn _3786_卡住之後才出現_補_ok_不帶代號() {
    let mut p = pharness(vec![seen("trust")], false, (100, 60_000, 20)).await;
    ask(&mut p, "T-晚", json!({})).await;
    wait_until(|| !results(&p.h).is_empty()).await;
    put_session(p.h.sessions.path(), 6001, "T-晚", "idle", 500);
    late_3815::settled(&p.h).await;
    let r = results(&p.h);
    assert_eq!(r.last().unwrap(), &json!({"id": uid(1), "status": "ok", "detail": "T-晚 已開啟"}));
    assert_eq!(codes(&r)[0].as_deref(), Some("trust"));
    assert!(r.iter().all(|x| x["detail"] != "已停止等待，視窗仍開著"));
}

#[test]
fn _3786_原始碼守門_回報與判斷的檔案沒有任何送字或按鍵的呼叫() {
    for (name, src) in [("stuck.rs", include_str!("../../launcher/stuck.rs")), ("report.rs", include_str!("../../launcher/report.rs"))] {
        for bad in ["send_", "send-text", "type_text", "send_keys", "confirm_send", "answer(", "kill_pane"] {
            assert!(!src.contains(bad), "{name} 含 {bad}");
        }
    }
    let trait_src = crate::settings::src_scan::module_source("bridge/launcher.rs");
    let env_trait = trait_src.split("pub trait LaunchEnv").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(!env_trait.contains("send") && !env_trait.contains("press"), "開窗環境介面沒有任何送字的方法");
}

#[tokio::test]
async fn _3786_說明用的代號就是這次讀到的那個_不被另一份記憶蓋掉() {
    let mut p = pharness(vec![seen("login")], false, (100, 2_000, 20)).await;
    p.env.base.screens.lock().unwrap().push(("T-同1".to_string(), "trust"));
    let r = run_one(&mut p, "T-同1", json!({})).await;
    assert_eq!(codes(&r)[0].as_deref(), Some("login"), "{r:?}");
    assert_eq!(r[0]["detail"], json!(crate::bridge::launcher::TRUST_HINT.as_str()), "讀到的是登入，不能講成信任資料夾：{r:?}");
    assert_eq!(r.last().unwrap()["detail"], json!("已停止等待，視窗仍開著"));
    let mut q = pharness(vec![seen("trust")], false, (100, 2_000, 20)).await;
    q.env.base.screens.lock().unwrap().push(("T-同2".to_string(), "bypass_warning"));
    let r = run_one(&mut q, "T-同2", json!({})).await;
    assert_eq!(r[0]["detail"], json!(crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("T-同2"))), "{r:?}");
    assert!(r.last().unwrap()["detail"].as_str().unwrap().contains("是否信任這個資料夾"), "{r:?}");
}

#[tokio::test]
async fn _3786_只有判不出來的畫面才把摘錄寫進_log() {
    let known = Some(WhereStuck { code: "login", excerpt: "不該進 log 的登入畫面文字".into(), why: String::new() });
    let mut p = pharness(vec![known], false, (100, 2_000, 20)).await;
    let _ = run_one(&mut p, "T-誌1", json!({})).await;
    assert!(p.h.core.log.has("stuck code=login") && !p.h.core.log.has("登入畫面文字") && !p.h.core.log.has("excerpt="), "{:?}", p.h.core.log.recent());
    let mut q = pharness(vec![seen("unknown")], false, (100, 2_000, 20)).await;
    let _ = run_one(&mut q, "T-誌2", json!({})).await;
    assert!(q.h.core.log.has("stuck code=unknown excerpt=\"畫面摘錄 unknown\""), "{:?}", q.h.core.log.recent());
}

#[tokio::test]
async fn _3867_開窗後記下開窗編號_沒進名單就一直記著_進了名單就忘掉() {
    let mut p = pharness(vec![seen("trust")], false, (100, 2_000, 20)).await;
    run_one(&mut p, "T-卡編號", json!({})).await;
    assert_eq!(crate::launch::window_launch::lookup("T-卡編號"), Some(uid(1)), "逾時放棄後視窗還開著，編號還在，才能把框接到那一扇");
    let mut q = pharness(vec![seen("trust")], true, (30_000, 60_000, 20)).await;
    run_one(&mut q, "T-編號快", json!({})).await;
    assert_eq!(crate::launch::window_launch::lookup("T-編號快"), None, "進了名單就有夥伴代號，不再用開窗編號");
}

#[tokio::test]
async fn _3867_不是_claude_視窗_不記開窗編號() {
    let mut p = pharness_with(vec![seen("trust")], false, (100, 2_000, 20), true).await;
    let r = run_one(&mut p, "T-別的引擎", json!({"profile": "pi"})).await;
    assert!(p.env.base.started.lock().unwrap().iter().any(|s| s.0 == "pi"), "前提：pi 視窗真的開了：{r:?}");
    assert_eq!(crate::launch::window_launch::lookup("T-別的引擎"), None);
}

#[tokio::test]
async fn _3867_登入相關頁面的畫面摘錄不進_log_別的認不得畫面照寫() {
    let pick = "Welcome back\n\n Select login method:\n\n ❯ 1. Claude account with subscription\n";
    let url = "Login\n\nBrowser didn't open? Use the URL below to sign in (c to copy)\n\nhttps://claude.ai/oauth/authorize?code=true&client_id=fake-id&state=fake\n\nPaste code here if prompted\n> \n\nesc to go back\n";
    let bad = format!("{url}✘ That doesn't look like the full code.\nCopy all of it, including the # in the middle.\n");
    for (i, text) in [pick.to_string(), url.to_string(), bad].into_iter().enumerate() {
        let mut p = pharness(vec![Some(crate::launch::stuck_notice::where_stuck(&text))], false, (100, 2_000, 20)).await;
        let _ = run_one(&mut p, &format!("T-登{i}"), json!({})).await;
        let recent = format!("{:?}", p.h.core.log.recent());
        assert!(p.h.core.log.has("stuck code="), "{recent}");
        for leaked in ["://", "oauth", "Paste code", "Browser didn", "login method", "full code", "Copy all"] {
            assert!(!recent.contains(leaked), "{leaked}：{recent}");
        }
    }
    let mut q = pharness(vec![Some(crate::launch::stuck_notice::where_stuck("$ cargo build\n   Compiling asn\n"))], false, (100, 2_000, 20)).await;
    let _ = run_one(&mut q, "T-登別", json!({})).await;
    assert!(q.h.core.log.has("excerpt=\"$ cargo build Compiling asn\""), "{:?}", q.h.core.log.recent());
}

#[tokio::test]
async fn _3867_等授權碼的真畫面_只記代號_整份_log_不含網址與授權碼() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/login-code/");
    for (i, name) in ["claude-login-code-go-back", "claude-login-code-cancel", "claude-login-code-bad-code", "claude-login-code-after-menu"].into_iter().enumerate() {
        let text = std::fs::read_to_string(format!("{dir}{name}.txt")).unwrap().replace("\r\n", "\n");
        let mut p = pharness(vec![Some(crate::launch::stuck_notice::where_stuck(&text))], false, (100, 2_000, 20)).await;
        let r = run_one(&mut p, &format!("T-碼{i}"), json!({})).await;
        assert!(p.h.core.log.has("stuck code=login_code") && !p.h.core.log.has("excerpt="), "{name}：{:?}", p.h.core.log.recent());
        let all = format!("{:?}{r:?}", p.h.core.log.recent());
        for leaked in ["://", "oauth", "authorize", "client_id", "state=", "FAKE", "example.test", "response_type", "Paste code", "full code", "Copy all"] {
            assert!(!all.contains(leaked), "{name} 的 log 或回報含 {leaked}：{all}");
        }
    }
}
