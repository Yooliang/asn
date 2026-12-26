use super::*;

fn asn(fr: &FakeRelay, dir: &std::path::Path) -> Relay {
    let r = Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into());
    r.set_owner_dir(dir.to_path_buf());
    r
}

fn later() -> u64 {
    crate::heartbeat::now_ms() + 400_000
}

#[tokio::test]
async fn 代收的信存不下來_不跟後台說收到了_能存了再收一次() {
    let (fr, d) = (FakeRelay::start(), tempfile::tempdir().unwrap());
    fr.put(mail(1, json!({"to_agent": "T-ASN"})));
    let blocked = d.path().join("window-spool.json");
    std::fs::create_dir(&blocked).unwrap();
    let relay = asn(&fr, d.path());
    assert_eq!(relay.fallback_tick(later(), 300_000).await.unwrap(), 0);
    assert!(fr.acked().is_empty(), "沒存成就不能確認，不然 ASN 一關這封就不見");
    assert_eq!(relay.spool_len(), 0);
    std::fs::remove_dir(&blocked).unwrap();
    assert_eq!(relay.fallback_tick(later(), 300_000).await.unwrap(), 1);
    assert_eq!(fr.acked(), vec![uid(1)]);
    assert_eq!(asn(&fr, d.path()).spool_len(), 1, "ASN 重開讀得回來");
}

#[tokio::test]
async fn 代收區滿了_多的留在後台_原本代收的一封都不丟() {
    let (fr, d) = (FakeRelay::start(), tempfile::tempdir().unwrap());
    let old: Vec<Value> = (1000..1499).map(|n| mail(n, json!({"to_agent": "T-ASN"}))).collect();
    std::fs::write(d.path().join("window-spool.json"), serde_json::to_string(&old).unwrap()).unwrap();
    fr.put(mail(1, json!({"to_agent": "T-ASN"})));
    fr.put(mail(2, json!({"to_agent": "T-ASN"})));
    let relay = asn(&fr, d.path());
    assert_eq!(relay.fallback_tick(later(), 300_000).await.unwrap(), 1);
    assert_eq!(fr.acked(), vec![uid(1)], "放不下的那封不確認，畫面回來再從後台收");
    assert_eq!(relay.spool_len(), 500);
    relay.ack(&[uid(1000)]).await.unwrap();
    assert_eq!(relay.fallback_tick(crate::heartbeat::now_ms() + 400_000, 300_000).await.unwrap(), 1);
    assert_eq!(fr.acked(), vec![uid(1), uid(2)]);
    assert_eq!(asn(&fr, d.path()).spool_len(), 500);
}

#[test]
fn 斷電後要還在的兩份_都等寫進硬碟才算數() {
    for (what, src, line) in [
        ("代收的信", include_str!("../../relay/inbox_calls.rs"), "atomic::write(&dir.join(SPOOL_FILE), t.as_bytes(), crate::settings::atomic::QUEUE)"),
        ("重開機後要接回的夥伴", include_str!("../known.rs"), "atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::SETTINGS)"),
    ] {
        assert!(src.contains(line), "{what}");
    }
    let (queue, known) = (crate::settings::atomic::QUEUE, crate::settings::atomic::SETTINGS);
    assert!(queue.fsync && known.fsync);
}
