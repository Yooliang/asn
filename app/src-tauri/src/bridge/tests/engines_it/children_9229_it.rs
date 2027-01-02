use super::*;

const WHO: &str = "小迷";
const STAGES: [&[&str]; 8] = [&[], &["查設定檔"], &["改 README", "查設定檔"], &["改 README", "查設定檔"], &["改 README"], &["改 README"], &[], &[]];

async fn mini(extra: Value) -> EH {
    let mut one = worker(WHO, "acp", json!({ "args": [fake("fake-acp-children.mjs")], "roster_engine": "minimax" }));
    extra.as_object().unwrap().iter().for_each(|(k, v)| one[k] = v.clone());
    eh(Some(json!([one])), &[], "acp", &[]).await
}

async fn shown(h: &mut EH) -> (Option<String>, Vec<String>) {
    h.set.refresh_all().await;
    let Some(w) = h.set.windows().pop() else { return (None, vec![]) };
    let asked = crate::launch::TasksReq { partner_id: crate::bridge::alert_key::test_partner(WHO), window: Some(Ok(w.pid)) };
    let got = crate::launch::tasks::tasks_query(asked).unwrap();
    let mut names: Vec<String> = got["items"].as_array().unwrap().iter().filter_map(|i| i["description"].as_str().map(String::from)).collect();
    names.sort();
    (w.detail, names)
}

impl EH {
    async fn wait_listed(&mut self, want: &(Option<String>, Vec<String>)) {
        let t0 = std::time::Instant::now();
        loop {
            let got = shown(self).await;
            if got == *want {
                return;
            }
            assert!(t0.elapsed() < std::time::Duration::from_secs(20), "要 {want:?}，看到 {got:?}\n{}", self.log_text());
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }
}

#[tokio::test]
async fn _9229_子代理在做的時候_名單寫幾件_工作項目看得到名字_做完就沒有() {
    let dir = tempfile::tempdir().unwrap();
    let gate = dir.path().join("到");
    let mut h = mini(json!({})).await;
    h.put_pull(to_agent(1, WHO, &format!("開兩個 {}", gate.display()))).await;
    for (i, names) in STAGES.iter().enumerate() {
        let want = ((!names.is_empty()).then(|| format!("背景工作 {} 件", names.len())), names.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        h.wait("有變就通知名單，不等下一次巡檢", |h| h.set.windows().pop().is_some_and(|w| w.detail == want.0)).await;
        h.wait_listed(&want).await;
        std::fs::write(format!("{}{i}", gate.display()), "").unwrap();
    }
    h.wait("做完回信", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.bodies(), ["兩個都做完了"]);
}

#[tokio::test]
async fn _9229_子代理做得比沒動靜的上限久_有在做就等它() {
    let mut h = mini(json!({ "turn_timeout_ms": 6000 })).await;
    h.put_pull(to_agent(1, WHO, "做很久")).await;
    h.wait("做完才回", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.bodies()[0], "子代理做完了", "主對話一直沒有動靜，子代理有在做");
}

#[tokio::test]
async fn _9229_兩個子代理有一個讀不到_另一個在做就不中止() {
    let mut h = mini(json!({ "turn_timeout_ms": 6000 })).await;
    h.put_pull(to_agent(1, WHO, "做很久 一個讀不到")).await;
    h.wait("做完才回", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.bodies()[0], "子代理做完了");
}

#[tokio::test]
async fn _9229_子代理也沒動靜_照舊中止() {
    let mut h = mini(json!({ "turn_timeout_ms": 6000 })).await;
    h.put_pull(to_agent(1, WHO, "做很久 不出聲")).await;
    h.wait("中止", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("太久沒有動靜"), "{}", h.bodies()[0]);
}
