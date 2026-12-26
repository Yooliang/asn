use super::*;

const OLD: &str = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
const NEW: &str = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI";

fn granted_old() -> KnownPeers {
    let mut k = KnownPeers::default();
    k.remember("pc", "工作機", OLD, 1).unwrap();
    k.edit_peer("pc", |p| {
        p.login_ok = true;
        p.paired_at = Some(2);
        p.pick_wrong = 2;
        p.pick_lock_until_ms = Some(u64::MAX);
    });
    k
}

#[test]
fn 帶本人證明的_沒記過就記住並算已確認_但不給代登入() {
    let mut k = KnownPeers::default();
    assert_eq!(k.accept_signed("pc", "工作機", NEW, 5), Accept::Added);
    let p = k.peer("pc").unwrap();
    assert_eq!((p.signed, p.confirmed_at, p.login_ok, p.name.as_str()), (true, Some(5), false, "工作機"));
    assert!(phone_input_allowed(k.peer("pc")));
}

#[test]
fn 帶本人證明的_同一把補上已確認_原本的放行留著_鎖定清掉() {
    let mut k = granted_old();
    assert_eq!(k.accept_signed("pc", "", OLD, 7), Accept::Kept);
    let p = k.peer("pc").unwrap();
    assert_eq!((p.signed, p.confirmed_at, p.login_ok, p.paired_at, p.name.as_str()), (true, Some(7), true, Some(2), "工作機"));
    assert_eq!((p.pick_wrong, p.pick_lock_until_ms), (0, None));
}

#[test]
fn 帶本人證明的_金鑰換了就換掉_用節點代號記的放行全清() {
    let mut k = granted_old();
    assert!(k.mark_blocked("pc", NEW));
    assert_eq!(k.accept_signed("pc", "", NEW, 9), Accept::Replaced);
    let p = k.peer("pc").unwrap();
    assert_eq!((p.sign_pub.as_str(), p.login_ok, p.paired_at, p.confirmed_at, p.name.as_str()), (NEW, false, None, Some(9), "工作機"));
    assert_eq!((p.pick_wrong, p.pick_lock_until_ms, p.blocked_fp.clone()), (0, None, None));
    assert_eq!(k.peers.len(), 1);
}

#[test]
fn 忘記帶本人證明的那台就不再自動認回_沒帶的忘記不留記號() {
    let mut k = KnownPeers::default();
    k.accept_signed("pc", "工作機", OLD, 1);
    k.remember("phone", "手機", OLD, 1).unwrap();
    assert!(k.forget_by_owner("pc") && k.forget_by_owner("phone"));
    assert_eq!(k.no_auto, vec!["pc".to_string()]);
    assert_eq!(k.accept_signed("pc", "工作機", OLD, 2), Accept::Declined);
    assert!(k.peer("pc").is_none() && k.with_signed("pc", OLD, 2).is_none());
    assert_eq!(k.accept_signed("phone", "手機", OLD, 2), Accept::Added);
}

#[test]
fn 公鑰格式不對就什麼都不動_試套用不改到原本那份() {
    let mut k = granted_old();
    let before = k.clone();
    assert_eq!(k.accept_signed("pc", "", "pk", 3), Accept::Declined);
    assert_eq!(k, before);
    let trial = k.with_signed("pc", NEW, 3).unwrap();
    assert_eq!((trial.check("pc", NEW), k.check("pc", NEW)), (Tofu::Same, Tofu::Changed));
}

#[test]
fn 舊檔沒有這兩欄照讀_沒用到時不寫出去() {
    let old = r#"{"peers":[{"node":"pc","name":"工作機","sign_pub":"pk","first_seen_ms":1}]}"#;
    let k: KnownPeers = serde_json::from_str(old).unwrap();
    assert!(!k.peers[0].signed && k.no_auto.is_empty());
    let out = serde_json::to_string(&k).unwrap();
    assert!(!out.contains("\"signed\"") && !out.contains("no_auto"), "{out}");
}

#[test]
fn 寫進檔案_換掉之後讀回來還是新的那把() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(live::trust_signed(dir.path(), "pc", "工作機", OLD, 1).unwrap(), Accept::Added);
    assert_eq!(live::trust_signed(dir.path(), "pc", "", NEW, 2).unwrap(), Accept::Replaced);
    assert_eq!(live::known(dir.path()).unwrap().check("pc", NEW), Tofu::Same);
    assert!(live::forget(dir.path(), "pc").unwrap());
    assert_eq!(live::trust_signed(dir.path(), "pc", "", NEW, 3).unwrap(), Accept::Declined);
}

#[test]
fn _4072_忘記過的按重新記住之後才又自動認回() {
    let dir = tempfile::tempdir().unwrap();
    live::trust_signed(dir.path(), "pc", "工作機", OLD, 1).unwrap();
    live::forget(dir.path(), "pc").unwrap();
    let phone = phone_known_view(&live::known(dir.path()).unwrap());
    assert_eq!((phone["forgotten"][0].as_str(), live::view(dir.path()).unwrap()["forgotten"][0].as_str()), (Some("pc"), Some("pc")));
    assert!(live::allow_again(dir.path(), "pc").unwrap());
    assert!(!live::allow_again(dir.path(), "pc").unwrap(), "第二次沒有東西可改");
    assert_eq!(live::trust_signed(dir.path(), "pc", "工作機", NEW, 2).unwrap(), Accept::Added);
    assert!(live::view(dir.path()).unwrap().get("forgotten").is_none());
}

