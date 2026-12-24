use super::*;
use crate::bridge::rooms::CARD_HINT_HEAD;

#[tokio::test]
async fn _7497_卡片說明裡的指令寫這台_asn_cli_的完整路徑_跟要看更多同一支() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&h, vec![rmsg(3, json!({"relation": "other", "from_ask_cards": 7, "from_exec_cards": 2, "forMe": {"T-視窗甲": true}}))]);
    h.core.pull("test", T0).await;
    let text = fwd(&h.said()).remove(0).2;
    let hint = text.lines().find(|l| l.starts_with(CARD_HINT_HEAD)).expect("有卡片說明");
    for cmd in ["card-use --room R1 --seq 3 --kind ask", "card-request --room R1 --seq 3 ", "confirm-request --room R1 "] {
        assert!(hint.contains(&format!("`/x/asn-cli room {cmd}")), "{cmd}：{hint}");
    }
    assert!(!hint.contains("`asn "), "asn 這支不一定有、在 PowerShell 也看不到結果：{hint}");
    assert!(text.contains("要看更多：/x/asn-cli room --room-read R1"), "{text}");
}
