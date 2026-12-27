use super::*;
use serde_json::json;

const N: &str = "abcdef0123456789";

#[test]
fn _7968_同一刻好幾封合成一行_解析數量和名字_認不得的寫法記_log_不猜() {
    let line = |content: &str| json!({"type":"system","subtype":"informational","content":content,"level":"warning"}).to_string();
    let mut p = Parser::new(N);
    for (content, kind, names, more, count) in [
        ("Cross-session messages (2) held by the receiving session (recipient: @小甲). Claude in that session hasn't seen it. The usual cause is that the two sessions are in different permission modes: a terminal session then asks for approval there, but the desktop app and non-interactive sessions can't ask, so there the message expires undelivered unless the modes come to match. A session can also be set to hold every message.", "held", vec!["小甲"], false, 2),
        ("Cross-session messages (2) expired without approval (recipient: @小甲). It was never approved, so it wasn't delivered and nothing is waiting in that session. Claude was told.", "expired", vec!["小甲"], false, 2),
        ("Cross-session messages (3) expired without approval (recipients: @小甲, @小 乙). It was never approved, so it wasn't delivered and nothing is waiting in that session. Claude was told.", "expired", vec!["小甲", "小 乙"], false, 3),
        ("Cross-session messages (12) held by the receiving session (recipients: @視窗甲, @視窗乙, @視窗丙, …). Claude in that session hasn't seen it.", "held", vec!["視窗甲", "視窗乙", "視窗丙"], true, 12),
        ("Cross-session messages (2) denied (recipient: @小甲). x", "denied", vec!["小甲"], false, 2),
        ("Cross-session messages (2) refused (recipients: @小甲, @小乙). x", "refused", vec!["小甲", "小乙"], false, 2),
        ("Cross-session messages (2) released after approval (recipient: @小甲). x", "released", vec!["小甲"], false, 2),
    ] {
        let r = p.feed(&line(content));
        assert_eq!(r.events, vec![WorkerEvent::DeliveryProblems { kind, recipients: names.iter().map(|n| n.to_string()).collect(), more, count }]);
        assert_eq!(r.logs, vec![format!("cross-session {kind} count={count} more={more} recipients={}", names.join(", "))]);
    }
    for content in [
        "Cross-session messages (2) parked somewhere (recipient: @小甲).",
        "Cross-session messages (two) held by the receiving session (recipient: @小甲).",
        "Cross-session messages (1) held by the receiving session (recipients: @小甲, @小乙).",
        "Cross-session messages (3) held by the receiving session (recipients: @小甲, @小乙, @小丙, …).",
        "Cross-session messages (2) held by the receiving session.",
        "Cross-session messages: 2 held by the receiving session (recipient: @小甲).",
        "Cross-session delivery held (recipient: @小甲).",
    ] {
        let r = p.feed(&line(content));
        assert!(r.events.is_empty(), "{content}：{:?}", r.events);
        assert!(r.logs.len() == 1 && r.logs[0].starts_with("cross-session notice unrecognized: Cross-session "), "{content}：{:?}", r.logs);
    }
}
