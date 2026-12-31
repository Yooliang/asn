use super::*;
use crate::cli::caller::explain;

fn says(status: u16, code: &'static str, args: &[&str]) -> (i32, String, String) {
    let b = Fake::start(move |_: &Req, _| Resp::json(status, json!({"error": code})));
    let f = fx(&b.url(), Some("T-甲"));
    go(&f.env, args, "")
}

#[test]
fn 被後台擋下時講得出原因與下一步_代碼留著() {
    let mail = ["send", "--to", "PC1/乙", "--body", "x", "--no-reply"];
    for (status, code, args, raw, words) in [
        (400, "unknown_to_node", &mail[..], "send HTTP 400 unknown_to_node", "找不到這台設備"),
        (409, "not_receivable", &mail[..], "send HTTP 409 not_receivable", "不能收信"),
        (429, "rate_limited", &mail[..], "send HTTP 429 rate_limited", "等一分鐘再試"),
        (401, "unauthorized", &mail[..], "send HTTP 401 unauthorized", "重新登入 ASN"),
        (502, "", &mail[..], "send HTTP 502", "晚點再試"),
        (401, "unauthorized", &["recv", "--once"][..], "收信失敗：inbox HTTP 401 unauthorized", "重新登入 ASN"),
        (401, "unauthorized", &["recv", "--peek"][..], "查詢未讀失敗：inbox_peek HTTP 401 unauthorized", "重新登入 ASN"),
        (401, "unauthorized", &["who"][..], "list HTTP 401 unauthorized", "重新登入 ASN"),
    ] {
        let (c, out, err) = says(status, code, args);
        assert_eq!((c, out.as_str()), (4, ""), "{raw}：{err}");
        assert!(err.contains(&format!("{raw}：")) && err.contains(words), "{raw}：{err}");
    }
    assert!(explain("room_post HTTP 403 not_member".into()).starts_with("room_post HTTP 403 not_member：你不在這個群組"));
}

#[test]
fn _8211_帳號停用時每個指令都說停用_不叫人重新登入() {
    let b = Fake::start(|_: &Req, _| Resp::json(401, json!({"error": "unauthorized", "reason": "unknown", "code": "tenant_inactive"})));
    let f = fx(&b.url(), Some("T-甲"));
    for args in [&["send", "--to", "PC1/乙", "--body", "x", "--no-reply"][..], &["recv", "--once"][..], &["recv", "--peek"][..], &["who"][..], &["room", "--rooms"][..], &["site", "item", "--key", "a", "--section", "todo", "--lane", "next", "--title", "x"][..]] {
        let (c, out, err) = go(&f.env, args, "");
        assert_eq!((c, out.as_str()), (4, ""), "{args:?}：{err}");
        assert!(err.contains(&format!("HTTP 401 tenant_inactive：{}", crate::relay::TENANT_INACTIVE_TEXT)) && !err.contains("重新登入") && !err.contains("移除"), "{args:?}：{err}");
    }
    assert_eq!(crate::cli::upload::explain_upload_error("attach_init HTTP 401 tenant_inactive"), crate::relay::TENANT_INACTIVE_TEXT);
}

#[test]
fn 不認得的代碼照原樣_不亂猜() {
    for e in ["send HTTP 400 bad_request", "send HTTP 404 not_found", "send HTTP 500 internal", "別的錯"] {
        assert_eq!(explain(e.into()), e);
    }
}

#[test]
fn 認不出視窗時_除錯那句照著打就能跑() {
    let mut f = fx("http://127.0.0.1:1", None);
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "asn-cli".to_string()))].into_iter().collect()));
    let (c, _, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!(c, 2);
    assert!(err.contains("/x/asn-cli send --whoami"), "{err}");
}

#[test]
fn 內文檔_開頭的_bom_不寄出去_不是_utf8_說清楚() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-甲"));
    let p = f.home.join("信.txt");
    let send = || go(&f.env, &["send", "--to", "PC1", "--body-file", p.to_str().unwrap(), "--no-reply"], "");
    std::fs::write(&p, "\u{feff}早安\n").unwrap();
    assert_eq!(send().0, 0);
    assert_eq!(b.of("send")[0].json()["body"], "早安");
    std::fs::write(&p, [0xa6, 0xad, 0xa6, 0x77]).unwrap();
    let (c, _, err) = send();
    assert!(c == 1 && err.contains("不是 UTF-8") && err.contains("信.txt"), "{err}");
    std::fs::remove_file(&p).unwrap();
    assert!(send().2.contains("讀不到 --body-file"));
    assert_eq!(b.of("send").len(), 1);
}

#[test]
fn 用量沒存進去不能說成功() {
    let run = |res: Value| {
        let b = Fake::start(move |_: &Req, _| Resp::ok(res.clone()));
        let f = fx(&b.url(), None);
        go(&f.env, &["usage", "report", "--hour", "昨天", "--rounds", "1"], "")
    };
    let (c, out, err) = run(json!({"ok": true, "saved": 0, "dropped": 1, "dropped_reasons": ["bad_hour"]}));
    assert_eq!(c, 1);
    assert!(out.contains("\"saved\":0") && err.contains("有 1 筆沒有存進去") && err.contains("整點"), "{out}{err}");
    let (c, _, err) = run(json!({"ok": true, "saved": 3, "dropped": 2, "dropped_reasons": ["bad_count", "bad_count"]}));
    assert!(c == 0 && err.contains("有 2 筆沒有存進去") && !err.contains("整點"), "{err}");
    let (c, _, err) = run(json!({"ok": true, "saved": 1}));
    assert_eq!((c, err.as_str()), (0, ""));
}

#[test]
fn 收件匣節點也能請主人確認_換頭像照舊要在視窗裡() {
    const CID: &str = "0b9c8f3a-1111-4222-8333-444455556666";
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "財務小組", "last_seq": 6, "mine": [{"member": "T~T-收件匣", "read_seq": 2}]}]})),
        "room_confirm_request" => Resp::ok(json!({"id": CID, "short": "0b9c8f3a", "seq": 7, "status": "pending"})),
        _ => Resp::ok(json!({"status": "pending", "consumed": false})),
    });
    let mut f = fx(&b.url(), None);
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "asn-cli".to_string()))].into_iter().collect()));
    f.env.inbox_name = Some("T-收件匣".into());
    let ask = ["room", "confirm-request", "--room", "財務小組", "--kind", "spend", "--summary", "付款"];
    assert_eq!(go(&f.env, &ask, "").0, 2);
    assert_eq!(b.count(), 0);
    f.env.unattended = true;
    let (c, out, err) = go(&f.env, &ask, "");
    assert!(c == 0 && out.contains(CID), "{err}");
    assert_eq!(b.of("room_confirm_request")[0].json()["as_agent"], "T-收件匣");
    assert_eq!(go(&f.env, &["room", "confirm-status", CID], "").0, 10);
    assert_eq!(b.of("room_confirm_status")[0].json()["as_agent"], "T-收件匣");
    assert_eq!(go(&f.env, &["avatar", "clear"], "").0, 2);
}
