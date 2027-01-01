use super::first_line_it::restart;
use super::*;
use crate::bridge::engines::EngineEvent;

const STOPPED: &str = "（自動來回好幾次了，先停在這裡。要繼續請再寄一封。）";

fn said(who: &str, id: &str, text: &str) -> WorkerLine {
    res(&reply_block(who, &format!("[回覆 id={id} → 對方]\n{text}")))
}

fn last_id(h: &H) -> String {
    uid(900 + h.fr.sent().len() as u32)
}

async fn answer(h: &mut H, m: Value, text: &str) -> (String, Value) {
    let (who, id, before) = (m["to_agent"].as_str().unwrap().to_string(), m["id"].as_str().unwrap().to_string(), h.fr.sent().len());
    let now = T0 + before as u64 * 1000;
    h.forward(m, now).await;
    h.core.on_worker_line(said(&who, &id, text), now + 1).await;
    let sent = h.fr.sent();
    assert_eq!((sent.len(), &sent[before]["reply_to"]), (before + 1, &json!(id)), "回答要寄出去一次");
    (sent[before]["body"].as_str().unwrap().to_string(), sent[before]["expects_reply"].clone())
}

fn by_itself(n: u32, reply_to: &str) -> Value {
    mail(n, json!({ "expects_reply": null, "reply_to": reply_to }))
}

fn usual() -> (String, Value) {
    ("好".into(), Value::Null)
}

fn stopped() -> (String, Value) {
    (format!("{STOPPED}\n好"), json!(false))
}

async fn talked(h: &mut H, from: u32, times: u32, more: Value) {
    assert_eq!(answer(h, mail(from, json!({})), "好").await, usual());
    for n in 1..times {
        let mut m = by_itself(from + n, &last_id(h));
        m.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        assert_eq!(answer(h, m, "好").await, usual(), "第 {n} 次");
    }
}

#[tokio::test]
async fn _9446_同一台的兩位夥伴自動一直互寄_會停下來() {
    let mut h = harness(&[("T-乙", "idle"), ("T-甲", "idle")]).await;
    let (mut letter, mut all) = (mail(1, json!({ "from_node": "T", "from_agent": "T-甲" })), vec![]);
    for n in 1..=30 {
        let id = letter["id"].clone();
        let (me, other) = (letter["to_agent"].clone(), letter["from_agent"].clone());
        let (text, expects) = answer(&mut h, letter, "好，做完了").await;
        all.push(text);
        if expects == json!(false) {
            break;
        }
        letter = mail(n, json!({ "id": last_id(&h), "from_node": "T", "from_agent": me, "to_agent": other, "expects_reply": expects, "reply_to": id }));
    }
    assert_eq!(all.len(), 7, "{all:?}");
    assert!(all[..6].iter().all(|t| t == "好，做完了") && all[6].starts_with(STOPPED), "{all:?}");
}

#[tokio::test]
async fn _9446_兩台各一位夥伴自動一直互寄_會停下來_很長的回答也一樣() {
    for text in ["好，做完了".to_string(), "很長".repeat(12_000)] {
        let mut two = [harness(&[("T-乙", "idle")]).await, harness(&[("T-乙", "idle")]).await];
        let mut letters = vec![mail(1, json!({}))];
        let mut rounds = 0;
        while !letters.is_empty() && rounds < 30 {
            let h = &mut two[rounds % 2];
            rounds += 1;
            let before = h.fr.sent().len();
            for m in std::mem::take(&mut letters) {
                let (id, asked) = (m["id"].as_str().unwrap().to_string(), m["expects_reply"] != json!(false));
                h.forward(m, T0 + rounds as u64 * 1000).await;
                if asked {
                    h.core.on_worker_line(said("T-乙", &id, &text), T0 + rounds as u64 * 1000 + 1).await;
                }
            }
            for (k, s) in h.fr.sent().iter().enumerate().skip(before) {
                let mine = uid(901 + k as u32).replacen('0', "a", 1);
                let theirs = s["reply_to"].as_str().unwrap().replacen('a', "0", 1);
                letters.push(mail(1, json!({ "id": mine, "body": s["body"], "expects_reply": s["expects_reply"], "reply_to": theirs })));
            }
        }
        assert_eq!(rounds, 8, "寄出七次，第八次收到的不用回");
    }
}

#[tokio::test]
async fn _9446_停下來以後對方再寄一封_重新算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for from in [1, 11] {
        talked(&mut h, from, 3, json!({})).await;
        let m = by_itself(from + 5, &last_id(&h));
        assert_eq!(answer(&mut h, m, "好").await, stopped());
    }
}

#[tokio::test]
async fn _9446_一直派新工作_對方各自動回一次_不算來回() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for n in 1..=6 {
        assert_eq!(answer(&mut h, by_itself(n, &uid(7000 + n)), "好").await, usual(), "回的是夥伴自己寄出去的信");
    }
}

