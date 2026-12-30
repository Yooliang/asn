use super::tests::fake_server_with;
use super::*;

const SOON: Duration = Duration::from_secs(5);

fn relay(url: String) -> Relay {
    Relay::new(url, "k".into(), "H".into(), "H-ASN".into())
}

#[tokio::test]
async fn _8683_更新要求第一次沒收到_再給時照做_同一筆只更新一次() {
    let (url, seen) = fake_server_with(200, r#"{"ok":true,"update_requested":true,"update_request":{"id":"17.5","again":true,"taken_sec":60}}"#);
    let r = relay(url);
    assert!(r.report_presence("0.4.20", SOON).await && r.take_update_request());
    assert!(r.report_presence("0.4.20", SOON).await && !r.take_update_request(), "正在更新，不重來、也不回話說已經在更新");
    r.report_unsure_update().await;
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2);
    assert!(s[0].contains(r#""again":true"#));
}

#[tokio::test]
async fn _8683_重開之前交出的更新要求_不再更新_回報請再按一次() {
    let (url, seen) = fake_server_with(200, r#"{"ok":true,"update_requested":true,"update_request":{"id":"18","again":true,"taken_sec":86400}}"#);
    let r = std::sync::Arc::new(relay(url));
    let (r2, seen2) = (r.clone(), seen.clone());
    let every = Duration::from_millis(20);
    let run = tokio::spawn(async move { presence_loop(&r2, "0.4.20", every, every, || async { assert!(!r.take_update_request()) }).await });
    for _ in 0..250 {
        if seen2.lock().unwrap().iter().filter(|x| x.contains("asn_presence")).count() >= 4 {
            break;
        }
        tokio::time::sleep(every).await;
    }
    run.abort();
    let s = seen.lock().unwrap();
    let told: Vec<_> = s.iter().filter(|x| x.contains("asn_update_result")).collect();
    assert_eq!(told.len(), 1);
    assert!(told[0].contains(r#""ok":false"#) && told[0].contains(crate::handed::UNSURE), "{}", told[0]);
}
