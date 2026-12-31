use super::*;

async fn shown(h: &mut EH) -> (Option<String>, Option<String>) {
    h.set.refresh_all().await;
    h.set.windows().pop().map(|w| (w.status, w.detail)).unwrap()
}

async fn until(h: &mut EH, want: (&str, Option<&str>)) {
    let want = (Some(want.0.to_string()), want.1.map(String::from));
    for _ in 0..200 {
        if shown(h).await == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert_eq!(shown(h).await, want);
}

async fn listed(h: &mut EH, want: &[&str]) {
    let mut got = Value::Null;
    for _ in 0..200 {
        h.set.refresh_all().await;
        let window = h.set.windows().pop().map(|w| Ok(w.pid));
        got = crate::launch::tasks::tasks_query(crate::launch::TasksReq { partner_id: crate::bridge::alert_key::test_partner("小格"), window }).unwrap();
        let names: Vec<&str> = got["items"].as_array().unwrap().iter().filter_map(|i| i["description"].as_str()).collect();
        if got["count"] == json!(want.len()) && names == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    panic!("要列出 {want:?}，拿到 {got}");
}

#[tokio::test]
async fn _1918_背景_grok_還有工作在跑_名單寫幾件而且算忙_做完歸零() {
    let dir = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("小格", "acp", json!({ "roster_engine": "grok" }))])), &[], "acp", &[]).await;
    assert_eq!(shown(&mut h).await, (Some("idle".into()), None));
    let file = |what: &str| dir.path().join(what);
    for (n, what) in [(1, "建置"), (2, "打包")] {
        let body = format!("@@BG {what}={}", file(what).display());
        h.put_pull(mail(n, json!({"to_agent": "小格", "from_node": "PC9", "from_agent": "別人", "expects_reply": true, "body": body}))).await;
        until(&mut h, ("busy", Some(&format!("背景工作 {n} 件")))).await;
    }
    listed(&mut h, &["做建置", "做打包"]).await;
    std::fs::write(file("建置"), "").unwrap();
    h.wait("做完一件，不用等下一次巡檢就通知名單", |h| h.set.windows().pop().unwrap().detail.as_deref() == Some("背景工作 1 件")).await;
    listed(&mut h, &["做打包"]).await;
    std::fs::write(file("打包"), "").unwrap();
    until(&mut h, ("idle", None)).await;
    listed(&mut h, &[]).await;
}
