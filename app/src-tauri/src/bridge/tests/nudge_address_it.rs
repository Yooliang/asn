use super::*;

#[tokio::test]
async fn _7550_提醒回信時寫出位址與指令_本人的信用本人代號() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for (n, from, to) in [(1, "u:0123456789ab", "u:0123456789ab"), (2, "W-政策", "W/W-政策")] {
        h.forward(mail(n, json!({"from_agent": from})), T0).await;
        h.core.tick(T0 + 301_000).await;
        let said = h.said();
        let line = said.iter().flat_map(|t| t.lines()).find(|l| l.starts_with("（收發室提醒）") && l.contains(&uid(n))).unwrap_or_else(|| panic!("沒有提醒：{said:?}"));
        assert!(line.contains(&format!("asn_send（to={to}、reply_to={}）", uid(n))), "{line}");
        assert!(line.contains(&format!("asn-cli send --to {to} --reply-to {} --no-reply", uid(n))), "{line}");
    }
}