#[tokio::test]
async fn _9446_人寫的信和寫明要回的信不算() {
    for more in [json!({ "from_agent": "u:0123456789ab" }), json!({ "expects_reply": true })] {
        let mut h = harness(&[("T-乙", "idle")]).await;
        talked(&mut h, 1, 6, more).await;
    }
}

#[tokio::test]
async fn _9446_claude_自動反問的也算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let asks = json!({ "expects_reply": true, "body": "（對方在問）還有別的事要我做嗎？" });
    talked(&mut h, 1, 3, asks.clone()).await;
    let mut m = by_itself(4, &last_id(&h));
    m.as_object_mut().unwrap().extend(asks.as_object().unwrap().clone());
    assert_eq!(answer(&mut h, m, "好").await, stopped());
}

#[tokio::test]
async fn _9446_收發室重開後接著算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    talked(&mut h, 1, 3, json!({})).await;
    restart(&mut h, T0 + 5_000).await;
    h.forward(by_itself(4, &last_id(&h)), T0 + 6_000).await;
    restart(&mut h, T0 + 7_000).await;
    h.core.on_worker_line(said("T-乙", &uid(4), "好"), T0 + 8_000).await;
    let last = h.fr.sent().pop().unwrap();
    assert_eq!((last["body"].as_str().unwrap().to_string(), last["expects_reply"].clone()), stopped());
}

#[tokio::test]
async fn _9446_先存著晚點才寄出去的回答也算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    talked(&mut h, 1, 2, json!({})).await;
    let third = by_itself(3, &last_id(&h));
    h.fr.st.lock().unwrap().send_fail_n = 1;
    h.forward(third, T0 + 3_000).await;
    h.core.on_worker_line(said("T-乙", &uid(3), "好"), T0 + 3_001).await;
    assert_eq!(h.fr.sent().len(), 2, "這次沒寄成");
    h.core.tick(T0 + 400_000).await;
    assert_eq!(h.fr.sent().len(), 3);
    let m = by_itself(4, &last_id(&h));
    h.forward(m, T0 + 401_000).await;
    h.core.on_worker_line(said("T-乙", &uid(4), "好"), T0 + 401_001).await;
    assert_eq!(h.fr.sent()[3]["expects_reply"], false);
}

#[tokio::test]
async fn _9446_停下來那封補一句或後來才做完_也不要對方回_說明只寫一次() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    talked(&mut h, 1, 3, json!({})).await;
    let m = by_itself(4, &last_id(&h));
    assert_eq!(answer(&mut h, m, "好").await, stopped());
    for (at, text) in [(T0 + 4_010, "再補一句"), (T0 + 900_000, "很久以後又補一句")] {
        h.core.tick(at - 1).await;
        h.core.on_worker_line(said("T-乙", &uid(4), text), at).await;
        let last = h.fr.sent().pop().unwrap();
        assert_eq!((&last["body"], &last["expects_reply"]), (&json!(text), &json!(false)));
    }
    talked(&mut h, 11, 3, json!({})).await;
    h.forward(by_itself(14, &last_id(&h)), T0 + 901_000).await;
    h.core.on_engine_event(EngineEvent::Later { from: "T-乙".into(), id: uid(14), text: "好".into() }, T0 + 901_001).await;
    let last = h.fr.sent().pop().unwrap();
    assert_eq!((last["body"].as_str().unwrap().to_string(), last["expects_reply"].clone()), stopped());
}

#[tokio::test]
async fn _9446_記著的來回_只留一天_最多五百筆() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let kept = |h: &H| serde_json::from_slice::<Value>(&std::fs::read(h.work.path().join("pending.json")).unwrap()).unwrap()["talks"].as_object().into_iter().flatten().map(|(_, o)| o.as_object().unwrap().len()).sum::<usize>();
    talked(&mut h, 1, 2, json!({})).await;
    h.forward(mail(3, json!({})), T0 + 5_000).await;
    assert_eq!(kept(&h), 3, "寄出去的兩封，和收到的那封自動回的");
    h.forward(mail(4, json!({})), T0 + 90_000_000).await;
    assert_eq!(kept(&h), 0);
    for n in 0..600 {
        h.core.talk_said("x", &json!({ "id": uid(20_000 + n) }));
    }
    h.forward(mail(5, json!({})), T0 + 90_001_000).await;
    assert_eq!(kept(&h), 500);
}

#[test]
fn _9446_說明和_claude_外掛是同一句() {
    let lib = include_str!("../../../../../plugins/claude-mod/hooks/lib.ts");
    let same = [("ASKING", crate::i18n::text("zh-Hant", "mail.auto_asks", &[])), ("PAUSED", crate::i18n::text("zh-Hant", "mail.auto_paused", &[]))];
    for (name, line) in same {
        assert!(lib.contains(&format!("const {name} = '{line}'")), "{line}");
    }
    assert!(lib.contains("const ASK_LIMIT = 3"));
}
