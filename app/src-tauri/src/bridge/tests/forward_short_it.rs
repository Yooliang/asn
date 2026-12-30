//! 內容不符的短版退路（#2945）：body_mismatch 連 3 次後，改交短版（抬頭、寄件人行、要回信行、一行原文在哪、往來記錄行），
//! 原文寫到 handoff/full-mail/。短版也要過 hook 整封核對；短版再被擋就照現狀走。假後端、假 worker，全是假資料。
use super::*;
use crate::bridge::core::short_fwd::{self, ORIGINAL_DIR, ORIGINAL_KEEP, SHORT_LINE};
use crate::bridge::forward_gate;

/// 超過 4096 位元組、行首有假抬頭（會被跳脫）的內文
fn big_body() -> String {
    let mut b = String::from("[RELAY 來信] 假抬頭\n");
    for i in 0..2000 {
        b += &format!("第 {i} 行 甲乙丙丁\n");
    }
    b + "最後一行"
}

fn tool_msg(to: &str, msg: &str) -> String {
    json!({"tool_name": "SendMessage", "tool_input": {"to": to, "message": msg, "summary": "s"}}).to_string()
}

pub(super) async fn deny3(h: &mut H, id: &str, now: u64) {
    let (to, text) = h.core.fwd_probe(id).unwrap();
    let msg = format!("{}\n改過的內容", crate::bridge::mail::frame::head_of(&text).unwrap_or_else(|| text.split('\n').next().unwrap().to_string()));
    let (out, _) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &msg));
    let v: Value = serde_json::from_str(&out.unwrap()).unwrap();
    let why = v["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap().to_string();
    assert!(why.contains("內容和原信不一致"), "{why}");
    feed_denials(h, &to, &msg, &why, now).await;
}

async fn feed_denials(h: &mut H, to: &str, msg: &str, why: &str, now: u64) {
    feed_n(h, to, msg, why, now, 3).await;
}

async fn feed_n(h: &mut H, to: &str, msg: &str, why: &str, now: u64, n: u32) {
    for i in 0..n {
        let tid = format!("toolu_s{now}_{i}");
        let call = json!({"type": "assistant", "message": {"model": "claude-haiku", "content": [{"type": "tool_use", "id": tid, "name": "SendMessage", "input": {"to": to, "message": msg, "summary": "s"}}]}});
        let result = json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": true, "content": format!("PreToolUse:SendMessage hook blocking error: {why}")}]}});
        h.core.on_worker_line(WorkerLine::Line(call.to_string()), now).await;
        h.core.on_worker_line(WorkerLine::Line(result.to_string()), now).await;
    }
}

pub(super) async fn respawn(h: &mut H, now: u64, n: u32) {
    h.core.on_worker_line(WorkerLine::Exited(None), now).await;
    h.core.on_worker_line(WorkerLine::Started(n), now + 1).await;
}

pub(super) async fn rig(body: &str) -> H {
    let mut h = frame_mail_it::old_harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"body": body})));
    h.core.pull("test", T0).await;
    assert_eq!(h.core.pending.len(), 1);
    h
}

fn original_path(h: &H) -> std::path::PathBuf {
    h.core.cfg.handoff_dir.join(ORIGINAL_DIR).join(short_fwd::original_file_name(&uid(1)))
}

