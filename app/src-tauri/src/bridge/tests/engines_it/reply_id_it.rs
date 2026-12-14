//! 回信的 client_id 在重投重答時要相同（#2212）。假環境用上層 engines_it 的。
use super::*;

#[tokio::test]
async fn _2212_兩封不同原信各回一則_後台去重也兩封都收下() {
    let mut h = channel_h().await;
    h.fr.st.lock().unwrap().send_dedupe = true;
    for (n, body) in [(1, "@@ECHO_ALL 一"), (2, "@@ECHO_ALL 二")] {
        h.put_pull(to_agent(n, "Gemini", body)).await;
        h.wait("這封做完 ack", move |h| h.fr.acked().contains(&uid(n))).await;
    }
    let sent = h.fr.sent();
    let to: Vec<&str> = sent.iter().filter_map(|s| s["reply_to"].as_str()).collect();
    assert_eq!(to, [uid(1), uid(2)], "同一位夥伴的兩封第一段不能撞號：{sent:?}");
}

#[tokio::test]
async fn _2212_回信後台已存下但還沒_ack_就重開_重投重答_後台只存一筆() {
    let mut h = channel_h().await;
    h.fr.st.lock().unwrap().send_dedupe = true;
    h.put_pull(to_agent(1, "Gemini", "@@ECHO_ALL 一")).await;
    // 只處理到回信寄出，「這一輪做完」那則事件還沒處理程序就沒了
    loop {
        let ev = tokio::time::timeout(std::time::Duration::from_secs(90), h.rx.recv()).await.expect("等不到回信").unwrap();
        let replied = matches!(ev, EngineEvent::Reply { .. });
        h.core.on_engine_event(ev, now()).await;
        if replied {
            break;
        }
    }
    assert_eq!((h.fr.sent().len(), h.fr.acked().len()), (1, 0), "前提：後台已存下、原信還沒 ack");
    h.restart().await;
    h.core.pull("test", now()).await;
    h.wait("重答完 ack", |h| h.fr.acked() == vec![uid(1)]).await;
    let tries = h.fr.st.lock().unwrap().send_attempts.clone();
    assert_eq!(tries.len(), 2, "前提：視窗真的重答、又寄了一次：{tries:?}");
    assert_ne!(tries[0]["body"], tries[1]["body"], "前提：兩次內容不同（重送會加提示）");
    assert_eq!(tries[0]["client_id"], tries[1]["client_id"]);
    assert_eq!(h.fr.sent().len(), 1, "後台只存第一次那封");
}
