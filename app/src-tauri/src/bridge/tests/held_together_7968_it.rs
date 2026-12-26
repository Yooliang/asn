use super::*;
use super::rooms_launch::{room, rmsg, set_rooms};

const HELD: &str = "held by the receiving session";
const EXPIRED: &str = "expired without approval";
const STUCK: &str = "可能卡在";
const GONE: &str = "太久沒有人按";

fn line(content: String) -> WorkerLine {
    WorkerLine::Line(json!({"type": "system", "subtype": "informational", "level": "warning", "content": content}).to_string())
}

fn together(count: usize, what: &str, names: &[&str]) -> WorkerLine {
    let word = if names.len() == 1 { "recipient" } else { "recipients" };
    let mut shown: Vec<String> = names.iter().take(3).map(|n| format!("@{n}")).collect();
    shown.extend((names.len() > 3).then(|| "…".to_string()));
    let names = shown.join(", ");
    line(format!("Cross-session messages ({count}) {what} ({word}: {names}). It was never approved, so it wasn't delivered and nothing is waiting in that session. Claude was told."))
}

fn alone(what: &str, name: &str) -> WorkerLine {
    line(format!("Cross-session message {what} (recipient: @{name}). Claude in that session hasn't seen it."))
}

async fn deliver(h: &mut H, id: &str, to: &str, now: u64) {
    let (_, text) = h.core.fwd_probe(id).unwrap_or_else(|| panic!("橋沒有送過編號 {id}"));
    for l in ok_send_lines(&format!("toolu_{id}"), to, &text) {
        h.core.on_worker_line(l, now).await;
    }
    h.core.on_worker_line(res(""), now).await;
}

async fn letter(h: &mut H, n: u32, from: &str, to: &str, now: u64) {
    h.fr.put(mail(n, json!({"to_agent": to, "from_agent": from, "expects_reply": false})));
    h.core.pull("test", now).await;
    deliver(h, &uid(n), to, now + 1).await;
}

fn told(h: &H, word: &str) -> Vec<String> {
    let mut who: Vec<String> = h.fr.sent().iter().filter(|s| s["body"].as_str().unwrap_or("").contains(word)).map(|s| s["to_agent"].as_str().unwrap_or("").to_string()).collect();
    who.sort();
    who
}

fn posts(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect()
}

async fn wake(h: &mut H, seq: u64, names: &[&str], now: u64) {
    let forme: serde_json::Map<String, Value> = names.iter().map(|n| (n.to_string(), json!(true))).collect();
    let mine: Vec<Value> = names.iter().map(|n| json!({"member": format!("T~{n}"), "read_seq": seq - 1})).collect();
    set_rooms(h, vec![room(vec![rmsg(seq, json!({"forMe": forme}))], json!(mine))]);
    h.core.pull_rooms(now).await;
    for n in names {
        deliver(h, &crate::bridge::rooms::room_uuid("R1", seq, &format!("T~{n}")), n, now + 1).await;
    }
}

#[tokio::test]
async fn 同一刻扣住兩封合成一行_兩位寄件人各聽到一次_到期也各一次_之後不再講() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    letter(&mut h, 1, "W-甲", "T-乙", T0).await;
    letter(&mut h, 2, "W-丙", "T-乙", T0 + 10).await;
    h.core.on_worker_line(together(2, HELD, &["T-乙"]), T0 + 500).await;
    assert_eq!(told(&h, STUCK), ["W-丙", "W-甲"]);
    h.core.on_worker_line(together(2, EXPIRED, &["T-乙"]), T0 + 300_500).await;
    assert_eq!(told(&h, GONE), ["W-丙", "W-甲"]);
    for l in [together(2, EXPIRED, &["T-乙"]), alone(EXPIRED, "T-乙"), together(2, HELD, &["T-乙"]), alone(HELD, "T-乙")] {
        h.core.on_worker_line(l, T0 + 301_000).await;
    }
    assert_eq!((told(&h, STUCK).len(), told(&h, GONE).len()), (2, 2), "講過的不再講");
    assert!(h.core.log.has("delivery held: matched 0 of 2"));
}

