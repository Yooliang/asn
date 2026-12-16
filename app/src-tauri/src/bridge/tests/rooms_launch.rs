use super::*; mod headless_2863; mod stuck_3786; mod late_3815; mod self_verify_3816;
use crate::nowin::NoWindow;
use crate::bridge::launcher::{self, LaunchEnv, Launched, Launcher};
use crate::bridge::rooms::{room_uuid, ROOM_HINT};
use crate::launch::config::{build_spawn_spec, canonical_launch_cwd, LaunchConfig, LaunchReq};
use crate::launch::profiles::{LaunchMode, Profile};
use std::path::{Path, PathBuf};
use tokio::sync::mpsc::UnboundedReceiver;

// ---- 小工具 ----------------------------------------------------------------------------------------

/// 轉交給 worker 的指令拆開：（信件編號，收件視窗，外部資料區塊裡的文字）
fn fwd(said: &[String]) -> Vec<(String, String, String)> {
    said.iter()
        .map(|t| {
            let head = t.lines().next().unwrap();
            let id = head.split("id=").nth(1).unwrap().split(' ').next().unwrap().to_string();
            let to = head.split("to=").nth(1).unwrap().trim_end_matches(']').to_string();
            let body = t.split("<<<MAIL\n").nth(1).unwrap().rsplit_once("\nMAIL>>>").unwrap().0.to_string();
            (id, to, body)
        })
        .collect()
}

pub(super) fn rmsg(seq: u64, extra: Value) -> Value {
    let mut m = json!({"seq": seq, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": format!("群組內文-{seq}"), "mentions": [], "at": "t", "forMe": {}});
    for (k, v) in extra.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}
pub(super) fn room(messages: Vec<Value>, mine: Value) -> Value {
    json!({"id": "R1", "name": "專案群", "last_seq": messages.last().unwrap()["seq"], "mine": mine, "messages": messages})
}
pub(super) fn set_rooms(h: &H, rooms: Vec<Value>) {
    h.fr.st.lock().unwrap().rooms = rooms;
}
fn reads(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().room_reads.clone()
}
fn posts(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().room_posts.clone()
}
fn cursor_file(h: &H) -> Value {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join("rooms-cursor.json")).unwrap_or_else(|_| "{}".into())).unwrap()
}
/// 重新建一個核心（模擬橋重啟），同一個工作資料夾
async fn restart(h: &mut H, now: u64) {
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    h.core.refresh_roster(now).await;
}

// ================================================================================================
// 附件
// ================================================================================================

#[tokio::test]
async fn 信帶附件_轉給視窗的文字多一行提示_替代文字行不重複_縮圖不轉交_沒附件的信原樣() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let att = json!({"id": uid(0x50), "kind": "image", "name": "cat.webp", "mime": "image/webp", "bytes": 183422, "width": 1536, "height": 2048, "thumb": "data:image/webp;base64,SECRETTHUMB", "expires_at": "x", "expired": false});
    h.fr.put(mail(1, json!({"body": "〔照片〕cat.webp\n看這隻", "attachments": [att], "expects_reply": false})));
    h.fr.put(mail(2, json!({"expects_reply": false})));
    h.core.pull("test", T0).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 2);
    let lines: Vec<&str> = f[0].2.lines().collect();
    assert!(lines[0].starts_with("[RELAY 來信]"));
    assert_eq!(lines[1], "寄件人：W-政策（成員身分）");
    assert_eq!(lines[2], crate::bridge::mail::responsive_note("claude"), "#494：說明行最後一行是保持能回應的提醒");
    assert_eq!(lines[3], "看這隻");
    assert_eq!(lines[4], format!("〔照片〕cat.webp（image/webp，179 KB，1536×2048）下載：/x/asn-cli attach --id {}", uid(0x50)));
    assert_eq!(lines[5], crate::bridge::corrlog::path_line_of(&crate::bridge::corrlog::pid_file_of(&h.core.cfg.handoff_dir, &h.core.partner_names()["T-乙"])), "最後多一行往來記錄的路徑");
    assert_eq!(lines.len(), 6);
    assert!(!h.said().join("\n").contains("SECRETTHUMB"));
    assert_eq!(f[1].2.lines().count(), 5, "沒附件的信：抬頭＋寄件人說明＋提醒＋內文＋往來記錄路徑，沒有多餘的行");
}

// ================================================================================================
// 群組
// ================================================================================================

