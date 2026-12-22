use super::*;
use super::super::rooms_launch::{rmsg, room, set_rooms};

fn win(h: &H, pid: u32, sid: &str, title: &str, socket: Option<&str>) {
    let mut v = json!({"pid": pid, "sessionId": sid, "name": title, "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 300});
    if let Some(s) = socket {
        v["messagingSocketPath"] = json!(s);
    }
    std::fs::write(h.sessions.path().join(format!("{pid}.json")), v.to_string()).unwrap();
}

async fn two(sockets: [Option<&str>; 2]) -> H {
    let mut h = rig(10_000).await;
    win(&h, 5020, "sid-x", "my partner", sockets[0]);
    win(&h, 5021, "sid-y", "my-partner", sockets[1]);
    h.core.refresh_roster(T0).await;
    h
}

fn forwards(h: &H) -> Vec<String> {
    h.said().into_iter().filter(|t| !t.contains("會被 Claude 當成")).collect()
}

fn held_notes(h: &H, n: u32) -> Vec<String> {
    replies(h, &uid(n)).iter().map(|r| r["body"].as_str().unwrap_or("").to_string()).filter(|b| b.contains("有兩個視窗都叫")).collect()
}

const S0: &str = "/tmp/cc-5020.sock";
const S1: &str = "/tmp/cc-5021.sock";

#[tokio::test]
async fn _5903_名字只差空格與連字號_兩扇都有訊息位址_寫哪個名字就送進哪一扇_不扣住() {
    for (n, asked, sock) in [(7, "my-partner", S1), (8, "my partner", S0)] {
        let mut h = two([Some(S0), Some(S1)]).await;
        h.fr.put(owner(n, "幫我看一下", asked));
        h.core.pull("test", T0).await;
        let f = forwards(&h);
        assert!(f.iter().any(|t| t.contains("幫我看一下") && t.contains(&format!("to=uds:{sock}]"))), "{asked}：送進 {sock}：{f:?}");
        assert!(!f.iter().any(|t| t.contains("to=my partner]") || t.contains("to=my-partner]")), "不用名字送：{f:?}");
        assert!(held_notes(&h, n).is_empty(), "{asked}：不扣住、不叫寄件人關視窗：{:?}", held_notes(&h, n));
        assert!(h.core.log.has("sent to this window's messaging address"), "原因進 log");
    }
}

#[tokio::test]
async fn _5903_寫代號寄_送進代號那一扇的訊息位址() {
    let mut h = two([Some(S0), Some(S1)]).await;
    let code = h.core.roster.iter().find(|w| w.pid == 5021).and_then(|w| w.partner_id.clone()).expect("有代號").to_string();
    h.fr.put(owner(9, "寫代號", &code));
    h.core.pull("test", T0).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("寫代號") && t.contains(&format!("to=uds:{S1}]"))), "{f:?}");
    assert!(held_notes(&h, 9).is_empty(), "{:?}", held_notes(&h, 9));
}

#[tokio::test]
async fn _5903_收件那扇讀不到訊息位址_照舊扣住並說明() {
    let mut h = two([Some(S0), None]).await;
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(forwards(&h).is_empty(), "{:?}", forwards(&h));
    assert_eq!(held_notes(&h, 7).len(), 1);
    assert!(h.fr.acked().is_empty(), "信留在信箱");
    assert!(h.core.log.has("messaging address is unreadable or the name matches more than one window, mail held"), "扣住的原因進 log");
}

#[tokio::test]
async fn _5903_名單慢了一步_其實只剩一扇_照名字送出_log_不寫扣住() {
    let mut h = two([Some(S0), None]).await;
    std::fs::remove_file(h.sessions.path().join("5020.json")).unwrap();
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(held_notes(&h, 7).is_empty(), "{:?}", held_notes(&h, 7));
    assert!(!h.core.log.has("mail held"), "沒扣住就不寫扣住");
}

#[tokio::test]
async fn _5903_扣住之後收件那扇的訊息位址出現_下一輪就送進那個位址() {
    let mut h = two([None, None]).await;
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(forwards(&h).is_empty());
    win(&h, 5021, "sid-y", "my-partner", Some(S1));
    h.core.refresh_roster(T0 + 10_000).await;
    h.core.pull("test", T0 + 10_000).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("幫我看一下") && t.contains(&format!("to=uds:{S1}]"))), "{f:?}");
    assert!(h.core.log.has("messaging address is readable now, delivering held mail"));
}

#[tokio::test]
async fn _5903_寫名字寄給逐字同名的兩扇_照舊扣住() {
    let mut h = rig(10_000).await;
    win(&h, 5020, "sid-x", "my-partner", Some(S0));
    win(&h, 5021, "sid-y", "my-partner", Some(S1));
    h.core.refresh_roster(T0).await;
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(!forwards(&h).iter().any(|t| t.contains("幫我看一下")), "{:?}", forwards(&h));
    assert!(h.fr.acked().is_empty(), "信留在信箱");
}

#[tokio::test]
async fn _5903_只有一扇時照名字送_不改走位址() {
    let mut h = rig(10_000).await;
    win(&h, 5021, "sid-y", "my-partner", Some(S1));
    h.core.refresh_roster(T0).await;
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("幫我看一下") && t.contains("to=my-partner]")), "{f:?}");
}

