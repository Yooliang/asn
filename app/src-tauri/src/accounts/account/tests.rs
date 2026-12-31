#[test]
fn _2204_綁定成功但重啟失敗_仍回_created_並附白話提示() {
    use super::{with_restart_result, BindOutcome, BIND_RESTART_FAILED_TEXT};
    let mk = |s: &'static str| BindOutcome { state: s, note: "n".into(), restart_failed: None };
    let out = with_restart_result(mk("created"), Err("原始錯誤".into()));
    assert_eq!(out.state, "created", "綁定結果不能被吃掉");
    assert_eq!(out.restart_failed.as_deref(), Some(BIND_RESTART_FAILED_TEXT));
    assert!(!BIND_RESTART_FAILED_TEXT.contains("原始錯誤"));
    assert_eq!(with_restart_result(mk("created"), Ok(())).restart_failed, None, "重啟成功不帶提示");
    assert_eq!(with_restart_result(mk("bound"), Err("x".into())).restart_failed, None, "沒要重啟的不帶提示");
    let j = serde_json::to_value(with_restart_result(mk("created"), Err("x".into()))).unwrap();
    assert_eq!(j["state"], "created");
    assert!(j["restart_failed"].is_string());
    assert!(serde_json::to_value(mk("bound")).unwrap().get("restart_failed").is_none(), "平常不出現這個欄位");
}

#[test]
fn 安裝請求的本文_install_照舊_relogin_多帶_mode_不認得的不送() {
    use super::setup_request_body;
    assert_eq!(setup_request_body("PC", None), Ok(serde_json::json!({ "node": "PC" })));
    assert_eq!(setup_request_body("PC", Some("install")), Ok(serde_json::json!({ "node": "PC" })));
    assert_eq!(setup_request_body("PC", Some("relogin")), Ok(serde_json::json!({ "node": "PC", "mode": "relogin" })));
    for bad in ["", "update", "RELOGIN"] {
        assert_eq!(setup_request_body("PC", Some(bad)), Err("setup:bad_request".to_string()), "{bad}");
    }
}

#[test]
fn _6602_開登入視窗的請求本文_帶_pi_和模式() {
    assert_eq!(super::setup_request_body("PC", Some("login_window")), Ok(serde_json::json!({ "node": "PC", "kind": "pi", "mode": "login_window" })));
}

use super::*;

#[test]
fn 換帳號自動選_後台沒帶回就回錯_不猜() {
    assert_eq!(other_account_auto_of(&serde_json::json!({ "ai_wake_limit": 20, "other_account_auto": false })), Ok(false));
    assert_eq!(other_account_auto_of(&serde_json::json!({ "other_account_auto": true })), Ok(true));
    for v in [serde_json::json!({ "ai_wake_limit": 20 }), serde_json::json!({ "other_account_auto": "true" })] {
        assert!(other_account_auto_of(&v).is_err(), "{v}");
    }
}

#[test]
fn notice_prefs_without_items_is_an_error_not_an_empty_list() {
    let items = serde_json::json!([{ "topic": "quota", "level": "page" }]);
    assert_eq!(notice_items_of(&serde_json::json!({ "items": items })), Ok(items.clone()));
    for v in [serde_json::json!({}), serde_json::json!({ "items": null }), serde_json::json!({ "items": "x" })] {
        assert!(notice_items_of(&v).is_err(), "{v}");
    }
}

#[test]
fn notice_prefs_missing_account_does_not_talk_about_a_device() {
    let fail = |code: &str| notice_fail_of(CallErr { code: code.into(), text: error_text(code) });
    assert!(fail("not_found").contains("還沒有接上任何電腦"));
    assert_eq!(fail("unauthorized"), error_text("unauthorized"));
}

