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

fn asked(seq: u64, extra: Value) -> Value {
    let mut m = rmsg(seq, json!({"relation": "other", "from_ask_cards": 7, "from_exec_cards": 2, "body": "【已送出執行卡 #3a662400】請 T-視窗甲 做「存成 Excel」", "forMe": {"T-視窗甲": true}}));
    for (k, v) in extra.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}

#[tokio::test]
async fn _7539_對方送出執行卡的那一則_說明叫夥伴直接做_扣原本那一則_不再請一次() {
    let sent = |status: &str| json!({"card_request": {"id": "3a662400-0e32-490d-ae4d-0867a6161fb8", "short": "3a662400", "seq": 2, "status": status}});
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&h, vec![asked(4, sent("submitted")), asked(5, sent("pending")), asked(6, json!({})), asked(7, json!({"card_request": {"short": "3a662400\n", "seq": 2, "status": "submitted"}}))]);
    h.core.pull("test", T0).await;
    let hints: Vec<String> = fwd(&h.said()).iter().map(|f| f.2.lines().find(|l| l.starts_with(CARD_HINT_HEAD)).expect("有卡片說明").to_string()).collect();
    assert_eq!(hints.len(), 4);
    let go = &hints[0];
    assert!(go.contains("執行卡 #3a662400") && go.contains("不要再請他送一次") && go.contains("這一則不用扣詢問卡"), "{go}");
    assert!(go.contains("`/x/asn-cli room card-use --room R1 --seq 2 --kind exec`"), "{go}");
    assert!(!go.contains("card-request") && !go.contains("--kind ask") && !go.contains("--seq 4"), "{go}");
    assert!(go.contains("憑證、主人的私人資料") && go.contains("沒把握就先問主人") && go.contains("confirm-request --room R1"), "{go}");
    for (i, plain) in hints[1..].iter().enumerate() {
        assert!(plain.contains(&format!("card-request --room R1 --seq {} ", i + 5)) && plain.contains("--kind ask"), "還沒送出、或別人打一樣的字，照一般提問：{plain}");
    }
}
