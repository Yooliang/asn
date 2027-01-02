use super::*;
use crate::bridge::mail::tips::now_v;

pub(super) fn tips(v: u64, quota: &str) -> Value {
    json!({ "v": v, "at": "2023-11-14T22:13:20Z", "vendor": "claude", "acts": [], "status": [{ "who": "self", "quota": { "state": quota, "tight": { "window": "weekly", "used_pct": 40 } }, "state": "idle" }] })
}

fn kept(h: &H, room: &str, seat: &str) -> Value {
    let text = std::fs::read_to_string(h.ledger().join("rooms").join(format!("{room}.jsonl"))).unwrap();
    let rows: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    rows[0]["per"][seat]["tips"].clone()
}

#[tokio::test]
async fn _1917_兩人對話從帳本收_提示照樣放在內文前面_和舊路逐字相同_帳本留著當時那份() {
    let l = letter(1, json!({ "tips": tips(now_v(), "ok") }));
    let (mut old, mut new) = (harness(&TWO).await, harness(&TWO).await);
    new.fr.pair(&[(HER, "T-乙")]);
    new.core.pull("startup", T0 + 1).await;
    old.fr.put(in_room(l.clone(), 1));
    new.fr.say(1, l);
    old.core.pull_mail("bell-mail", T0 + 2).await;
    new.core.pull_mail("bell-mail", T0 + 2).await;
    let t = new.texts().join("\n");
    assert!(t.contains("[ASN_RULES]") && t.contains("你的額度：一週額度已用 40%"), "{t}");
    assert!(new.texts() == old.texts(), "走帳本的\n{t}\n走信箱的\n{}", old.texts().join("\n"));
    assert_eq!(kept(&new, ROOM, HER), tips(now_v(), "ok"));
}

#[tokio::test]
async fn _1917_重開後從帳本再交_提示還是當時那份() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "tips": tips(now_v(), "exhausted") })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    h.core.pull("poll", T0 + 60_001).await;
    let t = h.texts().join("\n");
    assert!(t.contains("你的額度：額度用完了"), "{t}");
}

#[tokio::test]
async fn _1917_帳本裡有手上沒有的那一版字_照節點讀時一起要() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "tips": tips(7, "ok") })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    let asked = h.fr.calls("room_read");
    assert!(asked.iter().any(|b| b["by_node"] == true && b["tips"] == 1 && b["tip_texts"] == "7"), "{asked:?}");
    let t = h.texts().join("\n");
    assert!(t.contains("你是 ASN 的聊天對象") && t.contains(&format!("第 {} 版", now_v())), "要不到就用手上這一版的字：{t}");
}

#[tokio::test]
async fn _1917_群組從帳本收_提示也在() {
    let mut h = harness(&TWO).await;
    h.fr.st.lock().unwrap().dm.on = true;
    let mut g = group(3, &["T~T-乙"], &[(2, "T-乙")]);
    g["messages"][1]["tipsFor"] = json!({ "T-乙": tips(now_v(), "ok") });
    h.group(g);
    h.core.pull("startup", T0 + 1).await;
    let t = h.texts().join("\n");
    assert!(t.contains("群組第 2 則") && t.contains("你的額度：一週額度已用 40%"), "{t}");
}