#[test]
fn 守門_手機替電腦登入_那台要是這支手機確認過指紋的才取代碼() {
    let src = include_str!("../account.rs").replace("\r\n", "\n");
    let body = src.split(concat!("pub async fn setup_device_", "fetch(")).nth(1).unwrap().split("\n}\n").next().unwrap();
    let (known, filter, untrusted, open) = (body.find("live::known(").unwrap(), body.find("confirmed_at.is_some()").expect("要確認過指紋"), body.find("\"untrusted\"").unwrap(), body.find("pending.open(").unwrap());
    assert!(known < filter && filter < untrusted && untrusted < open, "沒確認過就回 untrusted，不開封");
    let (url_ok, bad_url, ready) = (body.find("device_relay::url_ok(").expect("交給畫面前要再驗網址"), body.find("\"bad_url\"").unwrap(), body.find("\"state\": \"ready\"").unwrap());
    assert!(open < url_ok && url_ok < bad_url && bad_url < ready, "先驗網址，不合格就回 bad_url，才輪到 ready");
}

#[test]
fn 帳號名稱驗證() {
    assert_eq!(clean_account_name("  擁有者 ").unwrap(), "擁有者");
    assert!(clean_account_name("").is_err() && clean_account_name("   ").is_err());
    for blank in ["\u{200b}\u{200b}", "\u{3164}", "\u{2800}", "\u{200d}", "\u{ad}", "\u{202e}", " \u{feff} ", "\u{206a}", "\u{301}", "\u{e0100}"] {
        assert_eq!(clean_account_name(blank).unwrap_err(), "名字不能是空的", "{blank:?}");
    }
    assert_eq!(clean_account_name("王小明\u{202e}abc").unwrap(), "王小明abc");
    for same in ["👨\u{200d}👩\u{200d}👧", "❤\u{fe0f}", "مرحبا", "王"] {
        assert_eq!(clean_account_name(same).unwrap(), same);
    }
    assert!(clean_account_name(&"字".repeat(40)).is_ok());
    assert!(clean_account_name(&"字".repeat(41)).is_err());
    assert!(clean_account_name("a\nb").is_err());
}

#[test]
fn 設備設定驗證() {
    let ok = json!({ "order": ["a1", "b-2"], "shown": ["c_3"], "removed": [], "rev": 1761350000000i64, "extra": 1 });
    assert_eq!(clean_device_prefs(&ok).unwrap(), json!({ "order": ["a1", "b-2"], "shown": ["c_3"], "removed": [], "rev": 1761350000000i64 }));
    let base = |f: &dyn Fn(&mut Value)| { let mut v = ok.clone(); f(&mut v); v };
    assert!(clean_device_prefs(&base(&|v| v["order"] = json!("a"))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["shown"] = json!([1]))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["removed"] = json!(["a b"]))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["order"] = json!(["a", "a"]))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["order"] = json!(["x".repeat(33)]))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["order"] = json!((0..201).map(|i| format!("n{i}")).collect::<Vec<_>>()))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["rev"] = json!(-1))).is_err());
    assert!(clean_device_prefs(&base(&|v| v["rev"] = json!("1"))).is_err());
    assert!(clean_device_prefs(&base(&|v| { v.as_object_mut().unwrap().remove("rev"); })).is_err());
}

#[test]
fn 對話釘選驗證() {
    let ok = json!({ "pins": [{ "id": "工作機/財務 助理", "at": 1761350000000i64, "x": 1 }, { "id": "room:群 組", "at": 5 }], "unpinned": [{ "id": "a1/w2", "at": 7 }], "rev": 3, "extra": 1 });
    assert_eq!(
        clean_chat_pins(&ok).unwrap(),
        json!({ "pins": [{ "id": "工作機/財務 助理", "at": 1761350000000i64 }, { "id": "room:群 組", "at": 5 }], "unpinned": [{ "id": "a1/w2", "at": 7 }], "rev": 3 })
    );
    let base = |f: &dyn Fn(&mut Value)| { let mut v = ok.clone(); f(&mut v); v };
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!("a"))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!(["a"]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!([{ "id": "", "at": 1 }]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!([{ "id": "a\nb", "at": 1 }]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!([{ "id": "x".repeat(201), "at": 1 }]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!([{ "id": "a", "at": 0 }]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!([{ "id": "a", "at": "1" }]))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!((0..51).map(|i| json!({ "id": format!("n{i}"), "at": 1 })).collect::<Vec<_>>()))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["pins"] = json!((0..50).map(|i| json!({ "id": format!("n{i}"), "at": 1 })).collect::<Vec<_>>()))).is_ok());
    assert!(clean_chat_pins(&base(&|v| v["unpinned"] = json!((0..201).map(|i| json!({ "id": format!("n{i}"), "at": 1 })).collect::<Vec<_>>()))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["rev"] = json!(-1))).is_err());
    assert!(clean_chat_pins(&base(&|v| v["rev"] = json!("1"))).is_err());
    assert!(clean_chat_pins(&base(&|v| { v.as_object_mut().unwrap().remove("rev"); })).is_err());
}