#[tokio::test]
async fn 群組_只轉_for_me_點名轉給對的視窗_標頭提示與上下文_回覆以視窗身分貼回_游標不重播() {
    let mut h = harness(&[("T-視窗甲", "idle"), ("T-甲", "idle")]).await;
    set_rooms(
        &h,
        vec![room(
            vec![
                rmsg(2, json!({})),                                                                                                  // 沒人 for_me
                rmsg(3, json!({"forMe": {"T-視窗甲": true}})),                                                                       // 點名視窗甲
                rmsg(4, json!({"from": "~owner", "from_name": "擁有者", "trust": "owner", "forMe": {"": true, "T-視窗甲": true}})),   // owner 發問
            ],
            json!([{"member": "T~T-視窗甲", "read_seq": 1}, {"member": "T", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0).await;
    let f = fwd(&h.said());
    // 恰好 3 次轉交（#2 不轉）
    let key = |x: &(String, String, String)| format!("{}#{}", x.1, x.2.split(" #").nth(1).unwrap().split(|c| c == ' ' || c == '\n').next().unwrap());
    let mut keys: Vec<String> = f.iter().map(key).collect();
    keys.sort();
    assert_eq!(keys, vec!["T-甲#4", "T-視窗甲#3", "T-視窗甲#4"]);
    // id 是確定性 UUID：節點本身用成員 key「T」，視窗用「T~視窗名」
    let d4 = f.iter().find(|x| key(x) == "T-甲#4").unwrap();
    assert_eq!(d4.0, room_uuid("R1", 4, "T"));
    assert_eq!(f.iter().find(|x| key(x) == "T-視窗甲#4").unwrap().0, room_uuid("R1", 4, "T~T-視窗甲"));
    // 標頭、提示、內文、上下文（前面最近的幾則，舊→新）、往回翻的指令
    let j3 = &f.iter().find(|x| key(x) == "T-視窗甲#3").unwrap().2;
    assert_eq!(j3, &format!("[群組 專案群] trust=member from=W/W-政策 #3 id={}\n{ROOM_HINT}\n{}\n群組內文-3\n---- 前面 1 則（舊→新）----\n#2 政策：群組內文-2\n（要看更多：/x/asn-cli room --room-read R1 --last 20）
{}", room_uuid("R1", 3, "T~T-視窗甲"), crate::bridge::mail::responsive_note("claude"), crate::bridge::corrlog::path_line_of(&crate::bridge::corrlog::pid_file_of(&h.core.cfg.handoff_dir, &h.core.partner_names()["T-視窗甲"]))));
    assert!(d4.2.contains("---- 前面 2 則（舊→新）----\n#2 政策：群組內文-2\n#3 政策：群組內文-3\n（要看更多"));
    assert!(d4.2.starts_with("[群組 專案群] trust=owner from=主人 #4 id="));
    // 所有 room_read 都帶 since、不帶 mark（不動後端已讀）；視窗帶 as_agent、節點本身不帶；起算點是 read_seq
    let rs = reads(&h);
    assert!(!rs.is_empty() && rs.iter().all(|r| !r["since"].is_null() && r["mark"].is_null()));
    assert!(rs.iter().any(|r| r["as_agent"] == "T-視窗甲" && r["since"] == 1));
    assert!(rs.iter().any(|r| r["as_agent"].is_null() && r["since"] == 1));
    // 轉交完成（worker 回 SENT）：群組訊息不 ack
    let ids: Vec<String> = f.iter().map(|x| x.0.clone()).collect();
    for i in &ids {
        worker_ok(&mut h.core, i, T0 + 10).await;
    }
    assert!(h.fr.acked().is_empty(), "群組沒有信箱可 ack");
    // 回覆經收發室貼回群組：視窗成員帶視窗名、節點本身（成員 key＝T）不帶 from_agent
    h.core.on_worker_line(res(&reply_block("T-視窗甲", "我來回覆")), T0 + 20).await;
    h.core.on_worker_line(res(&reply_block("T-視窗甲", "我來回覆")), T0 + 21).await;
    h.core.on_worker_line(res(&reply_block("T-甲", "我來回覆")), T0 + 22).await;
    let p = posts(&h);
    assert_eq!(p.len(), 3);
    assert!(p.iter().all(|x| x["room"] == "R1" && x["body"] == "我來回覆"));
    let mut who: Vec<Option<String>> = p.iter().map(|x| x["from_agent"].as_str().map(String::from)).collect();
    who.sort();
    assert_eq!(who, vec![None, Some("T-視窗甲".into()), Some("T-視窗甲".into())]);
    assert!(h.fr.sent().is_empty(), "群組回覆不走一般寄信");
    // 游標推進到 last_seq，之後不再讀、不重播
    let c = cursor_file(&h);
    assert_eq!((c["R1|T~T-視窗甲"].as_u64(), c["R1|T"].as_u64()), (Some(4), Some(4)));
    let n = reads(&h).len();
    h.core.pull("test", T0 + 30).await;
    assert_eq!((fwd(&h.said()).len(), reads(&h).len()), (3, n));
}

#[tokio::test]
async fn 群組_沒有游標且_read_seq_為_0_從最新起算不補播_既有游標檔不重播_視窗不可轉交就略過並推進游標() {
    let mut h = harness(&[("T-視窗甲", "idle"), ("T-甲", "idle")]).await;
    std::fs::write(h.work.path().join("rooms-cursor.json"), json!({"R1|T~T-視窗甲": 2}).to_string()).unwrap();
    restart(&mut h, T0).await;
    set_rooms(
        &h,
        vec![room(
            vec![rmsg(2, json!({"forMe": {"T-視窗甲": true, "": true}})), rmsg(3, json!({"forMe": {"T-視窗甲": true, "": true, "T-不在": true}}))],
            json!([{"member": "T~T-視窗甲", "read_seq": 0}, {"member": "T", "read_seq": 0}, {"member": "T~T-不在", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0).await;
    // 視窗甲：既有游標 2 → 只轉 #3；節點本身：無游標＋read_seq=0 → 從 last_seq=3 起算 → 不轉；T-不在：略過
    let f = fwd(&h.said());
    assert_eq!(f.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(), vec!["T-視窗甲"]);
    assert!(f[0].2.starts_with("[群組 專案群] trust=member from=W/W-政策 #3 id="));
    let c = cursor_file(&h);
    assert_eq!((c["R1|T"].as_u64(), c["R1|T~T-不在"].as_u64()), (Some(3), Some(3)));
    assert!(h.core.log.has("window T-不在 not forwardable: skipped"));
}

#[tokio::test]
async fn 群組_回覆含不需回覆不貼回_貼回遇到_429_只記_log_不重試() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let id = fwd(&h.said())[0].0.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    h.core.on_worker_line(res(&reply_block("T-視窗甲", "好的（不需回覆）")), T0 + 2).await;
    assert!(posts(&h).is_empty());
    assert!(h.core.log.has("marked no-reply: not posted"));
    // 429：試一次，不重試
    let mut g = harness(&[("T-視窗甲", "idle")]).await;
    g.fr.st.lock().unwrap().room_post_status = 429;
    set_rooms(&g, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    g.core.pull("test", T0).await;
    let id = fwd(&g.said())[0].0.clone();
    worker_ok(&mut g.core, &id, T0 + 1).await;
    g.core.on_worker_line(res(&reply_block("T-視窗甲", "回覆內容")), T0 + 2).await;
    assert_eq!(posts(&g).len(), 1);
    assert!(g.core.log.has("rate-limited"));
    g.core.tick(T0 + 700_000).await;
    assert_eq!(posts(&g).len(), 1, "不會重試");
}

#[tokio::test]
async fn 群組_轉交失敗在群組留說明不留對應_worker_掛了游標不前進_逾時不寄通知() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    // worker 掛了：轉不出去，游標停在那則前面
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty() && h.core.pending.is_empty());
    assert_eq!(cursor_file(&h)["R1|T~T-視窗甲"].as_u64(), Some(1), "游標不前進");
    assert!(h.core.log.has("cannot hand room=R1 #2"));
    // 好了：下一次拉會補轉
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("test", T0 + 1000).await;
    let id = fwd(&h.said())[0].0.clone();
    assert_eq!(cursor_file(&h)["R1|T~T-視窗甲"].as_u64(), Some(2));
    // FAIL：群組留一則不點名、不帶原因的說明；不寄信、不留對應
    h.core.on_worker_line(res(&format!("FAIL {id} 找不到視窗")), T0 + 2000).await;
    assert!(h.core.pending.is_empty() && h.fr.sent().is_empty() && h.fr.acked().is_empty());
    let p = posts(&h);
    assert_eq!(p.len(), 1);
    let body = p[0]["body"].as_str().unwrap();
    assert!(body.contains("#2") && body.contains("沒有轉交給 T-視窗甲，對方還沒看到") && !body.contains('@') && !body.contains("找不到視窗"), "{body}");
    assert!(h.core.log.has("forward-fail kind=room"));
    // 另一則：SENT 後一直沒人回 → 逾時直接清掉，不通知任何人
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}})), rmsg(3, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0 + 3000).await;
    let id3 = fwd(&h.said()).last().unwrap().0.clone();
    worker_ok(&mut h.core, &id3, T0 + 3001).await;
    h.core.tick(T0 + 3001 + 601_000).await;
    assert!(h.core.pending.is_empty() && h.fr.sent().is_empty() && posts(&h).len() == 1);
}

#[tokio::test]
async fn 群組_工作者這一輪被上游5xx擋下_通知寫那邊暫時出錯_不寫沒有轉交() {
    // #1366：信有轉交到，是工作者這一輪被上游回了 502 的 HTML 錯誤頁。真實的前綴照西川查到的寫
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let id = fwd(&h.said())[0].0.clone();
    h.core.on_worker_line(res(&format!("FAIL {id} API error (attempt 1): request failed (code 502): HTML response: <html>502 Bad Gateway</html>")), T0 + 1000).await;
    let p = posts(&h);
    assert_eq!(p.len(), 1);
    let body = p[0]["body"].as_str().unwrap();
    // 這個測試台沒有載入引擎名單，找不到工作者實際的那家就寫「AI 服務」（有名單時寫 Gemini 等，見 fail_notice.rs 的單元測試）
    assert!(body.contains("#2 T-視窗甲 收到了，但 AI 服務 那邊暫時出錯（502），這一輪沒有處理，請稍後再點名。"), "{body}");
    assert!(!body.contains("沒有轉交") && !body.contains("html") && !body.contains('@'), "{body}");
    assert!(h.core.log.has("forward-fail kind=room"), "失敗次數照舊記");
}

#[tokio::test]
async fn 群組_轉交失敗通知有冷卻_通知本身被退不再通知_轉交逾時也通知() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let me = json!([{"member": "T~T-視窗甲", "read_seq": 1}]);
    let for_me = || json!({"forMe": {"T-視窗甲": true}});
    set_rooms(&h, vec![room(vec![rmsg(2, for_me()), rmsg(3, for_me())], me.clone())]);
    h.core.pull("test", T0).await;
    let ids = fwd(&h.said());
    h.core.on_worker_line(res(&format!("FAIL {} 原因", ids[0].0)), T0 + 1).await;
    h.core.on_worker_line(res(&format!("FAIL {} 原因", ids[1].0)), T0 + 2).await;
    assert_eq!(posts(&h).len(), 1, "冷卻內不再貼");
    assert!(h.core.log.has(&format!("forward-fail kind=room id={}", ids[1].0)), "次數照記");
    // 被退的是通知本身：不貼
    let notice = "（收發室）群組訊息 #3 沒有轉交給 別人，對方還沒看到。";
    set_rooms(&h, vec![room(vec![rmsg(2, for_me()), rmsg(3, for_me()), rmsg(4, json!({"forMe": {"T-視窗甲": true}, "body": notice}))], me.clone())]);
    let t1 = T0 + 700_000;
    h.core.pull("test", t1).await;
    let id4 = fwd(&h.said()).last().unwrap().0.clone();
    h.core.on_worker_line(res(&format!("FAIL {id4} 原因")), t1 + 1).await;
    assert_eq!(posts(&h).len(), 1, "通知被退不貼");
    assert!(h.core.log.has("itself a notice"));
    // 過了冷卻、一般訊息逾時沒轉成：貼一則，並帶上冷卻中略過的則數
    set_rooms(&h, vec![room(vec![rmsg(2, for_me()), rmsg(3, for_me()), rmsg(4, json!({"forMe": {"T-視窗甲": true}, "body": notice})), rmsg(5, for_me())], me)]);
    h.core.pull("test", t1 + 2).await;
    h.core.tick(t1 + 2 + 121_000).await;
    let p = posts(&h);
    assert_eq!(p.len(), 2);
    let body = p[1]["body"].as_str().unwrap();
    assert!(body.contains("#5") && body.contains("可能沒有轉交給 T-視窗甲") && !body.contains("對方還沒看到") && body.contains("另有 1 則"), "{body}");
    assert!(h.core.log.has("forward-fail kind=room-timeout"));
}

#[tokio::test]
async fn 群組_橋重啟後還在等的群組訊息回覆仍貼得回_群組項目寫進_pending_json() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let id = fwd(&h.said())[0].0.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(h.work.path().join("pending.json")).unwrap()).unwrap();
    assert_eq!(saved["pending"][0]["room"], json!({"id": "R1", "seq": 2, "window": "T-視窗甲", "member": "T~T-視窗甲"}), "與 Node 橋同格式，多一個成員欄位（舊程式讀取時忽略）");
    restart(&mut h, T0 + 5000).await;
    assert_eq!(h.core.pending.len(), 1);
    h.core.on_worker_line(res(&reply_block("T-視窗甲", "重啟後才回")), T0 + 6000).await;
    let p = posts(&h);
    assert_eq!((p.len(), p[0]["body"].as_str(), p[0]["from_agent"].as_str()), (1, Some("重啟後才回"), Some("T-視窗甲")));
}

#[tokio::test]
async fn 群組_節點本身的訊息_只交給設定的視窗_不在線就留著不前進_不丟給隨便一個視窗() {
    let mut h = harness(&[("T-乙", "idle")]).await; // 預設 T-甲 不在線
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"": true}}))], json!([{"member": "T", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty(), "T-乙 不是被指定的視窗，不能代收");
    assert_eq!(cursor_file(&h)["R1|T"].as_u64(), Some(1), "游標不前進");
    // 預設視窗在線：照舊交給它，附說明
    let mut g = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    set_rooms(&g, vec![room(vec![rmsg(2, json!({"forMe": {"": true}}))], json!([{"member": "T", "read_seq": 1}]))]);
    g.core.pull("test", T0).await;
    let f = fwd(&g.said());
    assert_eq!(f[0].1, "T-甲");
    assert!(f[0].2.contains("[收發室] 這封信沒有指定收件視窗，依設定交給你（T-甲）處理。"), "有說明：{}", f[0].2);
}

// ================================================================================================
// 群組順位延遲（#230）：同時被叫醒的 AI 依順位延遲，延遲後重看群組再轉交
// ================================================================================================

fn wake(rank: u64, total: u64, before: &[&str]) -> Value {
    json!({"rank": rank, "total": total, "before": before})
}
fn held_file(h: &H) -> Value {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join("rooms-held.json")).unwrap_or_else(|_| "[]".into())).unwrap()
}
fn room_with(h: &H, msgs: Vec<Value>) {
    set_rooms(h, vec![room(msgs, json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
}

#[tokio::test]
async fn 群組順位_第二順位先不轉交_到期才轉_期間不擋其他信_附上延遲期間新到的訊息() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(
        &h,
        vec![
            rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 3, &["正見（阿明）"])})),
            rmsg(3, json!({"forMe": {"T-視窗甲": true}})), // 沒有順位資訊（舊後台／單獨叫醒）＝立即
        ],
    );
    h.core.pull("test", T0).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1, "只有 #3 立即轉交；#2 排隊等 60 秒，沒有擋住 #3");
    assert!(f[0].2.starts_with("[群組 專案群] trust=member from=W/W-政策 #3 id="));
    assert_eq!(cursor_file(&h)["R1|T~T-視窗甲"].as_u64(), Some(3), "排隊的信先記起來，游標照常前進（不因延遲而重複轉交）");
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1, "排隊的信寫進 rooms-held.json");
    h.core.tick(T0 + 59_000).await;
    assert_eq!(fwd(&h.said()).len(), 1, "59 秒還不能轉");
    // 延遲期間另一位夥伴已回答同一件事
    let answered = rmsg(4, json!({"from": "W~W-正見", "from_name": "正見", "from_label": "正見（阿明）", "body": "我已經回答了", "forMe": {}}));
    room_with(&h, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 3, &["正見（阿明）"])})), rmsg(3, json!({})), answered]);
    h.core.tick(T0 + 60_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 2);
    let late = &f[1].2;
    assert!(late.starts_with("[群組 專案群] trust=member from=W/W-政策 #2 id="));
    assert!(late.contains("順位：你是第 2 順位（共 3 位被叫醒，前面順位：正見（阿明））"), "{late}");
    assert!(late.contains("---- 延遲期間新到的 2 則（舊→新）----
#3 政策：群組內文-3
#4 正見（阿明）：我已經回答了"), "{late}");
    // 重讀是從那則信之後起算、不帶 mark
    assert!(reads(&h).iter().any(|r| r["since"] == 1 && r["mark"].is_null() && r["as_agent"] == "T-視窗甲"));
    assert_eq!(held_file(&h).as_array().unwrap().len(), 0);
    let before = fwd(&h.said()).len();
    h.core.tick(T0 + 200_000).await;
    h.core.pull("test", T0 + 200_000).await;
    assert_eq!(fwd(&h.said()).len(), before, "不會重複轉交");
}

#[tokio::test]
async fn 群組_一輪只交一封_順位延遲到期時_worker_這一輪還沒結束就先不交_做完才交_不算失敗() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    room_with(
        &h,
        vec![
            rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 3, &["正見（阿明）"])})), // 排隊 60 秒
            rmsg(3, json!({"forMe": {"T-視窗甲": true}})),                                       // 立即
        ],
    );
    h.core.pull("test", T0).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1, "#3 立即轉交，這一輪開始");
    // #2 到期，但 worker 這一輪（#3）還沒結束：不交、仍留在排隊檔、不算轉交失敗
    h.core.tick(T0 + 60_000).await;
    assert_eq!(fwd(&h.said()).len(), 1, "這一輪還沒結束，不塞第二則");
    let held = held_file(&h);
    assert_eq!(held.as_array().unwrap().len(), 1, "還在排隊檔裡");
    assert!(held[0]["fails"].is_null() || held[0]["fails"].as_u64() == Some(0), "沒有被記成失敗：{held}");
    // #3 做完＝一輪結束：下一次 tick 才交 #2
    worker_ok(&mut h.core, &f[0].0, T0 + 61_000).await;
    h.core.tick(T0 + 62_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 2);
    assert!(f[1].2.starts_with("[群組 專案群] trust=member from=W/W-政策 #2 id="), "{}", f[1].2);
    assert_eq!(held_file(&h).as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn 群組順位_延遲是順位減一乘間隔_第一順位與沒有順位資訊不延遲_間隔設_0_關閉() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&h, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(3, 3, &["甲", "乙"])})), rmsg(3, json!({"forMe": {"T-視窗甲": true}, "wake": wake(1, 3, &[])}))]);
    h.core.pull("test", T0).await;
    assert_eq!(fwd(&h.said()).len(), 1, "第一順位（#3）立即");
    h.core.tick(T0 + 119_000).await;
    assert_eq!(fwd(&h.said()).len(), 1, "第三順位 119 秒還不能轉");
    h.core.tick(T0 + 120_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 2);
    assert!(f[1].2.contains("順位：你是第 3 順位（共 3 位被叫醒，前面順位：甲、乙）"));
    assert!(f[0].2.contains("順位：你是第 1 順位（共 3 位被叫醒）"));
    // 關閉（間隔 0）：第三順位也立即
    let mut g = harness(&[("T-視窗甲", "idle")]).await;
    g.core.cfg.room_stagger_ms = 0;
    room_with(&g, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(3, 3, &["甲", "乙"])}))]);
    g.core.pull("test", T0).await;
    assert_eq!(fwd(&g.said()).len(), 1);
    assert!(!g.work.path().join("rooms-held.json").exists());
    // 調整間隔（10 秒）：第二順位 10 秒到期
    let mut k = harness(&[("T-視窗甲", "idle")]).await;
    k.core.cfg.room_stagger_ms = 10_000;
    room_with(&k, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 2, &["甲"])}))]);
    k.core.pull("test", T0).await;
    k.core.tick(T0 + 9_999).await;
    assert!(k.said().is_empty());
    k.core.tick(T0 + 10_000).await;
    assert_eq!(fwd(&k.said()).len(), 1);
}

#[tokio::test]
async fn 群組順位_橋重啟後排隊的信不遺失_到期只轉一次_已轉交的重啟後不再重複() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&h, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 2, &["甲"])}))]);
    h.core.pull("test", T0).await;
    assert!(h.said().is_empty());
    restart(&mut h, T0 + 10_000).await;
    h.core.tick(T0 + 30_000).await;
    assert!(h.said().is_empty(), "重啟後還沒到期");
    h.core.pull("test", T0 + 31_000).await; // 游標已前進，不會再排一次
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1);
    h.core.tick(T0 + 60_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1);
    assert_eq!(f[0].0, room_uuid("R1", 2, "T~T-視窗甲"));
    worker_ok(&mut h.core, &f[0].0, T0 + 60_001).await;
    restart(&mut h, T0 + 70_000).await;
    h.core.tick(T0 + 200_000).await;
    h.core.pull("test", T0 + 200_000).await;
    assert_eq!(fwd(&h.said()).len(), 1, "重啟後不重複");
    // 到期前橋當機、到期時才起來：補轉一次
    let mut g = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&g, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 2, &["甲"])}))]);
    g.core.pull("test", T0).await;
    restart(&mut g, T0 + 500_000).await;
    g.core.tick(T0 + 500_000).await;
    assert_eq!(fwd(&g.said()).len(), 1);
}

#[tokio::test]
async fn 群組順位_到期時轉交失敗就留著稍後再試_不遺失() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    room_with(&h, vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}, "wake": wake(2, 2, &["甲"])}))]);
    h.core.pull("test", T0).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.tick(T0 + 60_000).await;
    assert!(h.said().is_empty() && h.core.pending.is_empty());
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1, "還留著");
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.tick(T0 + 61_000).await;
    assert!(h.said().is_empty(), "失敗後退避一小段時間才再試");
    h.core.tick(T0 + 100_000).await;
    assert_eq!(fwd(&h.said()).len(), 1);
    assert_eq!(held_file(&h).as_array().unwrap().len(), 0);
}

// ================================================================================================
// 孤兒清理（真的程序）
// ================================================================================================