#[tokio::test]
async fn _5903_逐字同名的兩扇_寫代號寄_送進代號那一扇的位址() {
    let mut h = rig(10_000).await;
    win(&h, 5020, "sid-x", "my-partner", Some(S0));
    win(&h, 5021, "sid-y", "my-partner", Some(S1));
    h.core.refresh_roster(T0).await;
    let code = h.core.roster.iter().find(|w| w.pid == 5020).and_then(|w| w.partner_id.clone()).expect("有代號").to_string();
    h.fr.put(owner(9, "寫代號", &code));
    h.core.pull("test", T0).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("寫代號") && t.contains(&format!("to=uds:{S0}]"))), "{f:?}");
}

#[tokio::test]
async fn _5903_工作階段檔換成別段對話_讀不到這一扇的位址_照舊扣住() {
    let mut h = two([Some(S0), Some(S1)]).await;
    win(&h, 5021, "sid-other", "my-partner", Some(S1));
    h.fr.put(owner(7, "幫我看一下", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(!forwards(&h).iter().any(|t| t.contains("幫我看一下")), "{:?}", forwards(&h));
    assert!(h.fr.acked().is_empty(), "信留在信箱");
}

#[tokio::test]
async fn _5903_兩扇都有位址時本人寄的關掉指令仍走關窗流程() {
    let mut h = two([Some(S0), Some(S1)]).await;
    h.fr.put(owner(6, "/asn-close-dup 5020", "my-partner"));
    h.core.pull("test", T0).await;
    assert!(!forwards(&h).iter().any(|t| t.contains("asn-close-dup")), "關掉指令不轉給視窗：{:?}", forwards(&h));
}

#[tokio::test]
async fn _5903_用位址送錯_寄件人通知寫寄件人寫的名字_不露出位址_更正只給拿錯的那扇() {
    let mut h = two([Some(S0), Some(S1)]).await;
    h.fr.put(owner(7, "機密內文", "my-partner"));
    h.core.pull("test", T0).await;
    let (_, text) = h.core.fwd_probe(&uid(7)).expect("送過");
    for l in ok_send_lines("toolu_w1", &format!("uds:{S0}"), &text) {
        h.core.on_worker_line(l, T0 + 10).await;
    }
    h.core.on_worker_line(res(""), T0 + 10).await;
    let sent: Vec<String> = h.fr.sent().iter().filter_map(|s| s["body"].as_str()).filter(|b| b.contains("可能已被讀取")).map(String::from).collect();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(sent[0].contains("你寄給 my-partner 的信") && !sent[0].contains("uds:") && !sent[0].contains(".sock"), "{}", sent[0]);
    let said = h.said();
    assert!(said.iter().any(|t| t.contains("（收發室更正）") && t.contains(&format!("to=uds:{S0}]"))), "更正送進拿錯那扇的位址：{said:?}");
    assert!(!said.iter().any(|t| t.contains("（收發室更正）") && t.contains(&format!("to=uds:{S1}]"))), "正確那扇不收更正：{said:?}");
}

fn room_mention(h: &H, asked: &str) {
    set_rooms(h, vec![room(vec![rmsg(2, json!({"forMe": {asked: true}}))], json!([{"member": format!("T~{asked}"), "read_seq": 1}]))]);
}

#[tokio::test]
async fn _5997_群組點名近同名的其中一扇_兩扇都有訊息位址_送進點名那一扇() {
    for (asked, sock, other) in [("my-partner", S1, S0), ("my partner", S0, S1)] {
        let mut h = two([Some(S0), Some(S1)]).await;
        room_mention(&h, asked);
        h.core.pull("test", T0).await;
        let f = forwards(&h);
        assert!(f.iter().any(|t| t.contains("群組內文-2") && t.contains(&format!("to=uds:{sock}]"))), "{asked}：送進 {sock}：{f:?}");
        assert!(!f.iter().any(|t| t.contains("群組內文-2") && t.contains(&format!("to=uds:{other}]"))), "{asked}：另一扇不收：{f:?}");
        assert!(!f.iter().any(|t| t.contains("to=my partner]") || t.contains("to=my-partner]")), "不用名字送：{f:?}");
        assert!(h.core.log.has("sent to this window's messaging address"), "原因進 log：{:?}", h.core.log.recent());
    }
}

#[tokio::test]
async fn _5997_群組點名_收件那扇讀不到訊息位址_照舊用名字送() {
    let mut h = two([Some(S0), None]).await;
    room_mention(&h, "my-partner");
    h.core.pull("test", T0).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("群組內文-2") && t.contains("to=my-partner]")), "{f:?}");
    assert!(!h.core.log.has("sent to this window's messaging address"));
}

#[tokio::test]
async fn _5997_群組點名_只有一扇沒有近同名_照名字送() {
    let mut h = rig(10_000).await;
    win(&h, 5020, "sid-x", "my-partner", Some(S0));
    h.core.refresh_roster(T0).await;
    room_mention(&h, "my-partner");
    h.core.pull("test", T0).await;
    let f = forwards(&h);
    assert!(f.iter().any(|t| t.contains("群組內文-2") && t.contains("to=my-partner]")), "{f:?}");
    assert!(!h.core.log.has("sent to this window's messaging address"));
}
