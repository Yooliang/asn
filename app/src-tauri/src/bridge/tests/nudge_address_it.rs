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
        assert!(line.contains(&crate::bridge::mail::reply_cmd(to, &uid(n))), "{line}");
    }
}

const ODD: [(&str, &str); 2] = [("W\u{2028}1", "W 1"), (" 小明\t二號\u{200B}【乙】\n第二行 ", "小明 二號【乙】 第二行")];

#[tokio::test]
async fn _8498_提醒回信的名字先清理成一行() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({"from_node": ODD[0].0, "from_agent": ODD[1].0})), T0).await;
    h.core.tick(T0 + 301_000).await;
    let said = h.said();
    let line = said.iter().flat_map(|t| t.lines()).find(|l| l.starts_with("（收發室提醒）")).unwrap_or_else(|| panic!("沒有提醒：{said:?}"));
    let to = format!("{}/{}", ODD[0].1, ODD[1].1);
    assert!(line.contains(&format!("asn_send（to={to}、reply_to={}）", uid(1))) && line.contains(" 寄回結果"), "{line}");
    assert!(line.contains(&crate::bridge::mail::reply_cmd(&to, &uid(1))), "{line}");
    assert!(h.core.log.has(&format!("handed id={} from=W 1/ 小明 二號", uid(1))));
}

#[tokio::test]
async fn _8498_回信沒寄出去的通知名字先清理成一行() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({"from_node": ODD[0].0, "from_agent": ODD[1].0})), T0).await;
    {
        let mut st = h.fr.st.lock().unwrap();
        (st.send_fail_n, st.send_fail_code) = (1, 422);
    }
    h.core.on_worker_line(res(&reply_block("T-乙", "密碼 1234 給你")), T0 + 3_000).await;
    let said = h.said();
    let line = said.iter().flat_map(|t| t.lines()).find(|l| l.contains("你剛才的回信沒有寄出去")).unwrap_or_else(|| panic!("沒有通知：{said:?}"));
    let to = format!("{}/{}", ODD[0].1, ODD[1].1);
    assert!(line.contains(&format!("：收件人 {to}，回的是")) && line.contains(&format!("[RELAY 寄信] to={to} re={} reply=no", uid(1))), "{line}");
}
