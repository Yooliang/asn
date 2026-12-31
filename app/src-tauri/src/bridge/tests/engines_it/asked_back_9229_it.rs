use super::*;

const WHO: &str = "小迷";

async fn mini(who: &str) -> EH {
    eh(Some(json!([worker(who, "acp", json!({ "args": [fake("fake-acp-asks.mjs")], "roster_engine": "minimax" }))])), &[], "acp", &[]).await
}

fn mine(n: u32, body: &str) -> Value {
    mail(n, json!({ "to_agent": WHO, "from_node": "P", "from_agent": "u:3cda66252c34", "trust": "owner", "sender_display": "擁有者", "expects_reply": true, "body": body }))
}

async fn said(h: &mut EH, n: usize, letter: Value) -> String {
    h.put_pull(letter).await;
    h.wait("回信", |h| h.fr.sent().len() == n).await;
    h.bodies()[n - 1].clone()
}

#[tokio::test]
async fn _9229_反問擁有者_寄出能按的選項_按了那一項接著做() {
    let mut h = mini(WHO).await;
    assert_eq!(said(&mut h, 1, mine(1, "ASK single 先說一句")).await, "我看過兩個畫面了。\n\n[ASN_ASK]\n要先修哪一個？\n1. 甲\n2. 乙（比較快）\n[ASN_ASK_END]");
    assert_eq!(said(&mut h, 2, mine(2, "選 2：乙（比較快）")).await, "收到：選 2：乙（比較快）");
}

#[tokio::test]
async fn _9229_複選和一次問兩題_每一題都寄得到_用回信回答() {
    let mut h = mini(WHO).await;
    assert_eq!(said(&mut h, 1, mine(1, "ASK many")).await, "要改哪幾個？（可以選不只一個，回信寫編號或直接打字）\n1. 甲\n2. 乙（比較快）");
    let two = said(&mut h, 2, mine(2, "ASK several")).await;
    assert_eq!(two, "第 1 題：先修哪一個？\n1. 甲\n2. 乙（比較快）\n\n第 2 題：要不要順便測？\n1. 甲\n2. 乙（比較久）\n\n請直接回信，寫每一題選哪一個，或用自己的話回答。");
}

#[tokio::test]
async fn _9229_同一輪先後問兩次_兩題都寄得到() {
    let mut h = mini(WHO).await;
    let got = said(&mut h, 1, mine(1, "ASK single 再問一題")).await;
    assert!(got.starts_with("第 1 題：要先修哪一個？\n") && got.contains("\n\n第 2 題：要改哪幾個？"), "{got}");
}

#[tokio::test]
async fn _9229_舊版只送得出一題的_也寄得回來() {
    let mut h = mini(WHO).await;
    assert_eq!(said(&mut h, 1, mine(1, "ASK old")).await, "[ASN_ASK]\n要哪個？\n1. 甲\n2. 乙\n[ASN_ASK_END]");
}

#[tokio::test]
async fn _9229_別的夥伴交代的_反問寫成一般文字_不帶按鈕標記() {
    let mut h = mini(WHO).await;
    let got = said(&mut h, 1, to_agent(1, WHO, "ASK single")).await;
    assert_eq!(got, "要先修哪一個？\n1. 甲\n2. 乙（比較快）");
    let friend = mail(2, json!({ "to_agent": WHO, "from_node": "P", "from_agent": "u:3cda66252c34", "trust": "member", "expects_reply": true, "body": "ASK single" }));
    assert_eq!(said(&mut h, 2, friend).await, got, "別人本人寫來的也一樣");
}

#[tokio::test]
async fn _9229_回答裡自己也列了一題_只留一個按鈕標記() {
    let mut h = mini(WHO).await;
    let got = said(&mut h, 1, mine(1, "ASK single 自己也列")).await;
    assert_eq!(got, "我看過了。\n\n還要繼續嗎？\n1. 要\n2. 不要\n\n[ASN_ASK]\n要先修哪一個？\n1. 甲\n2. 乙（比較快）\n[ASN_ASK_END]");
}

#[tokio::test]
async fn _9229_群組裡反問_貼回群組_也不帶按鈕標記() {
    let mut h = mini("Gemini").await;
    room_for(&h, vec![(2, "ASK single")]);
    h.core.pull_rooms(now()).await;
    let posted = |h: &EH| h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
    h.wait("貼進群組", |h| posted(h).len() == 1).await;
    assert_eq!(posted(&h), ["要先修哪一個？\n1. 甲\n2. 乙（比較快）"]);
}

#[tokio::test]
async fn _9229_這封問過的_下一封不會再帶一次() {
    let mut h = mini(WHO).await;
    said(&mut h, 1, mine(1, "ASK single")).await;
    assert!(!said(&mut h, 2, mine(2, "做完了嗎")).await.contains("要先修哪一個"));
}

#[tokio::test]
async fn _9229_問到一半壞掉的那一題_不會跟著下一封寄出去() {
    let mut h = mini(WHO).await;
    said(&mut h, 1, mine(1, "ASK single 壞掉")).await;
    assert_eq!(said(&mut h, 2, mine(2, "做完了嗎")).await, "收到：做完了嗎");
}
