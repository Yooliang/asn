//! 無人值守寄信（Linux 收件匣節點）：只有明確啟用才放行，視窗名只取 ASN_INBOX_NAME／節點代號，其餘防護不變
use super::*;
use crate::cli::env::unattended_enabled;

/// 沒有任何 Claude 視窗的無頭環境（行程鏈上沒有 session）；on＝已啟用無人值守
fn headless(url: &str, on: bool, name: Option<&str>) -> Fx {
    let mut f = fx(url, Some("不該被用到"));
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "asn-cli".to_string()))].into_iter().collect()));
    f.env.unattended = on;
    f.env.inbox_name = name.map(String::from);
    f
}

#[test]
fn 啟用條件_要環境變數加收件匣資料夾且不是_windows() {
    for v in ["1", "true", "YES", " on "] {
        assert!(unattended_enabled(Some(v), true, false), "{v}");
    }
    assert!(!unattended_enabled(None, true, false), "沒設環境變數＝預設關閉");
    for v in ["", "0", "false", "off", "2"] {
        assert!(!unattended_enabled(Some(v), true, false), "{v}");
    }
    assert!(!unattended_enabled(Some("1"), false, false), "沒有收件匣資料夾＝不是收件匣節點");
    assert!(!unattended_enabled(Some("1"), true, true), "Windows 一律不放行");
}

#[test]
fn _9040_無人值守看的是這個節點自己的收件匣_別人留在舊位置的不算() {
    let f = headless("http://127.0.0.1:9", false, None);
    std::fs::create_dir_all(f.rh().join("inbox")).unwrap();
    std::fs::write(f.rh().join("old-files-owner"), "Y").unwrap();
    assert!(!f.env.unattended_by(Some("1"), false));
    std::fs::create_dir_all(f.work().join("inbox")).unwrap();
    assert!(f.env.unattended_by(Some("1"), false));
    assert!(!f.env.unattended_by(None, false));
    std::fs::remove_dir(f.rh().join("inbox")).unwrap();
    std::fs::create_dir_all(f.rh().join("ledger")).unwrap();
    std::fs::write(f.rh().join("old-files-owner"), "T").unwrap();
    assert!(f.env.unattended_by(Some("1"), false), "帳本還沒搬過來，不影響收件匣");
}

#[test]
fn 預設關閉_沒有視窗照舊拒絕_不打後端() {
    let b = backend(200);
    let f = headless(&b.url(), false, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 2);
    assert!(err.contains("找不到呼叫者所屬的 Claude 視窗"), "{err}");
    let (c, _, err) = go(&f.env, &["send", "--room", "g1", "--body", "x"], "");
    assert_eq!(c, 2, "{err}");
    assert_eq!(b.count(), 0);
}

#[test]
fn 啟用後_寄信與群組發言用收件匣名_沒設名字就用節點代號() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, out, err) = go(&f.env, &["send", "--to", "PC1", "--body", "早安", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.starts_with(&format!("sent id={NEW_ID} to=PC1 from=T/T-收件匣")), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-收件匣");
    let (c, out, err) = go(&f.env, &["send", "--room", "g1", "--body", "大家好"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("posted room=g1") && out.contains("from=T/T-收件匣"), "{out}");
    assert_eq!(b.of("room_post")[0].json()["from_agent"], "T-收件匣");
    let d = headless(&b.url(), true, None);
    assert_eq!(go(&d.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[1].json()["from_agent"], "T", "沒設 ASN_INBOX_NAME＝節點代號");
}

#[test]
fn 啟用後仍不能自填寄件人_也不開放收信() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--from-agent", "P-主線-3", "--no-reply"], "");
    assert_eq!(c, 1);
    assert!(err.contains("不認得的參數 --from-agent"), "{err}");
    let (c, _, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!(c, 2, "{err}");
    assert!(err.contains("找不到呼叫者所屬的 Claude 視窗"), "{err}");
    assert_eq!(b.count(), 0);
}

#[test]
fn 啟用後也不限寄信次數_私信與群組連寄都送得出去() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    for n in 0..40 {
        assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", &format!("私信{n}"), "--no-reply"], "").0, 0);
        let (c, _, err) = go(&f.env, &["send", "--room", "g1", "--body", &format!("群組{n}")], "");
        assert_eq!(c, 0, "{err}");
    }
    assert_eq!((b.of("send").len(), b.of("room_post").len()), (40, 40));
}

#[test]
fn 啟用後有_claude_視窗時仍以視窗為準() {
    let b = backend(200);
    let mut f = fx(&b.url(), Some("T-視窗甲"));
    f.env.unattended = true;
    f.env.inbox_name = Some("T-收件匣".into());
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-視窗甲");
}

#[test]
fn 啟用後能回報自己的狀態_代號從收件匣讀_沒啟用照舊拒絕() {
    let me = "p_aaaaaaaaaaaaaaaaaaaa";
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "partner_status" => Resp::ok(json!({"partner_id": me, "status_at": null})),
        _ => Resp::json(404, json!({})),
    });
    let off = headless(&b.url(), false, Some("T-收件匣"));
    assert_eq!(go(&off.env, &["status", "收信中"], "").0, 2);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["status", "收信中"], "");
    assert_eq!(c, 2, "還沒有代號就不送");
    assert!(err.contains("認不出是哪一位"), "{err}");
    assert_eq!(b.count(), 0);
    let dir = crate::inbox_mode::inbox_dir(&f.rh());
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join("partner-directory.json"), json!({"version": 1, "partners": {}, "sessions": {}, "workers": [{"engine": "inbox", "worker_id": "asn-inbox", "partner_id": me}]}).to_string()).unwrap();
    for (args, text) in [(["status", "收信中"], "收信中"), (["status", "--clear"], "")] {
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 0, "{err}");
        assert_eq!(b.of("partner_status").last().unwrap().json(), json!({"partner_id": me, "text": text}));
    }
}

#[test]
fn _9236_主人在_asn_改過名字_寄信就用新名字() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("name.json"), r#"{"configured":"T-收件匣","name":"小雨"}"#).unwrap();
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "早安", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[0].json()["from_agent"], "小雨");
}