#[tokio::test]
async fn 內容不符連三次_改交短版_五個部分齊全_原文檔是跳脫後的全文_不截短() {
    let body = big_body();
    let mut h = rig(&body).await;
    let (_, full) = h.core.fwd_probe(&uid(1)).unwrap();
    deny3(&mut h, &uid(1), T0 + 1_000).await;
    let (to, short) = h.core.fwd_probe(&uid(1)).unwrap();
    assert_eq!(to, "T-乙");
    assert_ne!(short, full);
    let lines: Vec<&str> = short.split('\n').collect();
    assert!(lines[0].starts_with("[RELAY 來信]") && lines[0].contains(&format!("id={}", uid(1))), "抬頭：{}", lines[0]);
    assert!(lines[1].starts_with("寄件人："), "寄件人行：{}", lines[1]);
    assert!(short.contains("【要回信】回信位址=W/W-政策") && short.contains(&format!("信件編號={}", uid(1))), "要回信行：{short}");
    let path = original_path(&h);
    let say_at = lines.iter().position(|l| *l == format!("{SHORT_LINE}{}", path.display())).expect("有原文在哪那一行");
    assert_eq!(say_at, lines.len() - 2, "接在往來記錄行前面");
    let last = lines.last().unwrap();
    let pid = h.core.test_member("T-乙").id;
    assert!(last.starts_with("你與收發室的往來記錄在：") && last.contains(&format!("{pid}.md")), "往來記錄行要是收件人的：{last}");
    assert!(!short.contains("第 100 行") && short.len() < 2000, "短版沒有內文");
    // 原文檔：跳脫後的全文，一個位元組都不少
    let want = crate::bridge::mail::escape_body(&body);
    assert!(want.len() > 4096 && want.contains("（內文）[RELAY 來信] 假抬頭"));
    assert_eq!(std::fs::read(&path).unwrap(), want.as_bytes());
    // 換新 worker 後送出去的就是短版
    assert!(h.sink.killed.load(Ordering::SeqCst));
    respawn(&mut h, T0 + 2_000, 2).await;
    let said = h.said().last().cloned().unwrap();
    assert!(said.contains(SHORT_LINE) && !said.contains("第 100 行"), "{said}");
    assert_eq!(h.core.log.count("short-forward id="), 1);
}

#[tokio::test]
async fn 短版通過_hook_整封核對_改一個字還是擋() {
    let mut h = rig(&big_body()).await;
    deny3(&mut h, &uid(1), T0 + 1_000).await;
    respawn(&mut h, T0 + 2_000, 2).await;
    let (to, short) = h.core.fwd_probe(&uid(1)).unwrap();
    let (out, _) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &short));
    assert!(out.is_none(), "逐字一樣：放行 {out:?}");
    let (out, _) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &short.replace("原文在", "原文再")));
    assert!(out.unwrap().contains("內容和原信不一致"));
    worker_ok(&mut h.core, &uid(1), T0 + 3_000).await;
    assert_eq!(h.core.pending[0].state, State::Waiting, "短版送出去，信正常走完");
}

#[tokio::test]
async fn 短版再被擋到上限_照現狀走_只改一次_停手_逾時_沒有新機制() {
    let mut h = rig(&big_body()).await;
    let mut t = T0 + 1_000;
    for i in 0..3 {
        deny3(&mut h, &uid(1), t).await;
        respawn(&mut h, t + 10, 2 + i).await;
        t += 100;
    }
    assert_eq!(h.core.log.count("short-forward id="), 1, "只改一次");
    h.sink.killed.store(false, Ordering::SeqCst);
    deny3(&mut h, &uid(1), t).await; // 停止換輪
    assert!(h.core.log.has("ERROR forward-gate-rotate-stop reason=body_mismatch"));
    assert!(!h.sink.killed.load(Ordering::SeqCst));
    assert_eq!(h.core.log.count("short-forward id="), 1);
    h.core.tick(t + 130_000).await; // 和今天一樣：120 秒逾時、通知寄件人、ack
    assert!(h.core.pending.is_empty());
    assert!(notice_bodies(&h).iter().any(|b| b.contains("轉交給 T-乙 逾時")), "{:?}", notice_bodies(&h));
    assert!(h.fr.acked().contains(&uid(1)));
}

#[tokio::test]
async fn 其他原因被擋_不改交短版() {
    let mut h = rig("內文").await;
    let (to, text) = h.core.fwd_probe(&uid(1)).unwrap();
    let msg = format!("{}\n x", text.split('\n').next().unwrap());
    feed_denials(&mut h, &to, &msg, "收件人應為 T-乙，你填的是 T-丙：請把 to 改成 T-乙 再送", T0 + 1_000).await;
    assert!(h.sink.killed.load(Ordering::SeqCst), "照舊換輪");
    assert_eq!(h.core.fwd_probe(&uid(1)).unwrap().1, text, "存的還是全文");
    assert!(!h.core.log.has("short-forward") && !original_path(&h).exists());
}