/// 讓測試執行檔扮成「上一個橋」：啟動一個孫子程序（模擬被硬砍後留下的 worker）、印出它的 pid、自己馬上結束。
#[test]
fn fake_orphan_parent() {
    if std::env::var("ASN_FAKE_ORPHAN").ok().as_deref() != Some("1") {
        return;
    }
    let mut c = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.no_window().args(["/c", "ping -n 60 127.0.0.1 >nul"]);
        c
    } else {
        let mut c = std::process::Command::new("sleep");
        c.no_window().arg("60");
        c
    };
    // 跟父程序的主控台脫鉤（CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP），父程序結束時它才不會跟著走。
    // 不用 DETACHED_PROCESS：cmd 沒有主控台時，它開的 ping 會自己要一個新主控台，
    // 預設終端機是 Windows Terminal 時就冒出分頁，孤兒被收掉後還停在錯誤 0x800700e8 等人按 Enter。
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000 | 0x0000_0200);
    let child = c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap();
    // 第一行孫子（孤兒）的 pid、第二行自己（上一個橋）的 pid：Linux 上孤兒會改掛 init，從程序表讀不到原本的父 pid
    std::fs::write(std::env::var("ASN_ORPHAN_OUT").unwrap(), format!("{}
{}", child.id(), std::process::id())).unwrap();
    // 不等孫子：自己結束，孫子就成了孤兒
}

#[test]
fn 孤兒清理_上一個橋被硬砍後留下的_worker_被收掉_別的程序不碰() {
    let work = tempfile::tempdir().unwrap();
    let out_file = work.path().join("orphan-pid.txt");
    let st = std::process::Command::new(std::env::current_exe().unwrap())
        .no_window()
        .args(["--exact", "bridge::tests::rooms_launch::fake_orphan_parent", "--nocapture"])
        .env("ASN_FAKE_ORPHAN", "1")
        .env("ASN_ORPHAN_OUT", &out_file)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .expect("啟動假的上一個橋");
    assert!(st.success());
    let written = std::fs::read_to_string(&out_file).expect("假的上一個橋寫出孤兒 pid");
    let mut it = written.lines().map(|l| l.trim().parse::<u32>().unwrap());
    let (orphan, dead_parent) = (it.next().unwrap(), it.next().unwrap());
    let table = super::super::orphans::process_table();
    assert!(table.contains_key(&orphan), "孤兒還活著");
    assert!(!table.contains_key(&dead_parent), "它的父程序（上一個橋）已經結束");
    std::fs::write(super::super::orphans::last_file(work.path()), dead_parent.to_string()).unwrap();
    std::fs::write(super::super::lock::mailbox_pid_file(work.path()), orphan.to_string()).unwrap();
    // 另一個無關的程序（同樣記不到 mailbox.pid）不能被碰：用自己開的一個子程序當對照，記下它的 pid
    let mut bystander = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.no_window().args(["/c", "ping -n 30 127.0.0.1 >nul"]);
        c
    } else {
        let mut c = std::process::Command::new("sleep");
        c.no_window().arg("30");
        c
    }
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null())
    .spawn()
    .unwrap();
    let logs = super::super::orphans::cleanup_and_mark(work.path(), std::process::id(), super::super::orphans::process_table, super::super::orphans::kill_tree);
    let mut gone = false;
    for _ in 0..50 {
        if !crate::heartbeat::pid_alive(orphan) {
            gone = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let bystander_alive = bystander.try_wait().unwrap().is_none();
    // 收尾：只結束自己記下的程序
    let _ = bystander.kill();
    let _ = bystander.wait();
    if !gone {
        super::super::orphans::kill_tree(orphan);
    }
    assert!(gone, "孤兒 worker 被收掉。log={logs:?}");
    assert!(logs.iter().any(|l| l.contains(&format!("killed orphan pid={orphan}"))), "{logs:?}");
    assert!(bystander_alive, "沒有記在 mailbox.pid 的程序不碰");
    assert_eq!(std::fs::read_to_string(super::super::orphans::last_file(work.path())).unwrap(), std::process::id().to_string(), "記下自己的 pid");
}

// ================================================================================================
// 遠端開視窗
// ================================================================================================

/// 假的本機設定與假視窗程式：start 之後過 appear_after 毫秒，在 sessions 資料夾寫出新視窗的 session 檔
struct FakeEnv {
    /// 摘要的 `models`（#2353）；Null＝不回報
    models: Value,
    sessions: PathBuf,
    allow: Vec<PathBuf>,
    max_per_hour: u32,
    appear: bool,
    appear_after_ms: u64,
    fail_start: bool,
    config_err: Mutex<Option<String>>,
    /// 設定裡多放 grok（背景）與 pi（視窗）
    extra_profiles: bool,
    /// 背景夥伴排進佇列後引擎的處理結果（Some(Ok)＝記進名冊、Some(Err)＝記失敗、None＝沒人處理）
    bg_outcome: Option<Result<(), String>>,
    /// 引擎的處理先卡住：true 的時候，假引擎不開始算它那 80 毫秒、也不記進名冊，由測試自己放開。
    /// 測試要檢查「引擎還沒處理完的時候不能回報成功」時一定要用這個，不能靠假引擎的 80 毫秒計時（機器一忙，測試執行緒被卡過 80 毫秒就檢查不到「還沒處理完」）
    bg_hold: Arc<std::sync::atomic::AtomicBool>,
    /// 排佇列時就失敗（缺執行檔、未授權資料夾…）
    enq_err: Option<String>,
    enqueued: Mutex<Vec<(String, String, String)>>,
    /// 排佇列時帶進項目的型號（跟 enqueued 同一個順序）
    enqueued_models: Mutex<Vec<Option<String>>>,
    /// 假工作者啟動成功：引擎記進名冊後，把項目帶的型號照固定編號鍵記下（真的工作者在驅動啟動成功時才寫）
    bg_worker_records: bool,
    started: Mutex<Vec<(String, String, String)>>,
    /// start 時實際會執行的命令（取自本機設定，展開 {name} 後）
    commands: Mutex<Vec<(String, Vec<String>)>>,
    /// 這台電腦上還活著、但名單快取裡沒有的同名視窗（#654）
    live: Vec<String>,
    /// 這台 pi 列得出來的（提供者, 模型）（D2 #422）
    pi_list: Vec<(String, String)>,
    /// start 收到的 pi 參數
    pi_args: Mutex<Vec<Vec<String>>>,
    /// start 收到的型號（#2353）
    start_models: Mutex<Vec<Option<String>>>,
    /// 這台 agy 列得出來的型號；None＝讀不到清單
    agy_list: Option<Vec<String>>,
    /// 設定裡多放一個沒寫 engine 的自訂視窗設定（id＝custom）
    blank_engine: bool,
    /// asn終端（#931）：設定裡放 gemini／grok；同意、終端服務、CLI 偵測三個條件可隨時切換；start_term 收到的（工具, 名稱, 資料夾）
    term_profiles: bool, windowless: bool,   // windowless＝沒有視窗版（#2863 3c）
    term_consent: std::sync::atomic::AtomicBool,
    term_active: std::sync::atomic::AtomicBool,
    term_cli: std::sync::atomic::AtomicBool,
    term_fail: bool,
    term_started: Mutex<Vec<(String, String, String)>>,
    /// 讀畫面對各名字判斷的畫面代號（逾時訊息用）
    screens: Mutex<Vec<(String, &'static str)>>,
}
impl FakeEnv {
    fn new(sessions: &Path, allow: &Path) -> Arc<FakeEnv> {
        Arc::new(FakeEnv {
            models: Value::Null,
            sessions: sessions.to_path_buf(),
            allow: vec![canonical_launch_cwd(&allow.to_string_lossy()).unwrap()],
            max_per_hour: 6,
            appear: true,
            appear_after_ms: 0,
            fail_start: false,
            config_err: Mutex::new(None),
            extra_profiles: false,
            bg_outcome: None,
            bg_hold: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            enq_err: None,
            enqueued: Mutex::new(vec![]),
            enqueued_models: Mutex::new(vec![]),
            bg_worker_records: false,
            started: Mutex::new(vec![]),
            commands: Mutex::new(vec![]),
            live: vec![],
            pi_list: vec![],
            pi_args: Mutex::new(vec![]),
            start_models: Mutex::new(vec![]),
            agy_list: None,
            blank_engine: false,
            term_profiles: false, windowless: false,
            term_consent: std::sync::atomic::AtomicBool::new(false),
            term_active: std::sync::atomic::AtomicBool::new(false),
            term_cli: std::sync::atomic::AtomicBool::new(false),
            term_fail: false,
            term_started: Mutex::new(vec![]),
            screens: Mutex::new(vec![]),
        })
    }
    fn with(sessions: &Path, allow: &Path, f: impl FnOnce(&mut FakeEnv)) -> Arc<FakeEnv> {
        let mut e = Arc::try_unwrap(FakeEnv::new(sessions, allow)).ok().unwrap();
        f(&mut e);
        Arc::new(e)
    }
}
impl LaunchEnv for FakeEnv {
    fn windowless(&self) -> bool { self.windowless } fn models(&self) -> Value {
        self.models.clone()
    }
    fn screen_code(&self, name: &str) -> Option<&'static str> {
        self.screens.lock().unwrap().iter().find(|(n, _)| n == name).map(|(_, c)| *c)
    }
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        if let Some(e) = self.config_err.lock().unwrap().clone() {
            return Err(e);
        }
        let mut profiles = std::collections::HashMap::new();
        profiles.insert(
            "claude".to_string(),
            Profile { label: "Claude（互動視窗）".into(), command: "C:\\fake\\claude.exe".into(), args: vec!["-n".into(), "{name}".into(), "--remote-control".into(), "{name}".into()], engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() },
        );
        if self.extra_profiles {
            profiles.insert("grok".to_string(), Profile { label: "Grok（背景運行、內建通道）".into(), command: "C:\\fake\\grok.exe".into(), args: vec!["agent".into(), "stdio".into()], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() });
            profiles.insert("pi".to_string(), Profile { label: "pi（互動視窗）".into(), command: "C:\\fake\\pi.cmd".into(), args: vec![], engine: "pi".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        }
        if self.blank_engine {
            profiles.insert("custom".to_string(), Profile { label: "自訂".into(), command: "C:\\fake\\custom.exe".into(), args: vec!["-n".into(), "{name}".into()], engine: String::new(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        }
        if self.term_profiles {
            profiles.insert("grok".to_string(), Profile { label: "Grok（背景運行、內建通道）".into(), command: "C:\\fake\\grok.exe".into(), args: vec!["agent".into(), "stdio".into()], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() });
            profiles.insert("gemini".to_string(), Profile { label: "Gemini（背景運行、內建通道）".into(), command: "C:\\fake\\agy.exe".into(), args: vec![], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() });
        }
        Ok(LaunchConfig { profiles, cwd_allow: self.allow.clone(), max_per_hour: self.max_per_hour })
    }
    fn remote_consent(&self) -> bool {
        self.term_consent.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn term_service_active(&self) -> bool {
        self.term_active.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn term_cli_found(&self, _config: &LaunchConfig, _tool: &str) -> bool {
        self.term_cli.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn start_term(&self, _config: &LaunchConfig, tool: &str, name: &str, cwd: &str) -> Result<String, String> {
        self.term_started.lock().unwrap().push((tool.into(), name.into(), cwd.into()));
        if self.term_fail {
            return Err("WezTerm 開不起來".into());
        }
        Ok("t-1".into())
    }
    fn enqueue_background(&self, _config: &LaunchConfig, profile: &str, name: &str, cwd: &str, model: Option<&str>, work_dir: &Path) -> Result<(), String> {
        if let Some(e) = &self.enq_err {
            return Err(e.clone());
        }
        self.enqueued.lock().unwrap().push((profile.into(), name.into(), cwd.into()));
        self.enqueued_models.lock().unwrap().push(model.map(String::from));
        if let Some(o) = self.bg_outcome.clone() {
            let (wd, name, profile, cwd) = (work_dir.to_path_buf(), name.to_string(), profile.to_string(), cwd.to_string());
            let record = self.bg_worker_records.then(|| model.map(String::from)).flatten();
            let hold = self.bg_hold.clone();
            std::thread::spawn(move || {
                while hold.load(std::sync::atomic::Ordering::SeqCst) {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                std::thread::sleep(std::time::Duration::from_millis(80));
                match o {
                    Ok(()) => {
                        crate::bridge::engines::partner_queue::remember(&wd.join(crate::bridge::engines::partner_queue::PARTNERS_FILE), &name, &profile, &cwd, "k", None).unwrap();
                        if let Some(m) = record {
                            // 假工作者晚一點才啟動成功：報 ok 之後才記，驗證啟動端等得到
                            std::thread::sleep(std::time::Duration::from_millis(60));
                            let _ = crate::bridge::engines::acp_models::set(&wd.join(crate::bridge::engines::acp_models::MODELS_FILE), &worker_key("k"), &m);
                        }
                    }
                    Err(e) => crate::bridge::engines::partner_queue::record_failure(&wd, &name, &profile, &e),
                }
            });
        }
        Ok(())
    }
    fn live_window(&self, _engine: &str, name: &str) -> bool {
        self.live.iter().any(|n| n == name)
    }
    fn claude_same_window(&self, _engine: &str, name: &str) -> Option<String> {
        self.live.iter().find(|n| crate::bridge::name_gate::claude_only_same(n, name)).map(|n| format!("另一個視窗現在叫「{n}」，Claude 會把它和「{name}」當成同一個名字，請換一個名字"))
    }
    fn pi_listed(&self, provider: &str, model: &str) -> bool {
        self.pi_list.iter().any(|(p, m)| p == provider && m == model)
    }
    fn agy_model_listed(&self, model: &str) -> Result<bool, String> {
        match &self.agy_list {
            Some(l) => Ok(l.iter().any(|m| m == model)),
            None => Err(launcher::AGY_LIST_UNREADABLE.into()),
        }
    }
    fn start(&self, config: &LaunchConfig, profile: &str, name: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
        self.pi_args.lock().unwrap().push(pi_args.to_vec());
        self.start_models.lock().unwrap().push(model.map(String::from));
        let (cmd, args, _) = build_spawn_spec(config, &LaunchReq { profile, name, cwd: cwd.to_string() })?;
        self.commands.lock().unwrap().push((cmd, args));
        self.started.lock().unwrap().push((profile.into(), name.into(), cwd.into()));
        if self.fail_start {
            return Err("找不到執行檔".into());
        }
        if self.appear {
            let (dir, name, ms) = (self.sessions.clone(), name.to_string(), self.appear_after_ms);
            let n = self.started.lock().unwrap().len() as u32;
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                put_session(&dir, 6000 + n, &name, "idle", 500);
            });
        }
        Ok(4242)
    }
}

struct LH {
    h: H,
    env: Arc<FakeEnv>,
    rx: UnboundedReceiver<Launched>,
    proj: tempfile::TempDir,
    l: Arc<Launcher>,
}

async fn lharness(make: impl FnOnce(&Path, &Path) -> Arc<FakeEnv>, timing: (u64, u64, u64)) -> LH { lharness_grace(make, timing, timing.1.min(10_000)).await }
async fn lharness_grace(make: impl FnOnce(&Path, &Path) -> Arc<FakeEnv>, timing: (u64, u64, u64), bg_model_grace_ms: u64) -> LH {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let proj = tempfile::tempdir().unwrap();
    let env = make(h.sessions.path(), proj.path());
    let relay = Arc::new(Relay::new(h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let sessions = h.sessions.path().to_path_buf();
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(super::super::roster::read_sessions(&sessions, |p| p < 90_000, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
    let (l, rx) = Launcher::new_with_grace(relay, h.core.log.clone(), h.work.path().to_path_buf(), env.clone(), names, timing, bg_model_grace_ms);
    h.core.set_launcher(l.clone());
    LH { h, env, rx, proj, l }
}
fn lreq(n: u32, name: &str, cwd: &Path, extra: Value) -> Value {
    let mut v = json!({"id": uid(n), "requested_by": "PC1", "profile": "claude", "name": name, "cwd": cwd.display().to_string(), "first_message": null});
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}
fn results(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().launch_results.clone()
}
async fn wait_until(f: impl Fn() -> bool) {
    let t = std::time::Instant::now();
    while !f() && t.elapsed() < std::time::Duration::from_secs(10) {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(f(), "條件在 10 秒內沒達成");
}

#[tokio::test]
async fn 名單的_launcher_帶_models_與共用_wire_樣本逐字相同_沒回報就沒有這個鍵_沒設定仍是_null() {
    const WIRE: &str = include_str!("../../../../../shared/test-vectors/launcher-models-wire.json");
    let sample = serde_json::from_str::<Value>(WIRE).unwrap()["models"].clone();
    // 環境回報了：名單 body 的 launcher.models 與樣本逐字相同；其餘欄位照舊
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.models = sample.clone()), (30_000, 60_000, 20)).await;
    l.h.core.refresh_roster(T0).await;
    let launcher = l.h.fr.rosters().last().unwrap()["launcher"].clone();
    assert_eq!(launcher["models"], sample);
    assert!(launcher["profiles"].is_array() && launcher["cwd_allow"].is_array() && launcher["max_per_hour"] == 6);
    assert!(!launcher.to_string().contains("\"reason\""), "上傳的摘要沒有 reason");
    // 環境不回報（舊行為）：launcher 沒有 models 這個鍵
    let mut l2 = lharness(|s, p| FakeEnv::new(s, p), (30_000, 60_000, 20)).await;
    l2.h.core.refresh_roster(T0).await;
    assert!(l2.h.fr.rosters().last().unwrap()["launcher"].get("models").is_none());
    // 沒有可用設定：launcher 仍是 null，不帶 models
    let mut l3 = lharness(|s, p| FakeEnv::with(s, p, |e| e.models = sample.clone()), (30_000, 60_000, 20)).await;
    *l3.env.config_err.lock().unwrap() = Some(launcher::NO_CONFIG.into());
    l3.h.core.refresh_roster(T0).await;
    assert_eq!(l3.h.fr.rosters().last().unwrap()["launcher"], Value::Null);
}

// ---- asn終端（#931）：gemini-term／grok-term ----

fn term_env(s: &Path, p: &Path, f: impl FnOnce(&mut FakeEnv)) -> Arc<FakeEnv> {
    FakeEnv::with(s, p, |e| {
        e.term_profiles = true;
        e.term_consent = std::sync::atomic::AtomicBool::new(true);
        e.term_active = std::sync::atomic::AtomicBool::new(true);
        e.term_cli = std::sync::atomic::AtomicBool::new(true);
        f(e);
    })
}
fn flag(b: &std::sync::atomic::AtomicBool, v: bool) {
    b.store(v, std::sync::atomic::Ordering::SeqCst);
}
fn term_ids(h: &H) -> Vec<String> {
    let rosters = h.fr.rosters();
    rosters.last().unwrap()["launcher"]["profiles"].as_array().map(|a| a.iter().filter(|p| p["mode"] == "term").map(|p| p["id"].as_str().unwrap().to_string()).collect()).unwrap_or_default()
}
fn log_status(h: &H) -> Vec<String> {
    let log = std::fs::read_to_string(h.work.path().join("launch.log")).unwrap_or_default();
    log.lines().map(|x| serde_json::from_str::<Value>(x).unwrap()["status"].as_str().unwrap().to_string()).collect()
}

#[test]
fn 遠端只認兩個固定的終端_id_其他自訂_id_一律不是終端() {
    assert_eq!(launcher::remote_term_tool("gemini-term"), Some("agy"));
    assert_eq!(launcher::remote_term_tool("grok-term"), Some("grok"));
    for id in ["agy", "grok", "gemini", "Gemini-term", "gemini-term ", "gemini-term2", "term", "claude", "bg", ""] {
        assert_eq!(launcher::remote_term_tool(id), None, "{id}");
    }
}

#[tokio::test]
async fn 遠端終端_摘要只在同意_服務在用_偵測得到_cli_三者都成立時才帶_條件消失下一次就拿掉() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    l.h.core.refresh_roster(T0).await;
    assert_eq!(term_ids(&l.h), vec!["gemini-term", "grok-term"]);
    let rosters = l.h.fr.rosters();
    let rows = rosters.last().unwrap()["launcher"]["profiles"].as_array().unwrap().clone();
    let g = rows.iter().find(|p| p["id"] == "gemini-term").unwrap();
    let k = rows.iter().find(|p| p["id"] == "grok-term").unwrap();
    assert_eq!(*g, json!({"id": "gemini-term", "label": "Gemini（asn終端）", "engine": "agy", "mode": "term"}));
    assert_eq!(*k, json!({"id": "grok-term", "label": "Grok（asn終端）", "engine": "grok", "mode": "term"}));
    assert!(!rosters.last().unwrap().to_string().contains("agy.exe"), "摘要不含指令");
    // 終端服務關掉：下一次摘要就沒有
    flag(&l.env.term_active, false);
    l.h.core.refresh_roster(T0 + 1).await;
    assert!(term_ids(&l.h).is_empty());
    flag(&l.env.term_active, true);
    l.h.core.refresh_roster(T0 + 2).await;
    assert_eq!(term_ids(&l.h).len(), 2);
    // 沒同意
    flag(&l.env.term_consent, false);
    l.h.core.refresh_roster(T0 + 3).await;
    assert!(term_ids(&l.h).is_empty());
    flag(&l.env.term_consent, true);
    // 偵測不到 CLI
    flag(&l.env.term_cli, false);
    l.h.core.refresh_roster(T0 + 4).await;
    assert!(term_ids(&l.h).is_empty());
}

#[tokio::test]
async fn 遠端開終端_gemini_term_用_agy_只帶工具_名稱_資料夾_不走開視窗也不排佇列_紀錄與回報同視窗() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term", "command": "calc.exe", "args": ["x"]})));
    l.h.fr.st.lock().unwrap().launches.push(lreq(2, "T-終端2", &cwd, json!({"profile": "grok-term"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-終端1 已在 asn終端開啟"}), json!({"id": uid(2), "status": "ok", "detail": "T-終端2 已在 asn終端開啟"})]);
    let canon = canonical_launch_cwd(&cwd.to_string_lossy()).unwrap().to_string_lossy().into_owned();
    assert_eq!(*l.env.term_started.lock().unwrap(), vec![("agy".to_string(), "T-終端1".to_string(), canon.clone()), ("grok".to_string(), "T-終端2".to_string(), canon)]);
    assert!(l.env.started.lock().unwrap().is_empty() && l.env.enqueued.lock().unwrap().is_empty(), "不走開視窗也不排佇列");
    assert_eq!(log_status(&l.h), vec!["spawned", "ok", "spawned", "ok"], "紀錄與視窗路徑一樣有 spawned、ok");
    assert!(l.h.work.path().join("launch-history.json").exists(), "算進每小時次數");
}

#[tokio::test]
async fn 遠端開終端_執行前再驗三個條件_任一個不成立就拒絕並留失敗紀錄() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    // 服務在執行前關掉（摘要先前帶過也不算數）
    l.h.core.refresh_roster(T0).await;
    assert_eq!(term_ids(&l.h).len(), 2);
    flag(&l.env.term_active, false);
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0).await;
    flag(&l.env.term_active, true);
    flag(&l.env.term_consent, false);
    l.h.fr.st.lock().unwrap().launches.push(lreq(2, "T-終端2", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0 + 1).await;
    flag(&l.env.term_consent, true);
    flag(&l.env.term_cli, false);
    l.h.fr.st.lock().unwrap().launches.push(lreq(3, "T-終端3", &cwd, json!({"profile": "grok-term"})));
    l.h.core.pull("bell", T0 + 2).await;
    let r = results(&l.h);
    assert_eq!(r.len(), 3);
    assert!(r.iter().all(|x| x["status"] == "failed"), "{r:?}");
    assert_eq!(r[0]["detail"], launcher::TERM_NO_SERVICE);
    assert_eq!(r[1]["detail"], launcher::TERM_NO_CONSENT);
    assert_eq!(r[2]["detail"], "這台電腦找不到 grok");
    assert!(l.env.term_started.lock().unwrap().is_empty());
    assert_eq!(log_status(&l.h), vec!["failed", "failed", "failed"]);
    assert!(!l.h.work.path().join("launch-history.json").exists(), "沒開就不計入每小時次數");
}

#[tokio::test]
async fn 遠端開終端_既有檢查照舊_資料夾白名單_重名_名字格式_每小時上限_多帶模型或第一句話一律拒絕() {
    let mut l = lharness(|s, p| term_env(s, p, |e| e.max_per_hour = 1), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    let outside = tempfile::tempdir().unwrap();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-終端1", outside.path(), json!({"profile": "gemini-term"})));
        st.launches.push(lreq(2, "t-甲", &cwd, json!({"profile": "gemini-term"})));
        st.launches.push(lreq(3, "a&calc", &cwd, json!({"profile": "gemini-term"})));
        st.launches.push(lreq(4, "T-終端4", &cwd, json!({"profile": "gemini-term", "pi_provider": "x", "pi_model": "y"})));
        st.launches.push(lreq(5, "T-終端5", &cwd, json!({"profile": "gemini-term", "first_message": "嗨"})));
        st.launches.push(lreq(6, "T-終端6", &cwd.join(".."), json!({"profile": "grok-term"})));
    }
    l.h.core.pull("bell", T0).await;
    let r = results(&l.h);
    assert_eq!(r.len(), 6);
    assert!(r.iter().all(|x| x["status"] == "failed"), "{r:?}");
    let detail = |n: u32| r.iter().find(|x| x["id"] == uid(n).as_str()).unwrap()["detail"].as_str().unwrap().to_string();
    assert!(detail(1).contains("不在允許清單"));
    assert!(detail(2).contains("已經有叫「t-甲」的視窗"));
    assert!(detail(3).contains("視窗名格式不對"));
    assert_eq!(detail(4), launcher::TERM_EXTRA);
    assert_eq!(detail(5), launcher::TERM_EXTRA);
    assert!(detail(6).contains("不在允許清單"));
    assert!(l.env.term_started.lock().unwrap().is_empty(), "一個都不能開");
    // 上限 1：第一個過，第二個超過
    l.h.fr.st.lock().unwrap().launches.push(lreq(7, "T-終端7", &cwd, json!({"profile": "gemini-term"})));
    l.h.fr.st.lock().unwrap().launches.push(lreq(8, "T-終端8", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0 + 1).await;
    let r = results(&l.h);
    assert_eq!(r[6]["status"], "ok");
    assert!(r[7]["detail"].as_str().unwrap().contains("超過上限"), "{r:?}");
    assert_eq!(l.env.term_started.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn 遠端開終端_終端開不起來回報_failed_並留紀錄() {
    let mut l = lharness(|s, p| term_env(s, p, |e| e.term_fail = true), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "failed", "detail": "開不起來：WezTerm 開不起來"})]);
    assert_eq!(log_status(&l.h), vec!["failed"]);
}

#[test]
fn 守門_遠端終端路徑不碰本機授權與本機開窗入口_start_term_只收工具_名稱_資料夾() {
    let launcher_src = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs"));
    assert!(!launcher_src.contains("grant_local_cwd"), "遠端不能替資料夾補授權");
    assert!(launcher_src.contains("fn start_term(&self, _config: &LaunchConfig, _tool: &str, _name: &str, _cwd: &str) -> Result<String, String>"), "start_term 只收 config、tool、name、cwd");
    assert!(launcher_src.contains("fn start_term(&self, config: &LaunchConfig, tool: &str, name: &str, cwd: &str) -> Result<String, String>"));
    let term_src = crate::settings::src_scan::module_source("launch/term.rs");
    let body = term_src.split("pub fn start_remote(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(!body.contains("grant_local_cwd"), "{body}");
    assert!(body.contains("terms.start(tool, cwd, config)"), "只把 tool、cwd、設定交給 TermService::start");
    // begin_term 開終端只呼叫 env.start_term，不碰 env.start／enqueue_background
    let bt = launcher_src.split("async fn begin_term(").nth(1).unwrap().split("async fn wait_for_background(").next().unwrap();
    assert!(bt.contains("env.start_term(&cfg, tool, &n2, &cwd)") && !bt.contains("env.start(") && !bt.contains("enqueue_background"));
}

#[tokio::test]
async fn 遠端開視窗_取走_開視窗_出現在名單_回報_ok_名單附摘要_第一句話經收發室送進新視窗() {
    let mut l = lharness(|s, p| FakeEnv::new(s, p), (30_000, 60_000, 20)).await;
    // 遠端請求夾帶 command／args／env 欄位：一律不採用，開出來的命令只來自本機設定
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(7, "T-英雄-2", &cwd, json!({"first_message": "先讀交接檔", "command": "calc.exe", "args": ["/c", "evil"], "env": {"X": "1"}})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(7), "status": "ok", "detail": "T-英雄-2 已開啟"})]);
    let started = l.env.started.lock().unwrap().clone();
    assert_eq!(started.len(), 1);
    assert_eq!((started[0].0.as_str(), started[0].1.as_str()), ("claude", "T-英雄-2"));
    assert_eq!(l.env.commands.lock().unwrap()[0], ("C:\\fake\\claude.exe".to_string(), ["-n", "T-英雄-2", "--remote-control", "T-英雄-2"].map(String::from).to_vec()), "命令只來自本機設定");
    // 視窗出現後：事件交回核心 → 刷新名單 → 第一句話當成 owner 來信送進新視窗
    let ev = tokio::time::timeout(std::time::Duration::from_secs(5), l.rx.recv()).await.unwrap().unwrap();
    assert_eq!((ev.id.as_str(), ev.name.as_str(), ev.requested_by.as_str(), ev.first_message.as_deref()), (uid(7).as_str(), "T-英雄-2", "PC1", Some("先讀交接檔")));
    l.h.core.on_launched(ev, T0 + 100).await;
    let f = fwd(&l.h.said());
    assert_eq!(f.len(), 1);
    assert_eq!((f[0].0.as_str(), f[0].1.as_str()), (uid(7).as_str(), "T-英雄-2"));
    assert!(f[0].2.starts_with("[RELAY 來信] trust=owner from=PC1/ to=T-英雄-2 id="), "{}", f[0].2);
    assert!(f[0].2.contains("先讀交接檔"));
    // 名單：新視窗在上面；launcher 摘要有 profile／cwd／上限，沒有指令
    let rosters = l.h.fr.rosters();
    let last = rosters.last().unwrap();
    assert!(last["agents"].as_array().unwrap().iter().any(|a| a["name"] == "T-英雄-2"), "新視窗要出現在名單上");
    let cwd_norm = crate::launch::cwds::norm_path(&canonical_launch_cwd(&cwd.to_string_lossy()).unwrap().to_string_lossy()).unwrap();
    assert_eq!(last["launcher"], json!({"profiles": [{"id": "claude", "label": "Claude（互動視窗）", "engine": "claude", "mode": "window"}], "cwd_allow": [cwd_norm], "max_per_hour": 6, "launch_model": true}));
    // 開放中：原因要送 null（才會清掉後台舊值），平台照送
    assert_eq!(last["launch_closed_reason"], Value::Null);
    assert_eq!(last["platform"], json!(crate::relay::platform_name()));
    assert!(!rosters.iter().any(|r| r.to_string().contains("fake\\\\claude") || r.to_string().contains("remote-control")), "名單不含指令");
    // 紀錄
    let log = std::fs::read_to_string(l.h.work.path().join("launch.log")).unwrap();
    let st: Vec<String> = log.lines().map(|x| serde_json::from_str::<Value>(x).unwrap()["status"].as_str().unwrap().to_string()).collect();
    assert_eq!(st, vec!["spawned", "ok"]);
}

#[tokio::test]
async fn 遠端開視窗_驗不過就不開_cwd不在白名單_重名_沒有這個設定_名字格式_同一筆只處理一次() {
    let mut l = lharness(|s, p| FakeEnv::new(s, p), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    let outside = tempfile::tempdir().unwrap();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-新1", outside.path(), json!({})));
        st.launches.push(lreq(2, "t-甲", &cwd, json!({})));                    // 與現有視窗 T-甲 重名（不分大小寫）
        st.launches.push(lreq(3, "T-新3", &cwd, json!({"profile": "evil"})));
        st.launches.push(lreq(3, "T-新3", &cwd, json!({"profile": "evil"})));  // 同一筆 id 再來一次
        st.launches.push(lreq(4, "a&calc", &cwd, json!({})));
        st.launches.push(lreq(5, "-rf", &cwd, json!({})));
        st.launches.push(lreq(6, "T-新6", &cwd.join(".."), json!({})));        // 想用 .. 跳出白名單
    }
    l.h.core.pull("bell", T0).await;
    let r = results(&l.h);
    assert_eq!(r.len(), 7 - 1, "每筆 id 只回報一次：{r:?}");
    assert!(r.iter().all(|x| x["status"] == "failed"));
    let detail = |n: u32| r.iter().find(|x| x["id"] == uid(n).as_str()).unwrap()["detail"].as_str().unwrap().to_string();
    assert!(detail(1).contains("不在允許清單"));
    assert!(detail(2).contains("已經有叫「t-甲」的視窗"));
    assert!(detail(3).contains("沒有這個啟動設定"));
    assert!(detail(4).contains("視窗名格式不對") && detail(5).contains("視窗名格式不對"));
    assert!(detail(6).contains("不在允許清單"));
    assert!(l.env.started.lock().unwrap().is_empty(), "一個都不能開");
    assert!(!l.h.work.path().join("launch-history.json").exists(), "沒開就不計入每小時次數");
}

#[tokio::test]
async fn 遠端開視窗_開不起來回報_failed_本機沒有啟動設定回報原因_名單的_launcher_是_null() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.fail_start = true), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-新1", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "failed", "detail": "開不起來：找不到執行檔"})]);
    // 沒有可用設定（沒同意、沒有 launcher.json）
    *l.env.config_err.lock().unwrap() = Some(launcher::NO_CONFIG.into());
    l.h.fr.st.lock().unwrap().launches.push(lreq(2, "T-新2", &cwd, json!({})));
    l.h.core.pull("bell", T0 + 1).await;
    assert_eq!(results(&l.h)[1], json!({"id": uid(2), "status": "failed", "detail": launcher::NO_CONFIG}));
    l.h.core.refresh_roster(T0 + 2).await;
    assert_eq!(l.h.fr.rosters().last().unwrap()["launcher"], Value::Null, "沒有設定就送 null，仲介會清掉，別台不顯示開新夥伴");
    // 同一份名單帶平台與說清楚的原因（兩鍵一起送；launcher 仍是 null）
    let last = l.h.fr.rosters().last().unwrap().clone();
    assert_eq!(last["launch_closed_reason"], json!(launcher::CLOSED_NO_CONSENT));
    assert_eq!(last["platform"], json!(crate::relay::platform_name()));
    // 原因不明（launcher.json 壞掉等）：原因送 null，前端顯示泛用說法
    *l.env.config_err.lock().unwrap() = Some("launcher.json 壞了".into());
    l.h.core.refresh_roster(T0 + 3).await;
    let last = l.h.fr.rosters().last().unwrap().clone();
    assert_eq!(last["launch_closed_reason"], Value::Null);
    assert_eq!(last["platform"], json!(crate::relay::platform_name()));
}

#[tokio::test]
async fn 遠端開視窗_逾時時讀到信任資料夾或略過權限畫面_回對應說明_沒讀到維持原句() {
    for (code, want) in [("trust", crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("T-卡1"))), ("bypass_warning", crate::launch::stuck_notice::bypass_message(&crate::partner::id::DisplayName::new("T-卡1")))] {
        let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.appear = false; e.screens.lock().unwrap().push(("T-卡1".into(), code)); }), (100, 400, 20)).await;
        let cwd = l.proj.path().to_path_buf();
        l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-卡1", &cwd, json!({})));
        l.h.core.pull("bell", T0).await;
        wait_until(|| !results(&l.h).is_empty()).await;
        let r = results(&l.h);
        assert_eq!((r[0]["status"].as_str(), r[0]["detail"].as_str()), (Some("unconfirmed"), Some(want.as_str())));
    }
}

#[tokio::test]
async fn 遠端開視窗_太久沒出現先回_unconfirmed_之後出現再補_ok() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.appear_after_ms = 400), (150, 5_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-新1", &cwd, json!({"first_message": "嗨"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| results(&l.h).len() >= 2).await;
    let r = results(&l.h);
    assert_eq!((r[0]["status"].as_str(), r[0]["detail"].as_str()), (Some("unconfirmed"), Some(launcher::TRUST_HINT.as_str())));
    assert_eq!(r[1]["status"], "ok");
    assert_eq!(l.rx.recv().await.unwrap().name, "T-新1");
    // 一直沒出現：放棄，不回 ok
    let mut g = lharness(|s, p| FakeEnv::with(s, p, |e| e.appear = false), (50, 300, 20)).await;
    let cwd = g.proj.path().to_path_buf();
    g.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-新1", &cwd, json!({})));
    g.h.core.pull("bell", T0).await;
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    assert_eq!(results(&g.h).iter().map(|x| x["status"].as_str().unwrap()).collect::<Vec<_>>(), vec!["unconfirmed", "unconfirmed"]);
    assert!(g.h.core.log.has("gave-up") || std::fs::read_to_string(g.h.work.path().join("launch.log")).unwrap().contains("gave-up"));
}

#[tokio::test]
async fn 遠端開視窗_每小時上限_存在_launch_history_json_重啟也算() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.max_per_hour = 2), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    std::fs::write(l.h.work.path().join("launch-history.json"), json!([now - 1000, now - 4_000_000]).to_string()).unwrap();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-新1", &cwd, json!({})));
        st.launches.push(lreq(2, "T-新2", &cwd, json!({})));
    }
    l.h.core.pull("bell", T0).await;
    wait_until(|| results(&l.h).len() >= 2).await;
    let r = results(&l.h);
    let mut st: Vec<&str> = r.iter().map(|x| x["status"].as_str().unwrap()).collect();
    st.sort();
    assert_eq!(st, vec!["failed", "ok"], "一小時前的不算，剩一個名額");
    assert!(r.iter().find(|x| x["status"] == "failed").unwrap()["detail"].as_str().unwrap().contains("超過上限"));
    assert_eq!(l.env.started.lock().unwrap().len(), 1);
    let h2: Vec<u64> = serde_json::from_str(&std::fs::read_to_string(l.h.work.path().join("launch-history.json")).unwrap()).unwrap();
    assert_eq!(h2.len(), 2, "一小時前的被清掉，新開的記上去");
}