#[test]
fn _4072_換了公鑰_舊的憑證和答題一起清掉_同一把照留() {
    let dir = tempfile::tempdir().unwrap();
    let node = "pc-4072-drop";
    live::trust_signed(dir.path(), node, "工作機", OLD, 1).unwrap();
    crate::consent::issue(crate::consent::Action::Input, node).unwrap();
    let quiz = crate::known_pick::issue(node, OLD, 0).unwrap();
    live::trust_signed(dir.path(), node, "", OLD, 2).unwrap();
    assert_eq!((crate::consent::pending_for(node), crate::known_pick::node_of(&quiz).is_some()), (1, true));
    live::trust_signed(dir.path(), node, "", NEW, 3).unwrap();
    assert_eq!((crate::consent::pending_for(node), crate::known_pick::node_of(&quiz)), (0, None));
}

#[test]
fn _4072_被擋下的按重新認之後_帶證明的照舊自動認回() {
    let dir = tempfile::tempdir().unwrap();
    live::trust_signed(dir.path(), "pc", "工作機", OLD, 1).unwrap();
    assert!(live::mark_blocked(dir.path(), "pc", NEW).unwrap());
    assert!(live::forget(dir.path(), "pc").unwrap());
    assert_eq!(live::trust_signed(dir.path(), "pc", "工作機", NEW, 2).unwrap(), Accept::Added);
}

#[test]
fn _4072_帶本人證明的_兩份列表都不給指紋() {
    let dir = tempfile::tempdir().unwrap();
    live::trust_signed(dir.path(), "pc", "工作機", OLD, 1).unwrap();
    let k = live::known(dir.path()).unwrap();
    let (phone, desk) = (phone_known_view(&k), live::view(dir.path()).unwrap());
    let fp = fingerprint(OLD);
    for view in [&phone, &desk] {
        assert_eq!(view["peers"][0]["signed"].as_bool(), Some(true));
        assert!(!view.to_string().contains(&fp), "{view}");
    }
}

#[test]
fn _4072_換金鑰那行記錄_只有節點和指紋前八碼() {
    let line = super::signed_peer::replaced_line("pc", NEW);
    let fp = fingerprint(NEW);
    assert!(line.contains("pc") && line.contains(&fp[..8]), "{line}");
    assert!(!line.contains(&fp) && !line.contains(NEW), "{line}");
    let live = crate::settings::src_scan::prod_source(include_str!("../device_id.rs"));
    assert!(live.contains("signed_peer::replaced_line(node, sign_pub)"), "換金鑰要寫進記錄");
}

#[test]
fn 手機要求登入帶不帶本人證明_只認後台明白說是() {
    let ask = |v: serde_json::Value| {
        let mut body = serde_json::json!({ "setup_requested": true, "setup_rid": "R", "setup_payload": "{}", "setup_sig": "S", "setup_p_node": "PH", "setup_p_sign_pub": "K" });
        body["setup_p_signed"] = v;
        crate::relay::setup_ask_of(&body).unwrap().device.unwrap().p_signed
    };
    assert!(ask(serde_json::json!(true)));
    for v in [serde_json::json!(false), serde_json::json!("true"), serde_json::Value::Null] {
        assert!(!ask(v));
    }
}

#[test]
fn 守門_自動認回只有四個收得到後台證明的地方能叫() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let (mut direct, mut by_request, mut again) = (vec![], vec![], vec![]);
    let mut dirs = vec![root.clone()];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                dirs.push(p);
                continue;
            }
            let rel = p.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            if !rel.ends_with(".rs") || rel.ends_with("tests.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            if !text.contains("trust_signed") && !text.contains("allow_again") {
                continue;
            }
            let code = crate::settings::src_scan::prod_source(&text);
            for _ in code.matches("live::allow_again(") {
                again.push(rel.clone());
            }
            if code.contains("live::trust_signed(") {
                direct.push(rel.clone());
            }
            if code.contains("trust_signed_request(") {
                by_request.push(rel);
            }
        }
    }
    direct.sort();
    by_request.sort();
    assert_eq!(direct, vec!["accounts/account/claude_auth.rs", "device/device_id/signed_peer.rs", "lib/view_backend.rs", "view/view_poll.rs"]);
    assert_eq!(by_request, vec!["agent_setup/login_gate.rs", "device/device_id/signed_peer.rs"]);
    again.sort();
    assert_eq!(again, vec!["android/android.rs", "lib/view_backend.rs"], "重新記住只有手機與電腦的設定頁命令能叫");
}

#[test]
fn 守門_電腦版重新記住的命令與允許登入的確認框() {
    let desk = include_str!("../../lib/view_backend.rs").replace("\r\n", "\n");
    let restore = desk.split("fn device_known_restore(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(restore.contains("live::allow_again("), "電腦版重新記住只能從設定頁的命令");
    assert!(desk.contains("ask_login_ok(&handle, &peer.name, &peer.node, &peer.sign_pub, peer.signed)"), "允許登入的確認框要知道這台是不是帶本人證明");
}

#[test]
fn 手機要求登入_簽章驗得過才記() {
    let dir = tempfile::tempdir().unwrap();
    let key = load_or_create(dir.path(), &crate::auth::PlainFile).unwrap();
    let (pk, sig) = (key.public_b64(), key.sign_b64(b"{}"));
    assert_eq!(trust_signed_request(dir.path(), "phone", &pk, "{} ", &sig, 1).unwrap(), Accept::Declined);
    assert!(live::known(dir.path()).unwrap().peer("phone").is_none());
    assert_eq!(trust_signed_request(dir.path(), "phone", &pk, "{}", &sig, 2).unwrap(), Accept::Added);
    assert!(!live::known(dir.path()).unwrap().peer("phone").unwrap().login_ok);
}
