use super::*;
use crate::agent_setup::remote::{REFUSE_BAD_REQUEST, REFUSE_NOT_SIGNED_IN, REFUSE_OTHER_ACCOUNT};
use crate::agent_setup::switch::{remote_allowed, set_remote_allowed};
use crate::device_id::{load_or_create, DeviceKey, KnownPeers};
use crate::device_relay::{new_request, MAX_LIFETIME_SECS, NOT_ALLOWED_TEXT};
use crate::relay::DeviceAsk;
use base64::Engine as _;

const NOW: i64 = 1_800_000_000;
const ME: &str = "11111111-1111-1111-1111-111111111111";
const OTHER: &str = "22222222-2222-2222-2222-222222222222";
const VENDORS: [&str; 2] = ["codex", "grok"];

fn token(sub: &str) -> String {
    let e = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s);
    format!("{}.{}.sig", e(r#"{"alg":"ES256"}"#), e(&format!(r#"{{"sub":"{sub}"}}"#)))
}

struct World {
    pc: tempfile::TempDir,
    _ph: tempfile::TempDir,
    phone: DeviceKey,
}

fn world(allowed: bool) -> World {
    let (pc, ph) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let phone = load_or_create(ph.path(), &crate::auth::PlainFile).unwrap();
    let mut known = KnownPeers::default();
    known.remember("PH", "手機", &phone.public_b64(), 1).unwrap();
    known.set_login_ok("PH", allowed, Some(&phone.public_b64()));
    known.save(pc.path()).unwrap();
    World { pc, _ph: ph, phone }
}

fn ask(w: &World, vendor: &str) -> SetupAsk {
    let (pending, payload, sig) = new_request(&w.phone, "PC", "PH", vendor, NOW).unwrap();
    let device = DeviceAsk { rid: pending.req.rid.clone(), payload, sig, p_node: "PH".into(), p_sign_pub: Some(w.phone.public_b64()), p_signed: false };
    SetupAsk { by: ME.into(), kind: vendor.into(), device: Some(device), mode: "install".into() }
}

fn run(w: &World, sub: &str, a: &SetupAsk, now: i64) -> Result<Request, &'static str> {
    admit(w.pc.path(), "PC", Some(&token(sub)), a, now).map_err(|d| d.reply)
}

fn seen(w: &World) -> usize {
    view_seen::SeenIds::load_file(w.pc.path(), LOGIN_SEEN_FILE).unwrap().seen.len()
}

#[test]
fn _7282_安裝開關關著_本人又允許了這支手機_就放行_各家都一樣() {
    for v in VENDORS {
        let w = world(true);
        assert!(!remote_allowed(w.pc.path()), "安裝開關預設關");
        let a = ask(&w, v);
        assert_eq!(run(&w, ME, &a, NOW).unwrap().vendor, v);
        assert_eq!(seen(&w), 1, "{v} 放行前先記下編號");
    }
}

#[test]
fn _7282_別的帳號或沒登入_拒絕_編號不算用掉() {
    for v in VENDORS {
        let w = world(true);
        let a = ask(&w, v);
        assert_eq!(run(&w, OTHER, &a, NOW), Err(REFUSE_OTHER_ACCOUNT));
        assert_eq!(admit(w.pc.path(), "PC", None, &a, NOW).unwrap_err().reply, REFUSE_NOT_SIGNED_IN);
        assert_eq!(run(&w, ME, &SetupAsk { by: "evil".into(), ..a.clone() }, NOW), Err(REFUSE_BAD_REQUEST));
        assert_eq!(seen(&w), 0);
        assert!(run(&w, ME, &a, NOW).is_ok(), "{v} 對照組");
    }
}

#[test]
fn _7282_沒允許這支手機_不認得_金鑰變了_都拒絕_安裝開關開著也一樣() {
    for v in VENDORS {
        let w = world(false);
        set_remote_allowed(w.pc.path(), true).unwrap();
        let a = ask(&w, v);
        assert_eq!(run(&w, ME, &a, NOW), Err(NOT_ALLOWED_TEXT));
        KnownPeers::default().save(w.pc.path()).unwrap();
        assert_eq!(run(&w, ME, &a, NOW), Err(NOT_ALLOWED_TEXT));

        let (w, stranger) = (world(true), world(true));
        let forged = SetupAsk { by: ME.into(), ..ask(&stranger, v) };
        assert_eq!(run(&w, ME, &forged, NOW), Err(NOT_ALLOWED_TEXT));
        assert_eq!(seen(&w), 0, "{v}");
    }
}