#[tokio::test]
async fn 數量比名字多_每個名字至少一封_其餘挑最新的_早就送到的不算() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    letter(&mut h, 1, "W-早就送到", "T-乙", T0).await;
    letter(&mut h, 2, "W-一", "T-甲", T0 + 200_000).await;
    letter(&mut h, 3, "W-二", "T-乙", T0 + 200_010).await;
    letter(&mut h, 4, "W-三", "T-乙", T0 + 200_020).await;
    h.core.on_worker_line(together(3, HELD, &["T-甲", "T-乙"]), T0 + 200_500).await;
    assert_eq!(told(&h, STUCK), ["W-一", "W-三", "W-二"]);
    h.core.on_worker_line(together(3, EXPIRED, &["T-甲", "T-乙"]), T0 + 500_500).await;
    assert_eq!(told(&h, GONE), ["W-一", "W-三", "W-二"]);
}

#[tokio::test]
async fn 兩個名字各扣住一封_不能都算到比較晚寄的那一位頭上() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    letter(&mut h, 1, "W-一", "T-甲", T0).await;
    letter(&mut h, 2, "W-已送到", "T-乙", T0 + 10).await;
    letter(&mut h, 3, "W-二", "T-乙", T0 + 20).await;
    h.core.on_worker_line(together(2, HELD, &["T-甲", "T-乙"]), T0 + 500).await;
    assert_eq!(told(&h, STUCK), ["W-一", "W-二"]);
}

#[tokio::test]
async fn 五封寄給五位_合成一行的和單獨一行的混著來_每位寄件人各一次() {
    let names = ["T-甲", "T-乙", "T-丙", "T-丁", "T-戊"];
    let mut h = harness(&names.map(|n| (n, "idle"))).await;
    for (i, n) in names.iter().enumerate() {
        letter(&mut h, i as u32 + 1, &format!("W-{i}"), n, T0 + i as u64).await;
    }
    for (what, at) in [(HELD, T0 + 500), (EXPIRED, T0 + 300_500)] {
        h.core.on_worker_line(together(3, what, &["T-甲", "T-丙", "T-戊"]), at).await;
        h.core.on_worker_line(alone(what, "T-丁"), at + 1).await;
        h.core.on_worker_line(alone(what, "T-乙"), at + 2).await;
    }
    assert_eq!(told(&h, STUCK), ["W-0", "W-1", "W-2", "W-3", "W-4"]);
    assert_eq!(told(&h, GONE), ["W-0", "W-1", "W-2", "W-3", "W-4"]);
}

#[tokio::test]
async fn 名字超過三個_claude_只寫三個加刪節號_沒寫到名字的寄件人也收到() {
    let names = ["T-甲", "T-乙", "T-丙", "T-丁", "T-戊"];
    let mut h = harness(&names.map(|n| (n, "idle"))).await;
    letter(&mut h, 9, "W-早就送到", "T-戊", T0).await;
    for (i, n) in names.iter().enumerate() {
        letter(&mut h, i as u32 + 1, &format!("W-{i}"), n, T0 + 200_000 + i as u64).await;
    }
    h.core.on_worker_line(together(5, HELD, &names), T0 + 200_500).await;
    assert_eq!(told(&h, STUCK), ["W-0", "W-1", "W-2", "W-3", "W-4"]);
    h.core.on_worker_line(together(5, EXPIRED, &names), T0 + 500_500).await;
    assert_eq!(told(&h, GONE), ["W-0", "W-1", "W-2", "W-3", "W-4"]);
}

#[tokio::test]
async fn 名字被省略又分不出是哪幾封_只講寫了名字的_其餘不猜() {
    let names = ["T-甲", "T-乙", "T-丙", "T-丁", "T-戊"];
    let mut h = harness(&names.map(|n| (n, "idle"))).await;
    for (i, n) in names.iter().enumerate() {
        letter(&mut h, i as u32 + 1, &format!("W-{i}"), n, T0 + i as u64).await;
    }
    h.core.on_worker_line(together(4, HELD, &names), T0 + 500).await;
    assert_eq!(told(&h, STUCK), ["W-0", "W-1", "W-2"], "丁、戊有一位已經收到了，不知道是哪一位");
    assert!(h.core.log.has("delivery held: matched 3 of 4"));
}

#[tokio::test]
async fn 數量對不上時少講_不拿別人的或早就送到的湊數_記在_log() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    letter(&mut h, 1, "W-早就送到", "T-乙", T0).await;
    letter(&mut h, 2, "W-甲", "T-乙", T0 + 200_000).await;
    letter(&mut h, 3, "W-旁人", "T-丙", T0 + 200_010).await;
    h.core.on_worker_line(together(3, HELD, &["T-乙"]), T0 + 200_500).await;
    assert_eq!(told(&h, STUCK), ["W-甲"]);
    assert!(h.core.log.has("delivery held: matched 1 of 3"));
    letter(&mut h, 4, "W-己", "T-丙", T0 + 200_600).await;
    h.core.on_worker_line(together(2, HELD, &["T-丙", "T-不認得"]), T0 + 201_000).await;
    assert_eq!(told(&h, STUCK), ["W-己", "W-甲"], "不認得的名字空著，不拿同一行的另一位補");
}