#[tokio::test]
async fn 遠端開視窗_名單上沒有但本機還活著的同名視窗_回報已在跑_不開第二個_不佔每小時上限() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.live = vec!["T-活著".into()]; }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-活著", &cwd, json!({})));
        st.launches.push(lreq(2, "T-新來的", &cwd, json!({})));
    }
    l.h.core.pull("bell", T0).await;
    wait_until(|| results(&l.h).len() == 2).await;
    let r = results(&l.h);
    let of = |n: u32| r.iter().find(|x| x["id"] == uid(n).as_str()).unwrap().clone();
    assert_eq!(of(1), json!({"id": uid(1), "status": "failed", "detail": "已經有叫「T-活著」的視窗在跑"}));
    assert_eq!(of(2)["status"], "ok", "別的名字照常開");
    let started = l.env.started.lock().unwrap().clone();
    assert_eq!(started.iter().map(|s| s.1.as_str()).collect::<Vec<_>>(), ["T-新來的"], "同名的不能開第二個");
    // 擋下的不算開過：每小時上限只記實際開的那一個
    let hist: Vec<u64> = serde_json::from_str(&std::fs::read_to_string(l.h.work.path().join("launch-history.json")).unwrap()).unwrap();
    assert_eq!(hist.len(), 1);
}

