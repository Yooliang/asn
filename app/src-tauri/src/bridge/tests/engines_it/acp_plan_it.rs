use super::*;

async fn grok(notify: Value, ask_ms: u64) -> EH {
    eh(Some(json!([worker("小格", "acp", json!({"permissions": {"write": "allow"}, "ask": {"notify": notify, "timeout_ms": ask_ms}}))])), &[], "acp", &[]).await
}

fn answer_to(h: &EH, n: u32) -> Option<String> {
    h.fr.sent().iter().find(|m| m["reply_to"] == uid(n).as_str()).map(|m| m["body"].as_str().unwrap().to_string())
}

async fn still_edits(h: &mut EH, n: u32) {
    h.put_pull(to_agent(n, "小格", "@@EDIT ok.txt")).await;
    h.wait("下一封", |h| answer_to(h, n).is_some()).await;
    let b = answer_to(h, n).unwrap();
    assert!(b.contains("edit:allowed"), "離開規劃模式，改得了檔：{b}");
}

#[tokio::test]
async fn _7970_規劃完請人核准_允許就照做_拒絕就離開規劃_下一封都改得了檔() {
    for (n, (word, outcome)) in [("允許", "plan:approved,edit:allowed"), ("拒絕", "plan:abandoned,edit:denied")].into_iter().enumerate() {
        let mut h = grok(json!(["sender"]), 20_000).await;
        h.put_pull(to_agent(1, "小格", "@@PLAN 一、先寫檔 二、再看一次 Authorization: Bearer abcdef0123456789abcdef\n@@EDIT ok.txt")).await;
        h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
        let asked = h.notices.lock().unwrap()[0].body.clone();
        assert!(asked.contains("照計畫動手") && asked.contains("一、先寫檔 二、再看一次"), "計畫寫在詢問裡：{asked}");
        assert!(asked.contains("［已遮蔽］") && !asked.contains("abcdef0123"), "跟其他詢問一樣先遮過：{asked}");
        let id: String = asked.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
        h.put_pull(mail(2, json!({"to_agent": "小格", "body": format!("{word} {id}"), "expects_reply": true}))).await;
        h.wait("回信", |h| answer_to(h, 1).is_some()).await;
        let b = answer_to(&h, 1).unwrap();
        assert!(b.contains(outcome) && !b.contains("轉交"), "拒絕以後這一輪也不能動手：{b}");
        assert_eq!(b.contains("照計畫動手"), n == 1, "拒絕時寫出哪個動作：{b}");
        still_edits(&mut h, 3).await;
    }
}

#[tokio::test]
async fn _7970_沒人回_沒有人可以問_計畫是空的_都不會停在規劃模式() {
    for (notify, ms, plan) in [(json!(["sender"]), 200, "@@PLAN 做這個"), (json!([]), 20_000, "@@PLAN 做這個"), (json!(["sender"]), 200, "@@PLAN")] {
        let mut h = grok(notify, ms).await;
        h.put_pull(to_agent(1, "小格", plan)).await;
        h.wait("回信", |h| answer_to(h, 1).is_some()).await;
        assert!(answer_to(&h, 1).unwrap().contains("plan:abandoned"));
        still_edits(&mut h, 3).await;
    }
}

#[tokio::test]
async fn _7970_先拒絕_改了計畫再問_這次允許就改得了檔() {
    let mut h = grok(json!(["sender"]), 20_000).await;
    h.put_pull(to_agent(1, "小格", "@@PLAN 第一版\n@@PLAN 第二版\n@@EDIT ok.txt")).await;
    for (n, word) in ["拒絕", "允許"].into_iter().enumerate() {
        h.wait("詢問", |h| h.notices.lock().unwrap().len() > n).await;
        let asked = h.notices.lock().unwrap()[n].body.clone();
        let id: String = asked.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
        h.put_pull(mail(n as u32 + 2, json!({"to_agent": "小格", "body": format!("{word} {id}"), "expects_reply": true}))).await;
    }
    h.wait("回信", |h| answer_to(h, 1).is_some()).await;
    let b = answer_to(&h, 1).unwrap();
    assert!(b.contains("plan:abandoned,plan:approved,edit:allowed"), "{b}");
}
