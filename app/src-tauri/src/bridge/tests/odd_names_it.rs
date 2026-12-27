use super::rooms_launch::{rmsg, room};
use super::*;

const NAMES: [&str; 22] = [
    "my partner", "a/b", "a]b", "[甲]", "a\"b", "a'b", "100%", "a&b=c", "【乙】", "#1", "C++", "寫 id=1", "to=甲", "甲：乙", "甲>>乙", "a<b>c", "🦪 蚵仔煎", "甲　乙", "re=x", "a\\b", "~甲", "reply=yes",
];

#[tokio::test]
async fn 特別的名字_收信_回信_主動寄都用完整名字() {
    for n in NAMES {
        let mut h = harness(&[(n, "idle")]).await;
        h.forward(mail(1, json!({ "to_agent": n })), T0).await;
        let said = h.said().join("\n");
        assert!(said.contains(&format!("to={n}]")), "{n}: 沒轉交 {said}");
        h.core.on_worker_line(res(&reply_block(n, "好的")), T0 + 3_000).await;
        let s = h.fr.sent();
        assert_eq!(s.len(), 1, "{n}: 回信 {s:?}");
        assert_eq!((&s[0]["from_agent"], &s[0]["body"]), (&json!(n), &json!("好的")), "{n}: 回信");
        h.core.on_worker_line(res(&reply_block(n, &format!("[RELAY 寄信] to=W/{n} reply=no\n早安"))), T0 + 4_000).await;
        let s = h.fr.sent();
        assert_eq!(s.len(), 2, "{n}: 主動寄 {s:?}");
        assert_eq!((&s[1]["to_agent"], &s[1]["body"]), (&json!(n), &json!("早安")), "{n}: 主動寄");
    }
}

#[tokio::test]
async fn 特別的名字_群組收到也用完整名字回() {
    for n in NAMES {
        let mut h = harness(&[(n, "idle")]).await;
        let key = format!("T~{n}");
        h.fr.st.lock().unwrap().rooms = vec![room(vec![rmsg(2, json!({"forMe": {n: true}}))], json!([{"member": key, "read_seq": 1}]))];
        h.core.pull("test", T0).await;
        let id = h.core.pending.first().map(|p| p.id.clone()).unwrap_or_else(|| panic!("{n}: 群組沒收到"));
        worker_ok(&mut h.core, &id, T0 + 1).await;
        h.core.on_worker_line(res(&reply_block(n, "群組好")), T0 + 2).await;
        let p = h.fr.st.lock().unwrap().room_posts.clone();
        assert_eq!(p.len(), 1, "{n}: 群組回 {p:?}");
        assert_eq!(p[0]["from_agent"], json!(n), "{n}: 群組回");
    }
}

#[tokio::test]
async fn 有空白的寄件人_要回信行和提醒裡的指令照抄就寄得出去() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({"from_agent": "🦪 蚵仔煎", "expects_reply": true})), T0).await;
    h.core.tick(T0 + 301_000).await;
    let said = h.said();
    let want = format!("--to \"W/🦪 蚵仔煎\" --reply-to {}", uid(1));
    for head in ["【要回信】", "（收發室提醒）"] {
        let line = said.iter().flat_map(|x| x.lines()).find(|l| l.starts_with(head)).unwrap_or_else(|| panic!("沒有{head}：{said:?}"));
        assert!(line.contains(&want), "{line}");
    }
}

#[cfg(unix)]
#[test]
fn 特別的名字_回信指令交給殼拆開_收件人還是同一個字() {
    use crate::nowin::NoWindow;
    for n in NAMES.into_iter().filter(|n| !n.contains(['\'', '"'])).chain(["$HOME", "`id`", "a!b", "$(id)", "a\\", "W-政策"]) {
        let to = format!("W/{n}");
        let cmd = crate::bridge::mail::reply_cmd(&to, &uid(1));
        let args = cmd.split_once(" --to ").unwrap().1;
        for sh in ["sh", "bash"] {
            let out = std::process::Command::new(sh).args(["-c", &format!("printf '%s|' {args}")]).no_window().output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), format!("{to}|--reply-to|{}|--no-reply|--body|內文|", uid(1)), "{cmd}");
        }
    }
    let quiet = crate::bridge::mail::reply_cmd("W/W-政策", &uid(1));
    assert!(quiet.contains(" --to W/W-政策 --reply-to "), "{quiet}");
}

#[tokio::test]
async fn 名字含特殊符號時不給整條指令_位址照原樣寫出來() {
    for n in ["a'b", "a\"b", "甲“乙”", "甲‘乙’", "$(id)'\""] {
        let to = format!("W/{n}");
        let cmd = crate::bridge::mail::reply_cmd(&to, &uid(1));
        assert!(cmd.contains(&format!(" --to <回信位址> --reply-to {} ", uid(1))), "{cmd}");
        assert_eq!(cmd.matches(n).count(), 1, "{cmd}");
        let mut h = harness(&[("T-乙", "idle")]).await;
        h.forward(mail(1, json!({"from_agent": n, "expects_reply": true})), T0).await;
        h.core.tick(T0 + 301_000).await;
        let said = h.said();
        for head in ["【要回信】", "（收發室提醒）"] {
            let line = said.iter().flat_map(|x| x.lines()).find(|l| l.starts_with(head)).unwrap_or_else(|| panic!("沒有{head}：{said:?}"));
            assert!(line.contains("--to <回信位址> ") && line.contains(&to), "{line}");
        }
    }
}