#[tokio::test]
async fn _2498_遠端開視窗_活視窗現名只差空格與連字號_回報原因_不開第二個() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.live = vec!["my partner".into()]; }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "my-partner", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| results(&l.h).len() == 1).await;
    let r = results(&l.h)[0].clone();
    assert_eq!(r["status"], "failed");
    let d = r["detail"].as_str().unwrap();
    assert!(d.contains("「my partner」") && d.contains("當成同一個名字") && d.ends_with("請換一個名字"), "{d}");
    assert!(l.env.started.lock().unwrap().is_empty(), "不開第二個");
}

#[tokio::test]
async fn 遠端開視窗_背景夥伴不在這裡查同名活視窗_交給引擎佇列() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.extra_profiles = true; e.live = vec!["小格".into()]; e.bg_outcome = Some(Ok(())); }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(l.env.enqueued.lock().unwrap().len(), 1, "背景夥伴照常排進佇列");
    assert!(!results(&l.h)[0]["detail"].as_str().unwrap().contains("在跑"));
    let _ = &mut l;
}

#[test]
fn 守門_遠端開窗先即時查同名活視窗_用本機開窗同一套查法_在記開窗次數之前() {
    let src = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs"));
    assert!(src.contains("crate::launch::console::live_partner_pid(engine, name).is_some()"), "要用 #653 本機開窗同一套 live_partner_pid（含程序編號重用核對）");
    let begin = src.find("async fn begin(").unwrap();
    let check = src[begin..].find("env1.live_window(").expect("遠端開窗前要查同名活視窗");
    let hist = src[begin..].find("self.write_history(").unwrap();
    assert!(check < hist, "要在記每小時開窗次數之前查，擋下的不算");
}

#[tokio::test]
async fn 遠端開視窗_兩個同名請求同時在等時第二個算重名() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.appear = false), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-同名", &cwd, json!({})));
        st.launches.push(lreq(2, "t-同名", &cwd, json!({})));
    }
    l.h.core.pull("bell", T0).await;
    let r = results(&l.h);
    assert_eq!(r.len(), 1);
    assert!(r[0]["detail"].as_str().unwrap().contains("已經有叫"));
    assert_eq!(l.env.started.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn 遠端開背景夥伴_grok_排佇列_等引擎記進名冊才回_ok_不走開視窗_第一句話照送() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.extra_profiles = true; e.bg_outcome = Some(Ok(())); e.bg_hold.store(true, std::sync::atomic::Ordering::SeqCst); }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok", "first_message": "你好", "command": "calc.exe"})));
    l.h.core.pull("bell", T0).await;
    // 引擎先被卡住（不靠它的計時）：不管機器多忙，這一刻引擎一定還沒處理完
    assert!(results(&l.h).is_empty(), "排進佇列只是開始，引擎還沒處理完不能回報成功");
    l.env.bg_hold.store(false, std::sync::atomic::Ordering::SeqCst);   // 放開，引擎才開始處理
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "ok", "detail": "小格 已開啟"})]);
    assert_eq!(l.env.enqueued.lock().unwrap().len(), 1);
    let q = l.env.enqueued.lock().unwrap().clone();
    assert_eq!((q[0].0.as_str(), q[0].1.as_str()), ("grok", "小格"));
    assert!(l.env.started.lock().unwrap().is_empty(), "背景夥伴不開視窗");
    let ev = tokio::time::timeout(std::time::Duration::from_secs(5), l.rx.recv()).await.unwrap().unwrap();
    assert_eq!((ev.name.as_str(), ev.first_message.as_deref()), ("小格", Some("你好")));
}