#[test]
fn 原文檔檔名安全_不放使用者可控字元() {
    for bad in ["../../etc/passwd", "..\\..\\x", "a/b", "C:\\x", "id\u{0}x", "", "甲乙", &"x".repeat(5000)] {
        let n = short_fwd::original_file_name(bad);
        assert!(n.len() == 36 && n.ends_with(".txt") && n[..32].chars().all(|c| c.is_ascii_hexdigit()), "{bad:?} → {n}");
    }
    assert_eq!(short_fwd::original_file_name("00000000-0000-0000-0000-00000000ABCD"), "00000000-0000-0000-0000-00000000abcd.txt");
    let dir = std::path::Path::new("/h").join(ORIGINAL_DIR);
    assert_eq!(dir.join(short_fwd::original_file_name("../../x")).parent().unwrap(), dir);
}

#[tokio::test]
async fn 超過七天的原文檔被清_七天內的不清_跟著寫進行中記錄時順手清() {
    let mut h = rig("內文").await;
    let dir = h.core.cfg.handoff_dir.join(ORIGINAL_DIR);
    std::fs::create_dir_all(&dir).unwrap();
    let day = std::time::Duration::from_secs(86_400);
    let put = |file_name: &str, age_days: u64| {
        let f = dir.join(file_name);
        std::fs::write(&f, "x").unwrap();
        std::fs::File::options().write(true).open(&f).unwrap().set_modified(std::time::SystemTime::now() - day * age_days as u32).unwrap();
    };
    put("old.txt", 8);
    put("new.txt", 6);
    assert_eq!(ORIGINAL_KEEP, day * 7);
    // 直接清
    short_fwd::prune_old(&dir, std::time::SystemTime::now(), ORIGINAL_KEEP);
    assert!(!dir.join("old.txt").exists() && dir.join("new.txt").exists());
    // 核心裡：寫進行中記錄（轉交下一封信）時順手清
    put("old2.txt", 9);
    h.fr.put(mail(2, json!({"body": "另一封"})));
    h.core.pull("test", T0 + 10).await;
    assert!(!dir.join("old2.txt").exists() && dir.join("new.txt").exists());
}

#[tokio::test]
async fn 原文替換生效時_不改交短版_行為不變() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.forward_exact = true;
    h.core.cfg.forward_exact_unverified = true;
    h.core.cfg.forward_hook = true;
    h.fr.put(mail(1, json!({"body": "內文"})));
    h.core.pull("test", T0).await;
    let (to, text) = h.core.fwd_probe(&uid(1)).unwrap();
    let msg = format!("{}\n x", text.split('\n').next().unwrap());
    feed_denials(&mut h, &to, &msg, "訊息內容和原信不一致：從第 2 行開始不一樣", T0 + 1_000).await;
    assert_eq!(h.core.fwd_probe(&uid(1)).unwrap().1, text);
    assert!(!h.core.log.has("short-forward") && !original_path(&h).exists());
    assert!(h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists(), "原文替換的內文檔照舊");
}

#[tokio::test]
async fn 已送出過的信不會被改交短版() {
    let mut h = rig("內文").await;
    let (to, text) = h.core.fwd_probe(&uid(1)).unwrap();
    worker_ok(&mut h.core, &uid(1), T0 + 500).await; // 已經送出（SENT）
    assert_eq!(h.core.pending[0].state, State::Waiting);
    let msg = format!("{}\n x", text.split('\n').next().unwrap());
    feed_denials(&mut h, &to, &msg, "訊息內容和原信不一致：從第 2 行開始不一樣", T0 + 1_000).await;
    assert_eq!(h.core.fwd_probe(&uid(1)).unwrap().1, text, "存的文字沒被換掉");
    assert!(!h.core.log.has("short-forward") && !original_path(&h).exists());
}

// ---- 列入內文跳脫清單 ----
#[test]
fn 列入內文跳脫清單_內文行首出現這一行會加前綴() {
    let e = crate::bridge::mail::escape_body(&format!("甲\n{SHORT_LINE}/x/y.txt\n  {SHORT_LINE}z\n乙{SHORT_LINE}"));
    assert_eq!(e, format!("甲\n（內文）{SHORT_LINE}/x/y.txt\n（內文）  {SHORT_LINE}z\n乙{SHORT_LINE}"));
}

