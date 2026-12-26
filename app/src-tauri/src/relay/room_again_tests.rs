use super::tests::{client_id_of, flaky_server, FAST_RETRY};
use super::*;

#[tokio::test]
async fn 群組發言_帶了編號就用同一個編號重試_沒帶照舊只送一次() {
    let mine = "11111111-2222-4333-8444-555555555555";
    for (body, times) in [(json!({"room": "g", "body": "y", "client_id": mine}), 2), (json!({"room": "g", "body": "y"}), 1)] {
        let (port, seen) = flaky_server(Some(503));
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("room_post", Some(body.clone())).await.is_ok(), times == 2, "{body}");
        let g = seen.lock().unwrap();
        assert_eq!(g.len(), times);
        assert!(g.iter().all(|q| client_id_of(q).as_deref() == body["client_id"].as_str()));
    }
}
