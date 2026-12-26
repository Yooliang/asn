use super::*;

fn two_parts() -> String {
    format!("開頭\n{}\n結尾", "字".repeat(25_000))
}

#[tokio::test]
async fn 長回信分兩則_第一則寄不出去先保管_整封算保管中_最後兩則都到() {
    let mut h = rig().await;
    set_fail(&h, 1, 503);
    reply(&mut h, &two_parts(), T0 + 3_000).await;
    assert!(h.core.log.recent().iter().any(|l| l.contains("sent=queued")), "有一則還沒寄出去，不能記成寄好了");
    h.core.tick(T0 + 60_000).await;
    h.core.tick(T0 + 120_000).await;
    let got: Vec<String> = h.fr.sent().iter().map(|m| m["body"].as_str().unwrap().to_string()).collect();
    assert_eq!((got.len(), got.iter().any(|b| b.starts_with("開頭")), got.iter().any(|b| b.ends_with("結尾"))), (2, true, true));
}

#[tokio::test]
async fn 長回信分兩則_後台拒絕第一則_後面不再寄_只說一次沒寄出去() {
    let mut h = rig().await;
    set_fail(&h, 1, 400);
    let before = h.said().len();
    reply(&mut h, &two_parts(), T0 + 3_000).await;
    assert_eq!((attempts(&h).len(), h.fr.sent().len()), (1, 0), "只寄出後半會看不懂");
    assert_eq!(h.said()[before..].iter().filter(|s| s.contains("沒有寄出去")).count(), 1);
}
