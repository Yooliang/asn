use super::*;
use crate::bridge::launcher::Launched;

pub(super) const DAY: u64 = 86_400_000;

pub(super) fn opened(n: u32, line: &str) -> Launched {
    Launched { id: uid(n), requested_by: "PC1".into(), name: "T-乙".into(), first_message: Some(line.into()), partner_id: None }
}

pub(super) fn handed(h: &H, n: u32) -> usize {
    h.said().iter().filter(|s| s.contains(&format!("id={} to=", uid(n)))).count()
}

pub(super) fn on_disk(h: &H) -> bool {
    h.work.path().join("first-lines.json").exists()
}

pub(super) async fn restart(h: &mut H, now: u64) {
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    h.core.refresh_roster(now).await;
}

#[tokio::test]
async fn 收發室正忙著別封_第一句話等它忙完就送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    h.core.on_launched(opened(9, "先讀交接檔"), T0 + 10).await;
    assert_eq!(handed(&h, 9), 0, "這一輪還在送別封");
    worker_ok(&mut h.core, &uid(1), T0 + 20).await;
    h.core.on_worker_line(res("SENT"), T0 + 30).await;
    h.core.pull("test", T0 + 40).await;
    assert_eq!(handed(&h, 9), 1, "{:?}", h.said());
    assert!(h.said().last().unwrap().contains("先讀交接檔"));
}

#[tokio::test]
async fn 轉交到一半重開_第一句話重新送一次_送到就不再送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_launched(opened(9, "先讀交接檔"), T0).await;
    assert_eq!(handed(&h, 9), 1);
    restart(&mut h, T0 + 1000).await;
    h.core.pull("start", T0 + 1000).await;
    assert_eq!(handed(&h, 9), 2, "上次沒送完，重開後再送");
    worker_ok(&mut h.core, &uid(9), T0 + 2000).await;
    assert!(!on_disk(&h), "送到了就不留");
    h.core.pull("test", T0 + 3000).await;
    restart(&mut h, T0 + 4000).await;
    h.core.pull("start", T0 + 4000).await;
    assert_eq!(handed(&h, 9), 2, "送到之後重開不再送");
}

#[tokio::test]
async fn 額度用完時開的夥伴_重開後等額度恢復_第一句話照送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let now = T0 + 400 * DAY;
    h.core.on_launched(opened(9, "先讀交接檔"), now).await;
    h.core.on_worker_line(quota_it::quota_line(now / 1000 + 3 * 3600), now + 1000).await;
    assert_eq!(h.core.pending[0].state, State::Held);
    restart(&mut h, now + 2000).await;
    h.core.pull("start", now + 2000).await;
    assert_eq!(handed(&h, 9), 1, "額度還沒恢復");
    h.core.tick(now + 4 * 3_600_000).await;
    assert_eq!(handed(&h, 9), 2, "{:?}", h.said());
    assert!(h.said().last().unwrap().contains("先讀交接檔"));
}

#[tokio::test]
async fn 等了一天還是送不進去_放棄並告訴開夥伴的那台() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    h.core.on_launched(opened(9, "先讀交接檔"), T0 + 10).await;
    h.core.pull("test", T0 + DAY).await;
    assert!(on_disk(&h));
    h.core.pull("test", T0 + DAY + 1000).await;
    assert!(!on_disk(&h));
    let told: Vec<Value> = h.fr.sent().into_iter().filter(|b| b["to_node"] == "PC1").collect();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0]["body"].as_str().unwrap().contains("請到對話裡再說一次"));
}

#[tokio::test]
async fn 沒有第一句話不留東西_存檔壞掉照常() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_launched(Launched { first_message: None, ..opened(9, "") }, T0).await;
    assert!(!on_disk(&h));
    std::fs::write(h.work.path().join("first-lines.json"), "{壞掉").unwrap();
    restart(&mut h, T0 + 1000).await;
    h.core.pull("start", T0 + 1000).await;
    h.core.pull("test", T0 + 1500).await;
    assert_eq!(h.core.log.count("first-lines.json unreadable"), 1);
    h.core.on_launched(opened(8, "你好"), T0 + 2000).await;
    assert_eq!(handed(&h, 8), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn 存檔只有本人讀得到() {
    use std::os::unix::fs::PermissionsExt;
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_launched(opened(9, "先讀交接檔"), T0).await;
    let m = std::fs::metadata(h.work.path().join("first-lines.json")).unwrap().permissions().mode();
    assert_eq!(m & 0o777, 0o600);
}