#[tokio::test]
async fn 遠端開背景夥伴_失敗回中文原因_排佇列就失敗_引擎消化失敗_都不算成功() {
    // 排佇列前就驗不過（缺執行檔）
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.extra_profiles = true; e.enq_err = Some("這台電腦找不到「grok」的執行檔（grok.exe），請先安裝後再試".into()); }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "failed", "detail": "開不起來：這台電腦找不到「grok」的執行檔（grok.exe），請先安裝後再試"})]);
    assert!(l.rx.try_recv().is_err());
    // 引擎消化時失敗（名字重複）
    let mut g = lharness(|s, p| FakeEnv::with(s, p, |e| { e.extra_profiles = true; e.bg_outcome = Some(Err("已經有叫「小格」的工作者".into())); }), (30_000, 60_000, 20)).await;
    let cwd = g.proj.path().to_path_buf();
    g.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok"})));
    g.h.core.pull("bell", T0).await;
    wait_until(|| !results(&g.h).is_empty()).await;
    assert_eq!(results(&g.h), vec![json!({"id": uid(1), "status": "failed", "detail": "開不起來：已經有叫「小格」的工作者"})]);
    assert!(g.rx.try_recv().is_err(), "失敗不通知核心送第一句話");
}

#[tokio::test]
async fn 遠端開背景夥伴_引擎一直沒處理先回_unconfirmed_並講原因() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.extra_profiles = true), (100, 400, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok"})));
    l.h.core.pull("bell", T0).await;
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    let r = results(&l.h);
    assert_eq!(r.iter().map(|x| x["status"].as_str().unwrap()).collect::<Vec<_>>(), vec!["unconfirmed"]);
    assert_eq!(r[0]["detail"], launcher::BG_HINT);
}

#[tokio::test]
async fn 遠端開_pi_走視窗啟動_不排佇列_沒出現時提示講_pi_的狀況() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.extra_profiles = true), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h)[0]["status"], "ok");
    assert_eq!(l.env.started.lock().unwrap()[0].0, "pi");
    assert!(l.env.enqueued.lock().unwrap().is_empty());
    let _ = l.rx.recv().await;
    let mut g = lharness(|s, p| FakeEnv::with(s, p, |e| { e.extra_profiles = true; e.appear = false; }), (50, 300, 20)).await;
    let cwd = g.proj.path().to_path_buf();
    g.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi"})));
    g.h.core.pull("bell", T0).await;
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    assert_eq!(results(&g.h)[0]["detail"], launcher::PI_HINT);
}

#[tokio::test]
async fn 遠端開_pi_帶提供者與模型_只收這台列得出來的_舊版沒帶照舊() {
    let listed = |e: &mut FakeEnv| {
        e.extra_profiles = true;
        e.pi_list = vec![("minimax".into(), "MiniMax-M3.1-Flash".into())];
    };
    let mut l = lharness(|s, p| FakeEnv::with(s, p, listed), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi", "pi_provider": "minimax", "pi_model": "MiniMax-M3.1-Flash"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h)[0]["status"], "ok");
    assert_eq!(l.env.pi_args.lock().unwrap()[0], vec!["--provider", "minimax", "--model", "MiniMax-M3.1-Flash"]);
    let _ = l.rx.recv().await;

    // 舊版手機沒帶（或帶 null）：不加參數，用 pi 自己的預設
    let mut o = lharness(|s, p| FakeEnv::with(s, p, listed), (30_000, 60_000, 20)).await;
    let cwd = o.proj.path().to_path_buf();
    o.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi", "pi_provider": null, "pi_model": null})));
    o.h.core.pull("bell", T0).await;
    wait_until(|| !results(&o.h).is_empty()).await;
    assert_eq!(results(&o.h)[0]["status"], "ok");
    assert!(o.env.pi_args.lock().unwrap()[0].is_empty());
    let _ = o.rx.recv().await;

    // 清單外的、不是 pi 的啟動設定、只給一個：拒絕並說明，不退回預設模型、不開視窗
    for (extra, want) in [
        (json!({"profile": "pi", "pi_provider": "minimax", "pi_model": "Other-Model"}), "這台電腦的 pi 沒有"),
        (json!({"profile": "pi", "pi_provider": "openai", "pi_model": "MiniMax-M3.1-Flash"}), "這台電腦的 pi 沒有"),
        (json!({"profile": "claude", "pi_provider": "minimax", "pi_model": "MiniMax-M3.1-Flash"}), "只有經 pi 開的夥伴"),
        (json!({"profile": "pi", "pi_provider": "minimax"}), "要一起給"),
    ] {
        let mut b = lharness(|s, p| FakeEnv::with(s, p, listed), (30_000, 60_000, 20)).await;
        let cwd = b.proj.path().to_path_buf();
        b.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, extra.clone()));
        b.h.core.pull("bell", T0).await;
        wait_until(|| !results(&b.h).is_empty()).await;
        let r = &results(&b.h)[0];
        assert_eq!(r["status"], "failed", "{extra}");
        assert!(r["detail"].as_str().unwrap().contains(want), "{extra} → {}", r["detail"]);
        assert!(b.env.started.lock().unwrap().is_empty(), "{extra}");
    }
}

#[test]
fn 遠端_pi_參數_純函式() {
    let yes = |_: &str, _: &str| true;
    let no = |_: &str, _: &str| false;
    assert_eq!(launcher::remote_pi_args(&json!({}), true, &no), Ok(vec![]), "沒帶＝空，不查清單");
    assert_eq!(launcher::remote_pi_args(&json!({"pi_provider": " ", "pi_model": ""}), false, &no), Ok(vec![]));
    assert_eq!(launcher::remote_pi_args(&json!({"pi_provider": "a", "pi_model": "b"}), true, &yes).unwrap(), vec!["--provider", "a", "--model", "b"]);
    assert!(launcher::remote_pi_args(&json!({"pi_provider": "-x", "pi_model": "b"}), true, &yes).is_err(), "旗標開頭的不收");
    assert!(launcher::remote_pi_args(&json!({"pi_provider": "a", "pi_model": "b"}), true, &no).is_err());
}

#[tokio::test]
async fn 遠端開_codex_與沒列在清單的設定_一律驗不過() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.extra_profiles = true), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小碼", &cwd, json!({"profile": "codex"})));
    l.h.core.pull("bell", T0).await;
    assert!(results(&l.h)[0]["detail"].as_str().unwrap().contains("沒有這個啟動設定"));
    assert!(l.env.started.lock().unwrap().is_empty() && l.env.enqueued.lock().unwrap().is_empty());
}

/// 守門：遠端 start 的 pi 要走擴充載入（launch/pi.rs），不能當一般視窗直接開（會開出不收信的 pi）
#[test]
fn 守門_遠端啟動的_pi_走_plan() {
    let src = crate::settings::src_scan::module_source("launch/local.rs");
    let f = src.split("pub fn start_remote_window").nth(1).unwrap().split("pub fn start_pi_session").next().unwrap();
    assert!(f.contains("prof.engine == \"pi\"") && f.contains("super::pi::plan("), "start_remote_window 要有 pi 分支");
    let l = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs")).to_string();
    assert!(l.contains("queue_background") && l.contains("pq::build_cfg(env, &req, work_dir)"), "背景夥伴要先用消化端同一套規則驗");
}

/// 守門：遠端請求裡只有 profile／name／cwd（與 first_message 當內容、id 當編號）會被讀；指令、參數、環境一律不從請求拿
#[test]
fn 守門_啟動請求的處理程式不讀任何指令類欄位() {
    let src = crate::settings::src_scan::module_source("bridge/launcher.rs");
    let body = &crate::settings::src_scan::prod_source(&src);
    for field in ["\"command\"", "\"args\"", "\"env\"", "\"cmd\"", "\"script\"", "\"shell\""] {
        for line in body.lines().filter(|l| l.contains(".get(") && !l.trim_start().starts_with("//")) {
            assert!(!line.contains(field), "launcher.rs 不應該從請求讀 {field}：{line}");
        }
    }
    // 開視窗只收這四個值，加上經 pi 的 --provider／--model（只由 remote_pi_args 組：格式驗過、而且這台 pi 列得出來）
    assert!(body.contains("env.start(&cfg2, &p2, &n2, &c2, &pi_args, model_arg.as_deref())"));
    assert!(body.contains("me0.remote_pi_args(&l0, is_pi)") && body.contains("crate::launch::pi_models::model_args(&p, &m)?"));
    // 型號一律先過統一規則再用（remote_model_field → valid_model_id），不能另寫一份規則
    assert!(body.contains("crate::model_id::valid_model_id(s)") && body.contains("remote_model_plan(&l1, &pid1, p,"));
}

// ---- 真的開一個（隱藏的）視窗：假視窗程式是測試執行檔自己 ----------------------------------------------------

