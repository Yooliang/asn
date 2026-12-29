use super::*;
use crate::agent_setup::remote::{REFUSE_NOT_SIGNED_IN, REFUSE_OTHER_ACCOUNT};
use crate::launch::profiles::pi_profile;
use crate::relay::tests::fake_server;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const U1: &str = "11111111-1111-1111-1111-111111111111";
const U2: &str = "22222222-2222-2222-2222-222222222222";

fn token(sub: &str) -> String {
    use base64::Engine as _;
    let e = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s);
    format!("{}.{}.sig", e(r#"{"alg":"ES256"}"#), e(&format!(r#"{{"sub":"{sub}"}}"#)))
}

fn config(with_pi: bool) -> LaunchConfig {
    let mut c = LaunchConfig { profiles: Default::default(), cwd_allow: vec![], max_per_hour: 6 };
    if with_pi {
        c.profiles.insert("pi".into(), pi_profile("/opt/pi"));
    }
    c
}

fn ext() -> ExtState {
    ExtState::Path(PathBuf::from("/x/index.ts"))
}

#[test]
fn _6602_本機_開的是_pi_載入擴充_帶打好登入指令的記號_不帶第一句話() {
    let home = tempfile::tempdir().unwrap();
    let got = Mutex::new(vec![]);
    let out = open_with(&config(true), ext(), home.path(), &|name, command, args, cwd, env| {
        got.lock().unwrap().push((name.to_string(), command.to_string(), args.to_vec(), cwd.to_path_buf(), env.to_vec()));
        Ok(PiOpened { pid: 77, note: Some(super::super::pi_term::PI_TERM_NONE), in_term_service: false })
    })
    .unwrap();
    assert_eq!(out, json!({ "ok": true, "pid": 77, "in_term_service": false, "note": super::super::pi_term::PI_TERM_NONE }));
    let got = got.into_inner().unwrap();
    assert_eq!(got.len(), 1, "只開一扇");
    let (_, command, args, cwd, env) = &got[0];
    assert_eq!(command, "/opt/pi");
    assert_eq!(args, &["-e", "/x/index.ts", "--approve"], "登入指令不能當第一句話帶進去：那會送給模型");
    assert!(env.contains(&("ASN_PI_LOGIN".to_string(), "1".to_string())), "擴充看到它才把登入指令打進輸入列：{env:?}");
    assert_eq!(cwd, &home.path().join("pi-login"));
    assert!(cwd.is_dir());
    assert_eq!(std::fs::read_dir(cwd).unwrap().count(), 0, "用 ASN 自己的空資料夾，裡面沒有別人的專案設定");
}

#[test]
fn _6602_記號和擴充讀的是同一個名字() {
    let src = include_str!("../../../../plugins/pi/index.ts");
    assert!(src.contains(&format!("process.env.{LOGIN_ENV} === '1'")));
    assert!(src.contains("ctx.ui.setEditorText('/login')"));
}

#[test]
fn _6602_沒有_pi_沒有擴充_開不了視窗_都回原因_不當成功() {
    let home = tempfile::tempdir().unwrap();
    let opened = AtomicUsize::new(0);
    let ok = |_: &str, _: &str, _: &[String], _: &Path, _: &[(String, String)]| {
        opened.fetch_add(1, Ordering::SeqCst);
        Ok(PiOpened { pid: 1, note: None, in_term_service: true })
    };
    assert_eq!(open_with(&config(false), ext(), home.path(), &ok).unwrap_err(), super::super::pi_setup::NO_PI_MSG);
    for (reason, told) in [("這台先停用 pi", "這台先停用 pi"), ("", "這個模型目前無法從這裡啟動")] {
        let mut off = config(true);
        let pi = off.profiles.get_mut("pi").unwrap();
        (pi.disabled, pi.disabled_reason) = (true, reason.into());
        assert_eq!(open_with(&off, ext(), home.path(), &ok).unwrap_err(), told, "pi 裝了只是停用，不能說找不到");
    }
    assert_eq!(open_with(&config(true), ExtState::Missing, home.path(), &ok).unwrap_err(), no_ext());
    let file = home.path().join("file");
    std::fs::write(&file, "").unwrap();
    assert_eq!(open_with(&config(true), ext(), &file, &ok).unwrap_err(), no_dir());
    assert_eq!(opened.load(Ordering::SeqCst), 0, "條件不對就不開");
    assert_eq!(open_with(&config(true), ext(), home.path(), &|_, _, _, _, _| Err("桌面沒有人登入".into())).unwrap_err(), "桌面沒有人登入");
}

async fn answered(kind: &str, allowed: bool, tok: Option<&str>, result: Result<Value, String>) -> (usize, Value) {
    let (url, seen) = fake_server(200);
    let relay = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    let runs = Arc::new(AtomicUsize::new(0));
    let r2 = runs.clone();
    let ask = SetupAsk { by: U1.into(), kind: kind.into(), device: None, mode: LOGIN_WINDOW_MODE.into() };
    answer(&relay, &ask, allowed, tok, move || {
        r2.fetch_add(1, Ordering::SeqCst);
        result
    })
    .await;
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1, "一定回報一次，不靜默");
    assert!(seen[0].starts_with("POST /relay?action=asn_setup_result"), "{}", seen[0]);
    (runs.load(Ordering::SeqCst), serde_json::from_str(seen[0].split("\r\n\r\n").nth(1).unwrap()).unwrap())
}