// ---- worker 回 FAIL：被擋過且原因是內容不符，先切短版重送一次 ----
pub(super) const MISMATCH: &str = "訊息內容和原信不一致：從第 2 行開始不一樣";

pub(super) async fn mismatch_once(h: &mut H, why: &str) {
    let (to, text) = h.core.fwd_probe(&uid(1)).unwrap();
    let msg = format!("{}\n改過", text.split('\n').next().unwrap());
    feed_n(h, &to, &msg, why, T0 + 1_000, 1).await;
}

pub(super) async fn worker_fail(h: &mut H, now: u64) {
    h.core.on_worker_line(res(&format!("FAIL {} 內容對不上", uid(1))), now).await;
}

#[tokio::test]
async fn 內容不符只被擋一次就_fail_改交短版重送一次_短版再_fail_照現狀收() {
    let mut h = rig(&big_body()).await;
    let (_, full) = h.core.fwd_probe(&uid(1)).unwrap();
    mismatch_once(&mut h, MISMATCH).await;
    assert!(!h.sink.killed.load(Ordering::SeqCst), "才一次，還沒到換輪");
    worker_fail(&mut h, T0 + 2_000).await;
    assert_eq!(h.core.pending.len(), 1, "信還在，沒被收掉");
    assert_eq!(h.core.pending[0].state, State::Forwarding);
    assert!(!h.fr.acked().contains(&uid(1)) && !notice_bodies(&h).iter().any(|b| b.contains("轉交給 T-乙 失敗")));
    let (_, short) = h.core.fwd_probe(&uid(1)).unwrap();
    assert!(short.contains(SHORT_LINE) && short != full);
    assert!(h.sink.killed.load(Ordering::SeqCst), "換新 worker");
    respawn(&mut h, T0 + 3_000, 2).await;
    assert!(h.said().last().unwrap().contains(SHORT_LINE), "重送的是短版");
    // 短版再失敗：照現狀收（失敗通知、ack）
    worker_fail(&mut h, T0 + 4_000).await;
    assert!(h.core.pending.is_empty());
    assert!(notice_bodies(&h).iter().any(|b| b.contains("轉交給 T-乙 失敗")), "{:?}", notice_bodies(&h));
    assert!(h.fr.acked().contains(&uid(1)));
    assert_eq!(h.core.log.count("short-forward id="), 2, "切一次（一行）加重送一行");
}

#[tokio::test]
async fn 不是內容不符的_fail_不切短版() {
    let mut h = rig("內文").await;
    mismatch_once(&mut h, "收件人應為 T-乙，你填的是 T-丙：請把 to 改成 T-乙 再送").await;
    worker_fail(&mut h, T0 + 2_000).await;
    assert!(h.core.pending.is_empty(), "照現狀收");
    assert!(notice_bodies(&h).iter().any(|b| b.contains("轉交給 T-乙 失敗")));
    assert!(!h.core.log.has("short-forward") && !original_path(&h).exists());
    // 完全沒被擋過的 FAIL 也一樣
    let mut h = rig("內文").await;
    worker_fail(&mut h, T0 + 2_000).await;
    assert!(h.core.pending.is_empty() && !h.core.log.has("short-forward"));
}

#[tokio::test]
async fn 已送出過的信_fail_不切短版() {
    let mut h = rig("內文").await;
    mismatch_once(&mut h, MISMATCH).await;
    worker_ok(&mut h.core, &uid(1), T0 + 1_500).await; // 已經送出
    worker_fail(&mut h, T0 + 2_000).await;
    assert_eq!(h.core.pending[0].state, State::Waiting);
    assert!(!h.core.log.has("short-forward") && !original_path(&h).exists());
}

// ---- 群組訊息：整封核對與短版退路和個人信同一套 ----
const ROOM_BODY: &str = "第一行\n第二行 甲乙\n最後一行";

