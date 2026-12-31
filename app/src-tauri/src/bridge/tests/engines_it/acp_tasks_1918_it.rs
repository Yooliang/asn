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
    std::fs::write(file("建置"), "").unwrap();
    until(&mut h, ("busy", Some("背景工作 1 件"))).await;
    std::fs::write(file("打包"), "").unwrap();
    until(&mut h, ("idle", None)).await;
}