#[tokio::test]
async fn _6602_別台要求_過了把關才開_開成才回報成功() {
    let t = token(U1);
    let (runs, body) = answered("pi", true, Some(&t), Ok(json!({ "ok": true }))).await;
    assert_eq!((runs, body["ok"].clone(), body["detail"].clone()), (1, json!(true), json!(opened())));
}

#[tokio::test]
async fn _6602_別台要求_看開新夥伴的開關_身分檢查不放寬() {
    let (mine, other) = (token(U1), token(U2));
    for (kind, allowed, tok, why) in [
        ("pi", false, Some(mine.as_str()), "這台電腦沒有開啟「允許我的其他設備替你的電腦開新夥伴」"),
        ("pi", true, None, REFUSE_NOT_SIGNED_IN),
        ("pi", true, Some(other.as_str()), REFUSE_OTHER_ACCOUNT),
        ("claude", true, Some(mine.as_str()), REFUSE_BAD_REQUEST),
    ] {
        let (runs, body) = answered(kind, allowed, tok, Ok(json!({}))).await;
        assert_eq!((runs, body["ok"].clone(), body["detail"].clone()), (0, json!(false), json!(why)), "{kind} {allowed}");
    }
}

#[tokio::test]
async fn _6602_別台要求_開不了終端_回白話原因_原文不外送() {
    let t = token(U1);
    let (runs, body) = answered("pi", true, Some(&t), Err("wezterm-gui.exe 錯誤碼 5".into())).await;
    assert_eq!((runs, body["ok"].clone(), body["detail"].clone()), (1, json!(false), json!(crate::relay::login_window_unavailable())));
}

#[test]
fn _6602_開著允許別台開新夥伴而且有_pi_才回報這項能力_只開安裝並登入的開關不算() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(caps(d.path(), || true), None, "沒設過當關");
    crate::agent_setup::switch::set_remote_allowed(d.path(), true).unwrap();
    assert_eq!(caps(d.path(), || true), None, "只開「允許從手機替這台安裝並登入」");
    assert_eq!(caps_real(d.path()), None);
    crate::agent_setup::switch::set_remote_allowed(d.path(), false).unwrap();
    crate::bridge::update_settings(d.path(), |s| s.allow_remote_launch = true).unwrap();
    assert_eq!(caps(d.path(), || true), Some(json!({ "login_window": 1 })));
    assert_eq!(caps(d.path(), || false), None, "沒有 pi");
}

#[test]
fn _6602_接線_請求入口分到這裡_能力有回報_本機指令有註冊() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let i = lib.find("async fn run_remote_setup(").unwrap();
    let body = &lib[i..i + lib[i..].find("\n}\n").unwrap()];
    let (mine, refuse) = (body.find("launch::pi_login::answer(").unwrap(), body.find("ask.mode != \"install\"").unwrap());
    assert!(mine < refuse, "要在「不認得的模式一律拒絕」之前分出去");
    assert!(body[..mine].contains("ask.mode == relay::LOGIN_WINDOW_MODE"));
    assert!(body[..mine].contains("let launch_on = bridge::remote_management_on("));
    assert!(body[mine..mine + 80].contains("answer(&relay, &ask, launch_on, "));
    assert!(!body[..mine].contains("remote_allowed("), "不看安裝並登入的開關");
    assert!(lib.contains("r.set_caps_source(relay::LOGIN_WINDOW_MODE, "));
    assert!(lib[lib.find("generate_handler![").unwrap()..].contains("pi_login_open,"));
}