#[test]
fn 錯誤碼對映成中文() {
    assert!(error_text("tenant_not_yours").contains("舊"));
    assert!(error_text("already_claimed").contains("別的帳號"));
    assert!(error_text("whatever").contains("沒有接受"));
    assert!(error_text("not_found").contains("不在你的帳號") && error_text("asn_offline").contains("沒有開著") && error_text("rate_limited").contains("稍候"));
    assert!(error_text("unauthorized").contains("重新登入"));
}

#[test]
fn 帳號名字取自租戶稱呼() {
    assert_eq!(owner_name_of(&json!({ "tenant": { "owner_name": " 擁有者 " } })).as_deref(), Some("擁有者"));
    assert_eq!(owner_name_of(&json!({ "tenant": { "owner_name": "  " } })), None);
    assert_eq!(owner_name_of(&json!({ "tenant": {} })), None);
    assert_eq!(owner_name_of(&Value::Null), None);
    assert_eq!(owner_name_of(&json!({ "tenant": { "owner_name": "a\nb" } })).as_deref(), Some("ab"), "控制字元去掉");
}

#[test]
fn 電腦數只算電腦() {
    let v = json!([{"id":"H","kind":"claude"},{"id":"w02","kind":"claude"},{"id":"grok","kind":"grok"},{"id":"aegis","kind":"other"},{"id":"t1-ab","kind":"other","created_via":"login-device"}]);
    assert_eq!(computer_count(&v), 3);
    assert_eq!(computer_count(&Value::Null), 0);
}

#[test]
fn 電腦名稱清理() {
    let env = |v: &'static str| move |k: &str| if k == "COMPUTERNAME" { Some(v.to_string()) } else { None };
    assert_eq!(computer_name(env("  H-PC\n")), "H-PC");
    assert_eq!(computer_name(env("")), "我的電腦");
    assert_eq!(computer_name(env("字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字")).chars().count(), 40);
    assert_eq!(computer_name(|k| if k == "HOSTNAME" { Some("linuxbox".into()) } else { None }), "linuxbox");
    assert_eq!(computer_name(|k| (k == "HOSTNAME").then(|| "linuxbox.lan".into())), "linuxbox");
    for none in ["localhost", "localhost.localdomain", ""] {
        assert_eq!(computer_name(|k| (k == "HOSTNAME").then(|| none.into())), computer_name(|_| None), "{none}");
    }
}

#[test]
fn 裝置識別第一次建立之後沿用() {
    let d = tempfile::tempdir().unwrap();
    let a = load_or_create_device_id(d.path()).unwrap();
    assert!(a.len() >= 16);
    assert_eq!(load_or_create_device_id(d.path()).unwrap(), a);
    std::fs::write(d.path().join("device_id"), "bad id!").unwrap();
    let b = load_or_create_device_id(d.path()).unwrap();
    assert_ne!(b, "bad id!");
}

#[test]
fn 金鑰檔_格式沿用_讀回一致_並寫節點代號() {
    let d = tempfile::tempdir().unwrap();
    write_node_files(d.path(), "t5-ab12cd34", "KEY-value_1", |_| true).unwrap();
    assert_eq!(crate::secret_file::stored_node_key(d.path(), "t5-ab12cd34"), "KEY-value_1");
    assert_eq!(std::fs::read_to_string(d.path().join("node")).unwrap(), "t5-ab12cd34");
    assert_eq!(identity::machine_node(d.path(), None, |_| false).unwrap(), "t5-ab12cd34");
    assert_eq!(identity::read_key(d.path(), "t5-ab12cd34", None).unwrap(), "KEY-value_1");
}