#[test]
fn _7282_換了金鑰的手機就算帶本人證明_也要在這台重新允許() {
    for v in VENDORS {
        let (w, renewed) = (world(true), world(true));
        let mut a = ask(&renewed, v);
        a.device.as_mut().unwrap().p_signed = true;
        assert_eq!(run(&w, ME, &a, NOW), Err(NOT_ALLOWED_TEXT));
        let known = KnownPeers::load(w.pc.path()).unwrap();
        let peer = known.peer("PH").unwrap();
        assert!(peer.sign_pub == renewed.phone.public_b64() && !peer.login_ok, "{v}");
    }
}

#[test]
fn _7282_簽章不對_被改過_給別台_換了種類_過期_都拒絕() {
    for (v, other) in [("codex", "grok"), ("grok", "codex")] {
        let w = world(true);
        let good = ask(&w, v);
        let edit = |f: &dyn Fn(&mut DeviceAsk)| {
            let mut a = good.clone();
            f(a.device.as_mut().unwrap());
            run(&w, ME, &a, NOW).unwrap_err()
        };
        let bad_sig = Refuse::BadSignature.text();
        assert_eq!(edit(&|d| d.payload = d.payload.replace("\"PH\"", "\"PX\"")), bad_sig);
        assert_eq!(edit(&|d| d.sig = w.phone.sign_b64(b"x")), bad_sig);
        assert_eq!(edit(&|d| d.rid = "AAAAAAAAAAAAAAAAAAAAAA".into()), BAD_FORMAT);
        assert_eq!(admit(w.pc.path(), "PC2", Some(&token(ME)), &good, NOW).unwrap_err().reply, "這個要求不是給這台電腦的");
        assert_eq!(run(&w, ME, &SetupAsk { kind: other.into(), ..good.clone() }, NOW), Err("要求的登入種類對不上"));
        assert_eq!(run(&w, ME, &SetupAsk { kind: "agy".into(), ..good.clone() }, NOW), Err("不支援的登入種類"));
        assert_eq!(run(&w, ME, &SetupAsk { device: None, ..good.clone() }, NOW), Err(BAD_FORMAT));
        assert_eq!(run(&w, ME, &good, NOW + MAX_LIFETIME_SECS), Err(Refuse::Expired.text()));
        assert_eq!(seen(&w), 0);
        assert!(run(&w, ME, &good, NOW).is_ok(), "{v} 對照組");
    }
}

#[test]
fn _7282_同一筆重送_拒絕_紀錄壞了也不放行() {
    for v in VENDORS {
        let w = world(true);
        let a = ask(&w, v);
        assert!(run(&w, ME, &a, NOW).is_ok());
        assert_eq!(run(&w, ME, &a, NOW + 1), Err(Refuse::Replayed.text()));
        assert!(run(&w, ME, &ask(&w, v), NOW + 1).is_ok(), "{v} 新的一筆照收");
        std::fs::write(w.pc.path().join(LOGIN_SEEN_FILE), "{壞").unwrap();
        assert_eq!(run(&w, ME, &ask(&w, v), NOW + 2), Err(SEEN_UNREADABLE));
    }
}

#[test]
fn _7282_守門_登入走共用的把關_不看安裝開關_安裝照舊要看() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let body = |head: &str| {
        let s = &lib[lib.find(head).unwrap()..];
        s[..s.find("\n}\n").unwrap()].to_string()
    };
    let login = body("async fn run_remote_device_login(");
    let at = |s: &str| login.find(s).unwrap_or_else(|| panic!("找不到 {s}"));
    assert!(!login.contains("remote_allowed"));
    assert!(at("login_gate::admit(") < at("engine_here(") && at("engine_here(") < at("run_device_login("));
    assert!(at("open_setup_progress(") < at("run_device_login("), "看得到進度、能取消才開始");
    assert_eq!(lib.matches("run_remote_device_login(handle, relay, ask)").count(), 1);
    assert!(body("async fn run_remote_relogin(").contains("gate_login("), "Claude 重新登入用同一道本人把關");
    let install = body("async fn run_remote_setup(");
    assert!(install.find("remote_allowed(&app.data_dir)").unwrap() < install.find("start_claude(").unwrap());
}