/// 假視窗程式：被 `--exact bridge::tests::rooms_launch::fake_window --nocapture asn-fake-window-marker <名字> <sessions 資料夾> <記錄檔>` 啟動時，
/// 把自己登記成一個互動式 session、記下收到的參數與工作資料夾，停幾秒後結束。命令列沒有那個標記（平常跑測試）什麼都不做。
#[test]
fn fake_window() {
    let args: Vec<String> = std::env::args().collect();
    let Some(m) = args.iter().position(|a| a == "asn-fake-window-marker") else { return };
    let (name, sessions, record) = (args[m + 1].clone(), args[m + 2].clone(), args[m + 3].clone());
    let cwd = std::env::current_dir().unwrap().display().to_string();
    std::fs::write(&record, json!({"name": name, "cwd": cwd, "leaked_claude_env": std::env::vars().filter(|(k, _)| k.to_uppercase().starts_with("CLAUDE")).count()}).to_string()).unwrap();
    put_session(Path::new(&sessions), std::process::id(), &name, "idle", 700);
    // 不寫死停幾秒（#2289）：開窗那端（Start-Process 後還要查 CIM 找承載視窗）在整套並行、機器吃緊時可能慢過任何固定秒數，
    // 假視窗先結束就永遠不會出現在名單上。改成等測試放的「結束旗標」檔，輪詢加上限（上限只是防測試崩潰時殘留）
    let stop = fake_window_stop_file(Path::new(&record));
    let t0 = std::time::Instant::now();
    while !stop.exists() && Path::new(&record).parent().is_some_and(|d| d.exists()) && t0.elapsed() < std::time::Duration::from_secs(180) {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// 假視窗的結束旗標檔：記錄檔旁邊、同名加 `.stop`
fn fake_window_stop_file(record: &Path) -> std::path::PathBuf {
    let mut s = record.as_os_str().to_os_string();
    s.push(".stop");
    std::path::PathBuf::from(s)
}

/// 真的走 Start-Process／隱藏視窗那條路（Windows）：確認參數、工作資料夾都對，視窗出現在名單後回報 ok。結束時只關自己記下的那一棵程序。
#[cfg(windows)]
#[tokio::test]
async fn 遠端開視窗_真的開一個隱藏視窗_假視窗程式登記成_session_後回報_ok() {
    struct RealEnv {
        cfg: LaunchConfig,
        pids: Mutex<Vec<u32>>,
    }
    impl LaunchEnv for RealEnv {
        fn config(&self, _f: bool) -> Result<LaunchConfig, String> {
            Ok(self.cfg.clone())
        }
        fn start(&self, config: &LaunchConfig, profile: &str, name: &str, cwd: &str, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
            let pid = crate::launch::local::start_remote_window(config, profile, name, cwd, crate::launch::local::RemoteShow::test_hidden(), pi_args, model, None)?;
            self.pids.lock().unwrap().push(pid);
            // 模擬開窗那端慢（整套並行吃緊時 CIM 查詢會拖很久）：假視窗在這段時間內已登記完。拿掉旗標等待、改回固定短壽命就會紅
            std::thread::sleep(std::time::Duration::from_secs(6));
            Ok(pid)
        }
    }
    let mut h = harness(&[]).await;
    let proj = tempfile::tempdir().unwrap();
    let record = h.work.path().join("window-record.json");
    let exe = std::env::current_exe().unwrap().display().to_string();
    let mut profiles = std::collections::HashMap::new();
    profiles.insert(
        "claude".to_string(),
        Profile {
            label: "假".into(),
            command: exe,
            // engine 不是 claude：不會去改真的 ~/.claude.json
            engine: "fake".into(),
            args: ["--exact", "bridge::tests::rooms_launch::fake_window", "--nocapture", "asn-fake-window-marker", "{name}"].iter().map(|s| s.to_string()).chain([h.sessions.path().display().to_string(), record.display().to_string()]).collect(),
            mode: LaunchMode::Window,
            disabled: false,
            disabled_reason: String::new(),
        },
    );
    let env = Arc::new(RealEnv { cfg: LaunchConfig { profiles, cwd_allow: vec![canonical_launch_cwd(&proj.path().to_string_lossy()).unwrap()], max_per_hour: 3 }, pids: Mutex::new(vec![]) });
    let relay = Arc::new(Relay::new(h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let sessions = h.sessions.path().to_path_buf();
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(super::super::roster::read_sessions(&sessions, crate::heartbeat::pid_alive, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
    let (l, mut rx) = Launcher::new_with(relay, h.core.log.clone(), h.work.path().to_path_buf(), env.clone(), names, (60_000, 90_000, 100));
    h.core.set_launcher(l);
    h.fr.st.lock().unwrap().launches.push(lreq(1, "T-真窗", proj.path(), json!({"first_message": "你好"})));
    h.core.pull("bell", T0).await;
    let ev = tokio::time::timeout(std::time::Duration::from_secs(60), rx.recv()).await;
    // 先把自己開的視窗收掉（只關記下的 PID），再檢查結果
    let pids = env.pids.lock().unwrap().clone();
    let rec = std::fs::read_to_string(&record).unwrap_or_default();
    // 先放結束旗標讓假視窗自己收工，再關記下的那棵程序（失敗路徑也一樣會放，不留殘程序）
    let _ = std::fs::write(fake_window_stop_file(&record), "stop");
    for p in &pids {
        super::super::orphans::kill_tree(*p);
    }
    let ev = ev.expect("60 秒內視窗出現在名單上").unwrap();
    assert_eq!((ev.name.as_str(), ev.first_message.as_deref()), ("T-真窗", Some("你好")));
    assert_eq!(results(&h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-真窗 已開啟"})]);
    let rec: Value = serde_json::from_str(&rec).unwrap();
    assert_eq!(rec["name"], "T-真窗");
    let want = crate::launch::cwds::norm_path(&canonical_launch_cwd(&proj.path().to_string_lossy()).unwrap().to_string_lossy()).unwrap();
    assert_eq!(rec["cwd"].as_str().unwrap().to_lowercase(), want.to_lowercase(), "視窗在指定的工作資料夾開");
}

// ================================================================================================
// 設定與舊橋退出後接手
// ================================================================================================

#[test]
fn 設定_允許遠端開視窗預設關_來回一致() {
    let d = tempfile::tempdir().unwrap();
    assert!(!super::super::read_settings(d.path()).allow_remote_launch);
    super::super::write_settings(d.path(), super::super::BridgeSettings { enabled: true, allow_remote_launch: true, ..Default::default() }).unwrap();
    let s = super::super::read_settings(d.path());
    assert!(s.enabled && s.allow_remote_launch && !s.allow_takeover);
    // 舊版寫的檔（沒有這個欄位）當作關
    std::fs::write(super::super::settings_path(d.path()), r#"{"enabled":true,"allow_takeover":false}"#).unwrap();
    assert!(!super::super::read_settings(d.path()).allow_remote_launch);
}

#[test]
fn 管理器_舊橋退出後自動接手_設定關著或舊橋還在就不動() {
    let fr = FakeRelay::start();
    let data = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let record = work.path().join("record.jsonl");
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let (sess, rec) = (sessions.path().to_path_buf(), record.clone());
    let m = super::super::Manager::new(Some(relay), None, "T".into(), work.path().to_path_buf(), data.path().to_path_buf()).with_test_hooks(
        Some(FakeEnv::new(sessions.path(), data.path())),
        Box::new(move |c| {
            // 假 claude（測試執行檔自己），不碰真的 claude
            c.claude_bin = std::env::current_exe().unwrap().display().to_string();
            c.claude_pre = ["--exact", "bridge::tests::fake_claude_child", "--nocapture", "--"].iter().map(|s| s.to_string()).collect();
            c.extra_env = vec![("ASN_FAKE_CLAUDE".into(), "1".into()), ("FAKE_RECORD".into(), rec.display().to_string())];
            c.sessions_dir = sess.clone().into();
            c.poll_ms = 100;
            c.roster_ms = 100;
            c.tick_ms = 100;
        }),
    );
    // 假的舊橋：自己開的一個長壽命子程序，pid 寫進 bridge.pid
    let old = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.no_window().args(["/c", "ping -n 60 127.0.0.1 >nul"]);
        c
    } else {
        let mut c = std::process::Command::new("sleep");
        c.no_window().arg("60");
        c
    }
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null())
    .spawn()
    .unwrap();
    std::fs::write(super::super::lock::pid_file(work.path()), old.id().to_string()).unwrap();
    let old = Mutex::new(Some(old));
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        crate::rt::block_on(async {
            // 設定關著：什麼都不做，連輪詢接手也不動
            m.start_if_enabled();
            m.poll_handoff();
            assert!(!m.status().running, "假舊橋（{:?}）沒被當成舊橋，判斷當下的值見 [holder] 那行：{:?}", old.lock().unwrap().as_ref().map(|c| c.id()), m.status());
            super::super::write_settings(data.path(), super::super::BridgeSettings { enabled: true, ..Default::default() }).unwrap();
            m.start_if_enabled();
            let st = m.status();
            assert!(st.enabled && !st.running && st.legacy, "舊橋在跑：讓步 {st:?}");
            m.poll_handoff();
            assert!(!m.status().running, "舊橋還在：不搶");
            // 舊橋退出（只結束自己開的這個）
            if let Some(mut c) = old.lock().unwrap().take() {
                let _ = c.kill();
                let _ = c.wait();
            } // 放掉子程序的 handle：Windows 上 handle 還在，已結束的程序 pid 還會被當成活著
            for _ in 0..50 {
                m.poll_handoff();
                if m.status().running {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            let st = m.status();
            assert!(st.running && !st.legacy, "舊橋退出後自動接手 {st:?}");
            assert_eq!(super::super::lock::read_pid(&super::super::lock::pid_file(work.path())), Some(std::process::id()));
            m.stop();
            assert!(!super::super::lock::pid_file(work.path()).exists());
            // 關掉設定後不會再自己啟動
            super::super::write_settings(data.path(), super::super::BridgeSettings::default()).unwrap();
            m.poll_handoff();
            assert!(!m.status().running);
        })
    }));
    if let Some(mut c) = old.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    m.stop();
    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
}

#[tokio::test]
async fn 群組_一輪只交一封_同一視窗連來兩則_第一則做完才交第二則_游標不跳過() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    set_rooms(
        &h,
        vec![room(
            vec![rmsg(2, json!({"forMe": {"T-乙": true}})), rmsg(3, json!({"forMe": {"T-乙": true}}))],
            json!([{"member": "T~T-乙", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1, "worker 這一輪還沒結束：只交第一則");
    assert!(f[0].2.contains("群組內文-2"), "{}", f[0].2);
    // 第一則做完（一輪結束）：馬上再拉，才交第二則
    worker_ok(&mut h.core, &f[0].0, T0 + 1_000).await;
    assert!(h.core.retry_due(T0 + 1_000));
    h.core.pull("test", T0 + 1_001).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 2);
    assert!(f[1].2.contains("群組內文-3"), "{}", f[1].2);
}

#[tokio::test]
async fn 群組_同房等接回的那位不動_其他在線成員照常轉交() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    set_rooms(
        &h,
        vec![room(
            vec![rmsg(2, json!({"forMe": {"T-乙": true, "T-丙": true}}))],
            json!([{"member": "T~T-乙", "read_seq": 1}, {"member": "T~T-丙", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0 + 1_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1, "在線的 T-乙 照常轉交：{f:?}");
    assert_eq!(f[0].1, "T-乙");
    let c = cursor_file(&h);
    assert!(c["R1|T~T-乙"].as_u64().unwrap_or(1) >= 2, "T-乙 的游標前進：{c}");
    assert_eq!(c["R1|T~T-丙"].as_u64().unwrap_or(1), 1, "等接回的 T-丙 游標不動：{c}");
}

#[tokio::test]
async fn 群組_重開後被點名的夥伴還沒接回來_游標不前進_接回來才轉交() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    set_rooms(
        &h,
        vec![room(vec![rmsg(2, json!({"forMe": {"T-丙": true}}))], json!([{"member": "T~T-丙", "read_seq": 1}]))],
    );
    h.core.pull("test", T0 + 1_000).await;
    assert!(fwd(&h.said()).is_empty(), "它還沒回來：不轉交");
    assert_eq!(cursor_file(&h)["R1|T~T-丙"].as_u64().unwrap_or(1), 1, "游標沒有前進，這則不會被略過：{}", cursor_file(&h));
    put_session(h.sessions.path(), 5009, "T-丙", "idle", 50);
    h.core.refresh_roster(T0 + 600_000).await;
    h.core.pull("test", T0 + 601_000).await;
    let f = fwd(&h.said());
    assert_eq!(f.len(), 1, "接回來就轉交");
    assert!(f[0].2.contains("群組內文-2"), "{}", f[0].2);
}

#[tokio::test]
async fn 群組順位_排隊的訊息遇到對方還在等接回_超過_120_次也不放棄_接回來就轉交() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    set_rooms(
        &h,
        vec![room(
            vec![rmsg(2, json!({"forMe": {"T-丙": true}, "wake": wake(2, 2, &["甲"])}))],
            json!([{"member": "T~T-丙", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0).await;
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1, "排隊中");
    // 130 次、約 67 分鐘都沒接回來：不放棄
    for n in 1..=130u64 {
        h.core.tick(T0 + 61_000 + n * 31_000).await;
    }
    assert!(!h.core.log.has("gave up after repeated failures"), "等接回期間不能放棄");
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1, "還排著");
    assert!(fwd(&h.said()).is_empty());
    put_session(h.sessions.path(), 5009, "T-丙", "idle", 50);
    let t = T0 + 61_000 + 131 * 31_000;
    h.core.refresh_roster(t).await;
    h.core.tick(t + 31_000).await;
    h.core.tick(t + 62_000).await;
    assert_eq!(fwd(&h.said()).len(), 1, "接回來就轉交");
}

#[tokio::test]
async fn 群組順位_等接回逾_12_小時還沒回來_排隊的訊息才放掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    set_rooms(
        &h,
        vec![room(
            vec![rmsg(2, json!({"forMe": {"T-丙": true}, "wake": wake(2, 2, &["甲"])}))],
            json!([{"member": "T~T-丙", "read_seq": 1}]),
        )],
    );
    h.core.pull("test", T0).await;
    h.core.tick(T0 + 11 * 3_600_000).await;
    assert_eq!(held_file(&h).as_array().unwrap().len(), 1, "11 小時還在等");
    h.core.tick(T0 + 12 * 3_600_000 + 61_000).await;
    assert_eq!(held_file(&h).as_array().unwrap().len(), 0, "逾 12 小時：照原本的做法略過、不再排著");
    assert!(fwd(&h.said()).is_empty());
}

// ---- 遠端開窗指定型號（#2353 第③階段）-------------------------------------------------------------------

/// 設定裡有 Claude、自訂（沒寫 engine）、pi、Grok 與 Gemini 背景；這台 agy 列得出 gemini-3.8-flash；pi 列得出兩組
fn model_env(s: &Path, p: &Path, f: impl FnOnce(&mut FakeEnv)) -> Arc<FakeEnv> {
    FakeEnv::with(s, p, |e| {
        e.extra_profiles = true;
        e.term_profiles = true;
        e.blank_engine = true;
        e.agy_list = Some(vec!["gemini-3.8-flash".into()]);
        e.pi_list = vec![("openrouter".into(), "meta/llama-3:free".into()), ("minimax".into(), "MiniMax-M3.1-Flash".into())];
        f(e);
    })
}
fn models_file(h: &H) -> std::path::PathBuf {
    h.work.path().join(crate::bridge::engines::acp_models::MODELS_FILE)
}
fn worker_key(k: &str) -> crate::bridge::engines::acp_config::WorkerKey {
    crate::bridge::engines::acp_config::WorkerKey::new(k).unwrap()
}
/// 先放一筆別位（同名的舊夥伴，固定編號鍵不同）記下的型號，回寫好的檔案內容
fn record_old_partner(h: &H, model: &str) -> String {
    crate::bridge::engines::acp_models::set(&models_file(h), &worker_key("old"), model).unwrap();
    std::fs::read_to_string(models_file(h)).unwrap()
}

#[tokio::test]
async fn 遠端指定型號_claude_視窗帶進_start_並回報_model_used_沒指定時回報內容與以前逐字相同() {
    let mut l = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-型號", &cwd, json!({"model": "opus[1m]"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    let r = results(&l.h);
    assert_eq!(r[0]["status"], "ok");
    assert_eq!(r[0]["model_used"], "opus[1m]", "回報實際傳進去的型號");
    assert_eq!(*l.env.start_models.lock().unwrap(), vec![Some("opus[1m]".to_string())]);
    let _ = l.rx.recv().await;
    // 日誌只記型號代號
    let log = std::fs::read_to_string(l.h.work.path().join("launch.log")).unwrap();
    assert!(log.contains("\"model\":\"opus[1m]\""), "{log}");

    // 沒指定：start 收到 None、結果裡沒有 model_used 這個鍵（跟以前送出的內容逐字相同）
    let mut o = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = o.proj.path().to_path_buf();
    o.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-型號", &cwd, json!({"model": null})));
    o.h.core.pull("bell", T0).await;
    wait_until(|| !results(&o.h).is_empty()).await;
    assert_eq!(results(&o.h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-型號 已開啟"})]);
    assert_eq!(*o.env.start_models.lock().unwrap(), vec![None]);
    let _ = o.rx.recv().await;
}

#[tokio::test]
async fn 遠端指定型號_用不上一律明確回_failed_不開窗不排佇列不寫型號記錄() {
    let cases: Vec<(&str, Value, String)> = vec![
        ("claude", json!({"model": "a b"}), crate::launch::local::MODEL_BAD.into()),
        ("claude", json!({"model": "--dangerously-skip-permissions"}), crate::launch::local::MODEL_BAD.into()),
        ("claude", json!({"model": "a/../b"}), crate::launch::local::MODEL_BAD.into()),
        ("claude", json!({"model": ""}), crate::launch::local::MODEL_BAD.into()),
        ("claude", json!({"model": 5}), crate::launch::local::MODEL_BAD.into()),
        ("custom", json!({"model": "opus"}), crate::launch::local::MODEL_NO_ENGINE.into()),
        ("grok", json!({"model": "grok-4.7"}), launcher::MODEL_BG_UNSUPPORTED.into()),
        ("pi", json!({"model": "opus"}), launcher::MODEL_WITH_PI.into()),
        ("claude", json!({"model": "opus", "pi_provider": "minimax", "pi_model": "MiniMax-M3.1-Flash"}), launcher::MODEL_WITH_PI.into()),
        ("gemini", json!({"model": "no-such-model"}), "這台電腦的 agy 沒有「no-such-model」".into()),
        ("gemini", json!({"model": "a/b"}), launcher::MODEL_BG_FORMAT.into()),
    ];
    for (profile, extra, want) in cases {
        let mut x = extra.clone();
        x["profile"] = json!(profile);
        let mut l = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
        let cwd = l.proj.path().to_path_buf();
        l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, x));
        l.h.core.pull("bell", T0).await;
        let r = results(&l.h);
        assert_eq!(r.len(), 1, "{extra}");
        assert_eq!(r[0]["status"], "failed", "{profile} {extra}");
        assert!(r[0]["detail"].as_str().unwrap().contains(&want), "{profile} {extra} → {}", r[0]["detail"]);
        assert!(r[0].get("model_used").is_none(), "失敗不回報型號");
        assert!(l.env.started.lock().unwrap().is_empty() && l.env.enqueued.lock().unwrap().is_empty(), "{profile} {extra}");
        assert!(!models_file(&l.h).exists(), "{profile} {extra}：不能留下型號記錄");
        assert!(!l.h.work.path().join("launch-history.json").exists(), "沒開就不計入每小時次數");
    }
    // 這台 agy 的清單讀不到：不放行沒核對過的型號
    let mut l = lharness(|s, p| model_env(s, p, |e| e.agy_list = None), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h)[0]["detail"], launcher::AGY_LIST_UNREADABLE);
    assert!(l.env.enqueued.lock().unwrap().is_empty() && !models_file(&l.h).exists());
}

#[tokio::test]
async fn 遠端指定型號_asn終端一律拒絕_帶_null_不影響() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    {
        let mut st = l.h.fr.st.lock().unwrap();
        st.launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term", "model": "gemini-3.8-flash"})));
        st.launches.push(lreq(2, "T-終端2", &cwd, json!({"profile": "grok-term", "model": "a b"})));
        st.launches.push(lreq(3, "T-終端3", &cwd, json!({"profile": "gemini-term", "model": ""})));
    }
    l.h.core.pull("bell", T0).await;
    let r = results(&l.h);
    assert_eq!(r.len(), 3);
    assert!(r.iter().all(|x| x["status"] == "failed" && x["detail"] == launcher::MODEL_TERM), "{r:?}");
    assert!(l.env.term_started.lock().unwrap().is_empty(), "一個都不能開");
    // model 是 null（舊版手機、沒指定）：照舊開得起來
    l.h.fr.st.lock().unwrap().launches.push(lreq(4, "T-終端4", &cwd, json!({"profile": "gemini-term", "model": null})));
    l.h.core.pull("bell", T0 + 1).await;
    assert_eq!(results(&l.h)[3]["status"], "ok");
}

#[tokio::test]
async fn 遠端開_pi_帶斜線與冒號的型號_照舊兩段送_回報_提供者斜線型號() {
    let mut l = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi", "pi_provider": "openrouter", "pi_model": "meta/llama-3:free"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    let r = results(&l.h);
    assert_eq!(r[0]["status"], "ok");
    assert_eq!(r[0]["model_used"], "openrouter/meta/llama-3:free");
    assert_eq!(l.env.pi_args.lock().unwrap()[0], vec!["--provider", "openrouter", "--model", "meta/llama-3:free"]);
    assert_eq!(*l.env.start_models.lock().unwrap(), vec![None], "pi 不帶單一的 --model=");
    let _ = l.rx.recv().await;
    // pi 沒指定型號：不回報型號（不猜預設）
    let mut o = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = o.proj.path().to_path_buf();
    o.h.fr.st.lock().unwrap().launches.push(lreq(1, "小皮", &cwd, json!({"profile": "pi"})));
    o.h.core.pull("bell", T0).await;
    wait_until(|| !results(&o.h).is_empty()).await;
    assert!(results(&o.h)[0].get("model_used").is_none());
    let _ = o.rx.recv().await;
}

#[tokio::test]
async fn 遠端指定型號_gemini_背景夥伴_型號放進佇列項目_啟動端不寫檔_工作者記下後才回報_model_used() {
    let mut l = lharness(
        |s, p| {
            model_env(s, p, |e| {
                e.bg_outcome = Some(Ok(()));
                e.bg_worker_records = true;
                e.bg_hold.store(true, std::sync::atomic::Ordering::SeqCst);
            })
        },
        (30_000, 60_000, 20),
    )
    .await;
    let before = record_old_partner(&l.h, "gemini-old");
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
    l.h.core.pull("bell", T0).await;
    // 排進去了、型號跟著項目走；工作者還沒啟動成功之前，型號紀錄一個字都沒動
    assert_eq!(*l.env.enqueued_models.lock().unwrap(), vec![Some("gemini-3.8-flash".to_string())]);
    assert_eq!(std::fs::read_to_string(models_file(&l.h)).unwrap(), before, "排入佇列後、工作者啟動前不能寫型號記錄");
    assert!(results(&l.h).is_empty());
    l.env.bg_hold.store(false, std::sync::atomic::Ordering::SeqCst);
    wait_until(|| !results(&l.h).is_empty()).await;
    let r = results(&l.h);
    assert_eq!((r[0]["status"].as_str(), r[0]["model_used"].as_str()), (Some("ok"), Some("gemini-3.8-flash")));
    let m = crate::bridge::engines::acp_models::read(&models_file(&l.h)).unwrap();
    assert_eq!(m.get(&worker_key("k")).map(String::as_str), Some("gemini-3.8-flash"), "工作者啟動成功後才記");
    assert_eq!(m.get(&worker_key("old")).map(String::as_str), Some("gemini-old"));
    let _ = l.rx.recv().await;
}

#[tokio::test]
async fn 遠端指定型號_gemini_背景夥伴_拿不到工作者實際用的型號_照常_ok_但不帶_model_used() {
    let mut l = lharness_grace(|s, p| model_env(s, p, |e| e.bg_outcome = Some(Ok(()))), (30_000, 60_000, 20), 400).await;
    let before = record_old_partner(&l.h, "gemini-old");
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    let r = results(&l.h);
    assert_eq!(r[0]["status"], "ok");
    assert!(r[0].get("model_used").is_none(), "拿不到實際值就不帶：{}", r[0]);
    assert_eq!(std::fs::read_to_string(models_file(&l.h)).unwrap(), before);
    let _ = l.rx.recv().await;
}

#[tokio::test]
async fn 遠端指定型號_同名舊夥伴記著同一個型號_只認這一位自己記下的() {
    for (records, want) in [(false, None), (true, Some("gemini-3.8-flash"))] {
        let mut l = lharness_grace(|s, p| model_env(s, p, |e| {
            e.bg_outcome = Some(Ok(()));
            e.bg_worker_records = records;
        }), (30_000, 60_000, 20), if records { 5_000 } else { 400 }).await;
        record_old_partner(&l.h, "gemini-3.8-flash");
        let cwd = l.proj.path().to_path_buf();
        l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
        l.h.core.pull("bell", T0).await;
        wait_until(|| !results(&l.h).is_empty()).await;
        let r = results(&l.h);
        assert_eq!(r[0]["status"], "ok");
        assert_eq!(r[0].get("model_used").and_then(Value::as_str), want, "{records}：{}", r[0]);
        let _ = l.rx.recv().await;
    }
}

#[test]
fn 工作者記下的型號跟請求不同_或沒記_都不算確認() {
    let d = tempfile::tempdir().unwrap();
    let k = worker_key("k");
    assert_eq!(launcher::confirmed_bg_model(d.path(), &k, "m-1"), None, "沒有檔案");
    let f = d.path().join(crate::bridge::engines::acp_models::MODELS_FILE);
    crate::bridge::engines::acp_models::set(&f, &k, "m-old").unwrap();
    assert_eq!(launcher::confirmed_bg_model(d.path(), &k, "m-1"), None, "舊的別的值不能頂替");
    crate::bridge::engines::acp_models::set(&f, &worker_key("other"), "m-1").unwrap();
    assert_eq!(launcher::confirmed_bg_model(d.path(), &k, "m-1"), None, "別位記的不能頂替");
    crate::bridge::engines::acp_models::set(&f, &k, "m-1").unwrap();
    assert_eq!(launcher::confirmed_bg_model(d.path(), &k, "m-1").as_deref(), Some("m-1"));
}

#[tokio::test]
async fn 遠端指定型號_排佇列失敗不留記錄_也不蓋掉同名夥伴先前記下的型號() {
    let mut l = lharness(|s, p| model_env(s, p, |e| e.enq_err = Some("這台電腦找不到「agy」的執行檔".into())), (30_000, 60_000, 20)).await;
    let before = record_old_partner(&l.h, "gemini-old");
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h)[0]["status"], "failed");
    assert_eq!(std::fs::read_to_string(models_file(&l.h)).unwrap(), before, "排佇列失敗：原本的記錄不能被蓋掉");
    // 沒有先前記錄的另一個名字：失敗後檔案一樣不動
    l.h.fr.st.lock().unwrap().launches.push(lreq(2, "小乙", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
    l.h.core.pull("bell", T0 + 1).await;
    assert_eq!(std::fs::read_to_string(models_file(&l.h)).unwrap(), before);
}

#[tokio::test]
async fn 遠端指定型號_引擎消化時失敗_型號記錄維持寫入前的樣子() {
    for prev in [Some("gemini-old"), None] {
        let mut l = lharness(|s, p| model_env(s, p, |e| e.bg_outcome = Some(Err("已經有叫「小格」的工作者".into()))), (30_000, 60_000, 20)).await;
        let before = prev.map(|p| record_old_partner(&l.h, p));
        let cwd = l.proj.path().to_path_buf();
        l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "gemini", "model": "gemini-3.8-flash"})));
        l.h.core.pull("bell", T0).await;
        wait_until(|| !results(&l.h).is_empty()).await;
        let r = results(&l.h);
        assert_eq!(r[0]["status"], "failed");
        assert!(r[0].get("model_used").is_none());
        assert_eq!(std::fs::read_to_string(models_file(&l.h)).ok(), before, "失敗後記錄是原樣");
    }
}

#[tokio::test]
async fn 名單摘要帶_launch_model_旗標() {
    let mut l = lharness(|s, p| model_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    l.h.core.refresh_roster(T0).await;
    let launcher = l.h.fr.rosters().last().unwrap()["launcher"].clone();
    assert_eq!(launcher["launch_model"], json!(true));
    assert!(launcher["profiles"].is_array() && launcher["cwd_allow"].is_array(), "其他欄位照舊");
}

/// #2355 P4：名單摘要的 launch_model 與 models 是 Launcher::summary 真的送出的內容（models 來自 report_value() 讀真的 agy 實機清單），
/// 跟共用 golden 逐字相同。Deno（launch_chain_1752_test.ts）與 node（remote-launch-models-2355p4.test.mjs）讀同一份檔案，
/// 所以 Rust 端形狀改了，這裡先紅、對面不會還拿舊形狀測。程式不寫檔：golden 要改時，用失敗訊息印出的實際輸出自己貼進檔案。
#[tokio::test]
async fn 名單摘要的_launch_model_與_models_跟共用_golden_逐字相同() {
    crate::agent_tools::models::seed_samples_for_test(include_str!("../../../tests/fixtures/agy-models/sample.txt"));
    let mut l = lharness(|s, p| model_env(s, p, |e| e.models = crate::agent_tools::models::report_value()), (30_000, 60_000, 20)).await;
    l.h.core.refresh_roster(T0).await;
    let launcher = l.h.fr.rosters().last().unwrap()["launcher"].clone();
    let got = json!({ "launch_model": launcher["launch_model"], "models": launcher["models"] });
    let golden: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/launcher-summary-models-2355p4.json")).unwrap();
    let want = json!({ "launch_model": golden["launch_model"], "models": golden["models"] });
    assert_eq!(got, want, "形狀改了：請把下面的實際輸出貼進 shared/test-vectors/launcher-summary-models-2355p4.json（保留 _說明）\n{}", serde_json::to_string_pretty(&got).unwrap());
}

#[test]
fn 遠端型號_純函式_各_profile_的分流() {
    let prof = |engine: &str, mode: LaunchMode| Profile { label: "x".into(), command: "c".into(), args: vec![], engine: engine.into(), mode, disabled: false, disabled_reason: String::new() };
    let listed = |m: &str| Ok::<bool, String>(m == "g-1");
    let plan = |l: Value, id: &str, p: &Profile| launcher::remote_model_plan(&l, id, p, &listed);
    use launcher::RemoteModel as R;
    assert_eq!(plan(json!({}), "claude", &prof("claude", LaunchMode::Window)), Ok(R::None));
    assert_eq!(plan(json!({"model": null}), "claude", &prof("claude", LaunchMode::Window)), Ok(R::None));
    assert_eq!(plan(json!({"model": "opus"}), "claude", &prof("claude", LaunchMode::Window)), Ok(R::Arg("opus".into())));
    assert_eq!(plan(json!({"model": "g-1"}), "gemini", &prof("acp", LaunchMode::Background)), Ok(R::Record("g-1".into())));
    assert!(plan(json!({"model": "g-2"}), "gemini", &prof("acp", LaunchMode::Background)).is_err());
    assert_eq!(plan(json!({"model": "x"}), "grok", &prof("acp", LaunchMode::Background)), Err(launcher::MODEL_BG_UNSUPPORTED.to_string()));
    assert_eq!(plan(json!({"model": "x"}), "my-custom-bg", &prof("acp", LaunchMode::Background)), Err(launcher::MODEL_BG_UNSUPPORTED.to_string()));
    assert!(!launcher::MODEL_BG_UNSUPPORTED.contains("Grok"), "自訂的背景 profile 也會看到這句，不能點名 Grok");
    assert_eq!(plan(json!({"model": "x"}), "pi", &prof("pi", LaunchMode::Window)), Err(launcher::MODEL_WITH_PI.to_string()));
    assert_eq!(plan(json!({"model": "x"}), "codex", &prof("codex", LaunchMode::Window)), Err(crate::launch::local::MODEL_NO_VENDOR.to_string()));
    // 統一規則的向量：不合格的一律回錯
    let v: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/model-id.json")).unwrap();
    for bad in v["invalid"].as_array().unwrap() {
        assert!(plan(json!({"model": bad}), "claude", &prof("claude", LaunchMode::Window)).is_err(), "{bad}");
    }
}

#[test]
fn 守門_啟動端不寫型號記錄_型號只放佇列項目由工作者啟動成功後寫() {
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs")).to_string();
    assert!(!src.contains("acp_models::set(") && !src.contains("record_background_model") && !src.contains("restore_background_model"), "啟動端（launcher）不能寫型號紀錄");
    let begin = src.split("async fn begin(self: &Arc<Self>").nth(1).unwrap().split("async fn begin_term").next().unwrap();
    assert!(begin.contains("m2.as_deref()"), "型號要帶進 enqueue_background");
    // 工作者端：啟動成功（ensure_driver 的 r? 之後）才記
    let w = crate::settings::src_scan::prod_source(include_str!("../engines/acp_worker.rs")).to_string();
    let ens = w.split("let r = d.start().await;").nth(1).unwrap();
    let (ok, rec) = (ens.find("r?;").unwrap(), ens.find("self.record_started_model();").unwrap());
    assert!(ok < rec, "型號要在驅動啟動成功之後才記");
}
