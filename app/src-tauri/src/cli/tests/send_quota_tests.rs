use super::*;

fn backend_quota(q: Option<Value>) -> Fake {
    Fake::start(move |req: &Req, _port: u16| match (req.action().as_str(), &q) {
        ("send", Some(q)) => Resp::ok(json!({"id": NEW_ID, "recipient_quota": q})),
        _ => Resp::ok(json!({"id": NEW_ID})),
    })
}

#[test]
fn 寄信回應說對方額度用完_stderr_提醒信已寄出並寫重置時間_其他狀態與舊後台不印_結束碼仍是_0() {
    let exhausted = json!({"state": "exhausted", "window": "five_hour", "resets_at": "2026-12-19T10:30:00Z", "read_at": "2026-12-19T08:00:00Z"});
    let b = backend_quota(Some(exhausted));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines.len(), 2, "{out}");
    assert!(lines[0].starts_with(&format!("sent id={NEW_ID} to=PC1")), "{out}");
    assert!(lines[1].contains("這封信已寄出，但對方額度可能不夠、已經停止回應") && lines[1].contains("2026/12/19 18:30:00"), "{out}");
    assert!(!err.contains("額度"), "{err}");
    assert_eq!(b.of("send").len(), 1);
    let no_reset = json!({"state": "exhausted", "window": null, "resets_at": null, "read_at": null});
    let b = backend_quota(Some(no_reset));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, _) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0);
    assert!(out.contains("已經停止回應") && !out.contains("重置"), "{out}");
    for q in [Some(json!({"state": "ok"})), Some(json!({"state": "stale"})), Some(json!({"state": "unknown"})), None] {
        let b = backend_quota(q);
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (c, out, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
        assert_eq!(c, 0);
        assert_eq!(out.lines().count(), 1, "{out}");
        assert!(!err.contains("額度"), "{err}");
    }
}