async fn room_rig() -> (H, String) {
    use super::rooms_launch::{rmsg, room, set_rooms};
    let mut h = frame_mail_it::old_harness(&[("T-視窗甲", "idle")]).await;
    let m = rmsg(2, json!({"forMe": {"T-視窗甲": true}, "body": ROOM_BODY}));
    set_rooms(&h, vec![room(vec![m], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let id = h.core.pending.iter().find(|p| p.room.is_some()).expect("群組訊息轉交中").id.clone();
    (h, id)
}

fn room_posts(h: &H) -> usize {
    h.fr.st.lock().unwrap().room_posts.len()
}

#[tokio::test]
async fn 群組訊息退回重打也整封核對_改過就擋_照原文放行() {
    let (h, id) = room_rig().await;
    let (to, text) = h.core.fwd_probe(&id).unwrap();
    assert_eq!(forward_gate::read_full(h.work.path(), &id).as_deref(), Some(text.as_str()), "全文檔＝橋要送的那一份");
    let altered = text.replace("第二行 甲乙", "第二行 甲丙");
    assert_ne!(altered, text);
    let (out, _) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &altered));
    assert!(out.expect("改過一個字：擋").contains("內容和原信不一致"));
    let (out, log) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &text));
    assert!(out.is_none(), "照原文貼：放行 {out:?} {log}");
}

#[tokio::test]
async fn 群組訊息內容不符連三次_改交短版_原文檔有內文_送到後不再送第二份() {
    let (mut h, id) = room_rig().await;
    let (_, full) = h.core.fwd_probe(&id).unwrap();
    deny3(&mut h, &id, T0 + 1_000).await;
    let (to, short) = h.core.fwd_probe(&id).unwrap();
    let lines: Vec<&str> = short.split('\n').collect();
    assert!(lines[0].starts_with("[群組 專案群]") && lines[0].ends_with(&format!(" id={id}")), "抬頭：{}", lines[0]);
    assert_eq!(lines[1], full.split('\n').nth(1).unwrap(), "固定提示原樣保留");
    let path = h.core.cfg.handoff_dir.join(ORIGINAL_DIR).join(short_fwd::original_file_name(&id));
    assert!(lines.contains(&format!("{SHORT_LINE}{}", path.display()).as_str()), "{short}");
    assert!(lines.last().unwrap().starts_with("你與收發室的往來記錄在："));
    assert!(!short.contains("第二行 甲乙"), "短版沒有內文");
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.starts_with(ROOM_BODY) && saved.contains("（要看更多："), "{saved}");
    respawn(&mut h, T0 + 2_000, 2).await;
    assert!(h.said().last().unwrap().contains(SHORT_LINE), "重送的是短版");
    // 重送時登記的是短版：一樣整封核對
    let (out, _) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &format!("{short}\n多一行")));
    assert!(out.is_some(), "短版多一行：擋");
    let (out, log) = forward_gate::run_hook(h.work.path(), &tool_msg(&to, &short));
    assert!(out.is_none(), "{out:?} {log}");
    worker_ok(&mut h.core, &id, T0 + 3_000).await;
    assert_eq!(h.core.pending[0].state, State::Waiting);
    let sent = h.said().len();
    respawn(&mut h, T0 + 4_000, 3).await;
    assert_eq!(h.said().len(), sent, "已送到的不再重送");
    assert_eq!(room_posts(&h), 0, "沒有失敗說明");
}

#[tokio::test]
async fn 群組訊息被擋過一次就_fail_改交短版_短版再_fail_群組貼失敗說明() {
    let (mut h, id) = room_rig().await;
    let (to, text) = h.core.fwd_probe(&id).unwrap();
    let altered = format!("{}\n改過", text.split('\n').next().unwrap());
    feed_n(&mut h, &to, &altered, MISMATCH, T0 + 1_000, 1).await;
    h.core.on_worker_line(res(&format!("FAIL {id} 內容對不上")), T0 + 2_000).await;
    assert_eq!(h.core.pending.len(), 1, "還在，沒被收掉");
    assert!(h.core.fwd_probe(&id).unwrap().1.contains(SHORT_LINE));
    assert_eq!(room_posts(&h), 0, "還不算失敗");
    respawn(&mut h, T0 + 3_000, 2).await;
    assert!(h.said().last().unwrap().contains(SHORT_LINE));
    h.core.on_worker_line(res(&format!("FAIL {id} 內容對不上")), T0 + 4_000).await;
    assert!(h.core.pending.is_empty());
    assert_eq!(room_posts(&h), 1, "照現狀貼一則失敗說明");
}