#[tokio::test]
async fn 收件視窗關掉_隔很久才扣住的兩封一起到期_各講一次_沒卡住過的不湊數() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for (n, from, at) in [(1, "W-甲", 0), (2, "W-丙", 200_000)] {
        letter(&mut h, n, from, "T-乙", T0 + at).await;
        h.core.on_worker_line(alone(HELD, "T-乙"), T0 + at + 2).await;
    }
    letter(&mut h, 3, "W-已送到", "T-乙", T0 + 210_000).await;
    h.core.on_worker_line(together(3, EXPIRED, &["T-乙"]), T0 + 220_000).await;
    assert_eq!(told(&h, GONE), ["W-丙", "W-甲"]);
    assert!(h.core.log.has("delivery expired: matched 2 of 3"));
}

#[tokio::test]
async fn 三封扣著_兩封到期_挑最早的兩封_還在等的輪到它才講() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for (n, from, at) in [(1, "W-甲", 0), (2, "W-丙", 10), (3, "W-丁", 200_000)] {
        letter(&mut h, n, from, "T-乙", T0 + at).await;
        h.core.on_worker_line(alone(HELD, "T-乙"), T0 + at + 2).await;
    }
    h.core.on_worker_line(together(2, EXPIRED, &["T-乙"]), T0 + 300_002).await;
    assert_eq!(told(&h, GONE), ["W-丙", "W-甲"]);
    h.core.on_worker_line(alone(EXPIRED, "T-乙"), T0 + 500_002).await;
    assert_eq!(told(&h, GONE), ["W-丁", "W-丙", "W-甲"]);
}

#[tokio::test]
async fn 一次放行或拒絕好幾封_只動卡住中的_已經送到的不會被說成拒絕() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for (n, from, at) in [(1, "W-甲", 0), (2, "W-丙", 100_000), (3, "W-丁", 200_000), (4, "W-戊", 200_010)] {
        letter(&mut h, n, from, "T-乙", T0 + at).await;
        h.core.on_worker_line(alone(HELD, "T-乙"), T0 + at + 2).await;
    }
    h.core.on_worker_line(together(2, "denied", &["T-乙"]), T0 + 210_000).await;
    assert_eq!(told(&h, "拒絕"), ["W-丙", "W-甲"]);
    h.core.on_worker_line(together(2, "released after approval", &["T-乙"]), T0 + 211_000).await;
    letter(&mut h, 5, "W-己", "T-乙", T0 + 212_000).await;
    h.core.on_worker_line(alone(HELD, "T-乙"), T0 + 212_002).await;
    letter(&mut h, 6, "W-已送到", "T-乙", T0 + 212_010).await;
    h.core.on_worker_line(together(3, "denied", &["T-乙"]), T0 + 213_000).await;
    assert_eq!(told(&h, "拒絕"), ["W-丙", "W-己", "W-甲"]);
    assert!(told(&h, GONE).is_empty());
}

#[tokio::test]
async fn 群組一次叫醒兩位又跟一封信同時扣住_群組每位講一次_寄信的人也收到() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    wake(&mut h, 2, &["T-甲", "T-乙"], T0).await;
    letter(&mut h, 1, "W-寄信", "T-甲", T0 + 5).await;
    h.core.on_worker_line(together(3, HELD, &["T-甲", "T-乙"]), T0 + 500).await;
    let p = posts(&h);
    assert_eq!(p.len(), 2, "{p:?}");
    assert!(["T-甲", "T-乙"].iter().all(|n| p.iter().filter(|x| x.contains("#2") && x.contains(STUCK) && x.contains(n)).count() == 1), "{p:?}");
    assert_eq!(told(&h, STUCK), ["W-寄信"]);
    h.core.on_worker_line(together(3, EXPIRED, &["T-甲", "T-乙"]), T0 + 300_500).await;
    let p = posts(&h);
    assert_eq!(p.len(), 4, "{p:?}");
    assert!(["T-甲", "T-乙"].iter().all(|n| p[2..].iter().filter(|x| x.contains(&format!("#2 沒有送進 {n}")) && x.contains("重新點名")).count() == 1), "{p:?}");
    assert_eq!(told(&h, GONE), ["W-寄信"]);
}