#[test]
fn 金鑰檔_限縮權限失敗就不留金鑰() {
    let d = tempfile::tempdir().unwrap();
    let e = write_node_files_with(d.path(), "t5-ab12cd34", "SECRETKEY", |_| false, None).unwrap_err();
    assert!(e.contains("只有你能讀"));
    assert!(!d.path().join("t5-ab12cd34.key").exists());
    assert!(!d.path().join("node").exists());
    let seen = std::cell::Cell::new(usize::MAX);
    write_node_files_with(d.path(), "t5-ab12cd34", "SECRETKEY", |p| { seen.set(std::fs::metadata(p).unwrap().len() as usize); true }, None).unwrap();
    assert_eq!(seen.get(), 0);
}

#[test]
fn 金鑰檔_不合格的代號或空金鑰不寫() {
    let d = tempfile::tempdir().unwrap();
    assert!(write_node_files(d.path(), "../evil", "K", |_| true).is_err());
    assert!(write_node_files(d.path(), "ok", "  ", |_| true).is_err());
    assert!(std::fs::read_dir(d.path()).unwrap().next().is_none());
}

#[test]
fn 沒登入就停在登入畫面_有沒有金鑰都一樣() {
    for (has_node, signed_in, want) in [(false, false, true), (false, true, true), (true, false, true), (true, true, false)] {
        assert_eq!(needs_login(has_node, signed_in), want, "{has_node} {signed_in}");
    }
}

#[test]
fn 以前按過暫時不登入的電腦_開起來記號就清掉_只有截圖模式認得() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("login_skipped");
    assert!(!shot_without_login(d.path(), true));
    std::fs::write(&f, "1").unwrap();
    assert!(!shot_without_login(d.path(), false), "平常開啟不認這個記號");
    assert!(shot_without_login(d.path(), true));
    drop_old_skip(d.path(), true);
    assert!(f.exists());
    drop_old_skip(d.path(), false);
    assert!(!f.exists());
    drop_old_skip(d.path(), false);
}

#[test]
fn 綁定結果_成功_已綁_舊租戶沒認領不擋_連不上也不擋_別人的才擋() {
    let ok = claim_outcome(Ok(json!({ "ok": true, "already": false })));
    assert_eq!((ok.state, ok.note.as_str()), ("bound", "已把這台電腦連到你的帳號"));
    assert_eq!(claim_outcome(Ok(json!({ "ok": true, "already": true }))).state, "bound");
    let old = claim_outcome(Err(CallErr { code: "tenant_not_yours".into(), text: error_text("tenant_not_yours") }));
    assert_eq!(old.state, "pending");
    assert!(old.note.contains("尚未綁到你的帳號") && old.note.contains("自動完成"));
    let net = claim_outcome(Err(CallErr { code: String::new(), text: "連不上後台，請檢查網路".into() }));
    assert_eq!((net.state, net.note.as_str()), ("pending", "連不上後台，請檢查網路"));
    assert_eq!(claim_outcome(Err(CallErr { code: "already_claimed".into(), text: error_text("already_claimed") })).state, "other_account");
}

#[test]
fn 名下節點比對() {
    let nodes = json!([{ "id": "H" }, { "id": "t5-x" }]);
    assert!(node_in_list(&nodes, "H") && !node_in_list(&nodes, "W") && !node_in_list(&Value::Null, "H"));
}

#[test]
fn 帳號層設定讀回來_連同是哪個帳號的() {
    assert_eq!(setting_view(&json!({ "pins": { "rev": 1 }, "owner": "u1", "x": 1 }), "pins"), json!({ "pins": { "rev": 1 }, "owner": "u1" }));
    assert_eq!(setting_view(&json!({}), "pins"), json!({ "pins": null, "owner": null }));
}
