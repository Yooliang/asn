//! #2498 PR-3b-1：名字對照表與送達。名單顯示開關正式值固定關著（`name_gate::display_effective`）；這裡用測試用的注入
//! （`set_show_effective`）把開關打開，名單走正式的 `refresh_roster`（`display_claude_roster`）算出 ASN 用的名字，不再事後改寫名單：
//! 視窗現名是「my partner」，ASN 用的名字是「T-甲」。
//! 驗：送進視窗用現名、worker 的回報（誤送、扣住、回信）對回 ASN 用的名字、兩個視窗算出同名不對映、全形空格視為同名。
use super::*;
use crate::bridge::forward_gate;
use crate::bridge::known::{Known, WindowFacts, KNOWN_FILE};

const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RAW: &str = "my partner";

/// windows＝(程序編號, 現名, 對話編號)；seed＝先存進 known-windows.json 的（合規名, 對話編號），模擬重開 ASN 前記過的；
/// on＝名單顯示開關。開著時名單上的名字換成 ASN 用的名字（模擬最後一張 PR）
async fn rig(windows: &[(u32, &str, &str)], seed: &[(&str, &str)], on: bool) -> H {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    if !seed.is_empty() {
        let mut k = Known::default();
        for (n, sid) in seed {
            k.touch(n, "claude", T0);
            k.set_facts(n, WindowFacts { session: sid.to_string(), cwd: "D:\\x".into(), ..Default::default() });
        }
        k.save_if_dirty(&work.path().join(KNOWN_FILE), T0).unwrap();
    }
    for (pid, name, sid) in windows {
        put_session_with_id(sessions.path(), *pid, name, sid);
    }
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    // 改名測試不要真的去動終端對照表
    core.set_relabel(Arc::new(|_, _| crate::launch::term::Relabel::NoRows));
    core.set_show_effective(on);
    core.refresh_roster(T0).await;
    H { core, fr, sink, work, sessions }
}

/// #2498 前置條件第 8 項：名字對照檔的來源確認，橋端寫的啟動時間與命令列端（asn-cli）查的啟動時間必須是同一個值。
/// 用真的橋（不換掉 `created`）與真的命令列環境，對同一個程序各算一次：單位（毫秒）、來源都要一致，否則命令列端永遠對不上
#[tokio::test]
async fn 橋端與命令列端算同一個程序的啟動時間_單位與來源一致() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(|p| p < 90_000);
    // 不呼叫 set_created：用正式的預設值
    let core = Core::new(cfg(work.path(), sessions.path()), relay, Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), alive, T0);
    let pid = std::process::id();
    let cli_started = crate::cli::env::real_started();
    let (bridge_side, cli_side) = (core.test_created_ms(pid), cli_started(pid));
    assert!(bridge_side.is_some(), "這台機器上查得到自己的啟動時間");
    assert_eq!(bridge_side, cli_side, "橋端 created 與命令列端 env.started 要相等");
    assert_eq!(core.test_bridge_stamp(), crate::bridge::name_files::Bridge { pid, started: bridge_side.unwrap() });
}

/// 橋重掃之後寫的對照檔帶著來源欄位：橋自己的程序編號與啟動時間、視窗程序的啟動時間（用同一個 `created` 算）
#[tokio::test]
async fn 橋寫的對照檔帶來源欄位() {
    let mut h = standard().await;
    h.core.set_created(Arc::new(|p| Some(1_000_000 + u64::from(p))));
    h.core.refresh_roster(T0 + 1_000).await;
    let e = crate::bridge::name_files::read(h.work.path(), 5000).expect("現名與 ASN 用的名字不同的視窗有對照檔");
    let me = std::process::id();
    assert_eq!((e.bridge_pid, e.bridge_started, e.window_started), (me, 1_000_000 + u64::from(me), 1_005_000));
    assert!(crate::bridge::name_files::read(h.work.path(), 5001).is_none(), "現名就是 ASN 用的名字的不寫");
}

/// 一個視窗（現名 my partner、舊名 T-甲）加一個合規的 T-乙
async fn standard() -> H {
    rig(&[(5000, RAW, SID_A), (5001, "T-乙", SID_B)], &[("T-甲", SID_A)], true).await
}

/// 假 worker 把這個編號的訊息（原樣）呼叫 SendMessage 送給 actual（視窗現名），工具結果成功，然後這一輪結束
async fn send_to(core: &mut Core, id: &str, actual: &str, tid: &str, now: u64) {
    let (_, text) = core.fwd_probe(id).unwrap_or_else(|| panic!("橋沒有送過編號 {id}"));
    for l in ok_send_lines(tid, actual, &text) {
        core.on_worker_line(l, now).await;
    }
    core.on_worker_line(res(""), now).await;
}

fn forwards_of(said: &[String], id: &str) -> Vec<String> {
    said.iter().filter(|t| t.starts_with("[BRIDGE-FORWARD") && t.lines().next().unwrap().contains(&format!("id={id} "))).cloned().collect()
}

fn bodies(h: &H, needle: &str) -> Vec<String> {
    h.fr.sent().iter().filter_map(|s| s["body"].as_str()).filter(|b| b.contains(needle)).map(String::from).collect()
}

fn info_line(content: String) -> WorkerLine {
    WorkerLine::Line(json!({"type":"system","subtype":"informational","content":content}).to_string())
}

fn held_line(recipient: &str) -> WorkerLine {
    info_line(format!("Cross-session message held by the receiving session (recipient: @{recipient}). Claude in that session hasn't seen it."))
}

#[tokio::test]
async fn 冷啟動_現名不合規_從存檔查到舊名_名單用舊名_送進視窗用現名() {
    let mut h = standard().await;
    assert!(!h.core.name_map_is_empty(), "存檔裡有這段對話的舊名，才對映得出 T-甲（拿掉存檔查詢這裡就是空表）");
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    let fw = forwards_of(&h.said(), &uid(1));
    assert_eq!(fw.len(), 1, "寄給 ASN 用的名字 T-甲，找得到視窗：{:?}", h.said());
    assert!(fw[0].starts_with(&format!("[BRIDGE-FORWARD nonce={NONCE} id={} to={RAW}]\n", uid(1))), "送進視窗用現名：{}", fw[0]);
    // hook 核對的檔也是現名
    let flight = forward_gate::read_inflight(h.work.path()).unwrap();
    assert_eq!(flight.get(&uid(1)).map(|i| i.to.as_str()), Some(RAW));
    // worker 對現名送出：算轉交成功
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(!h.core.log.has("misrouted"));
}

#[tokio::test]
async fn 第二輪重掃_同一個視窗仍對映得上() {
    let mut h = standard().await;
    h.core.refresh_roster(T0 + 1_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1_001).await;
    assert!(forwards_of(&h.said(), &uid(1))[0].contains(&format!("to={RAW}]")));
}

#[tokio::test]
async fn 合規的視窗照舊_現名就是_asn_用的名字() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-乙"})));
    h.core.pull("test", T0 + 1).await;
    assert!(forwards_of(&h.said(), &uid(1))[0].contains("to=T-乙]"));
}

#[tokio::test]
async fn 誤送_期望與實際都對回_asn_用的名字_重送仍用現名() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲", "body": "機密內文不該出現在通知"})));
    h.core.pull("test", T0 + 1).await;
    // worker 把這封送給 T-乙（現名＝T-乙）
    send_to(&mut h.core, &uid(1), "T-乙", "toolu_w1", T0 + 10).await;
    assert!(h.core.log.has(&format!("misrouted id={} expected=T-甲 actual=T-乙", uid(1))), "記的是 ASN 用的名字，不是現名");
    let said = h.said();
    let fw = forwards_of(&said, &uid(1));
    assert_eq!(fw.len(), 2, "重送一次");
    assert!(fw[1].contains(&format!("to={RAW}]")), "重送仍用現名：{}", fw[1]);
    let n = bodies(&h, "可能已被讀取");
    assert_eq!(n.len(), 1);
    assert!(n[0].contains("你寄給 T-甲 的信") && n[0].contains("重新轉交給 T-甲") && !n[0].contains(RAW) && !n[0].contains("機密內文"), "{}", n[0]);
    // 拿錯信的視窗（T-乙）收到更正
    assert!(said.iter().any(|t| t.contains("（收發室更正）") && t.contains("to=T-乙]")));
    send_to(&mut h.core, &uid(1), RAW, "toolu_w2", T0 + 20).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn 誤送到名字不合規的視窗_更正找得到它_用現名送進去() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-乙"})));
    h.core.pull("test", T0 + 1).await;
    // worker 回報實際送到現名「my partner」那個視窗：要對回 T-甲，forwardable 才認得，更正才送得出去
    send_to(&mut h.core, &uid(1), RAW, "toolu_w1", T0 + 10).await;
    assert!(h.core.log.has(&format!("misrouted id={} expected=T-乙 actual=T-甲", uid(1))));
    let corr = h.said().into_iter().find(|t| t.contains("（收發室更正）")).expect("拿錯信的視窗收到更正");
    assert!(corr.contains(&format!("to={RAW}]")), "送進視窗用現名：{corr}");
    let n = bodies(&h, "可能已被讀取");
    assert!(n.len() == 1 && n[0].contains("T-乙") && !n[0].contains("T-甲") && !n[0].contains(RAW), "不寫實際拿到信的視窗名：{n:?}");
}

#[tokio::test]
async fn 扣住通知_收件人是現名_通知對回_asn_用的名字() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    h.core.on_worker_line(held_line(RAW), T0 + 3).await;
    let n = bodies(&h, "可能卡在");
    assert_eq!(n.len(), 1, "對得回寄件人：{n:?}");
    assert!(n[0].contains("你寄給 T-甲 的") && !n[0].contains(RAW), "通知寫 ASN 用的名字：{}", n[0]);
}

/// 轉交之後視窗改成別的合規名字：CLI 回報的還是轉交那一刻的現名，要靠轉交時記的現名對回那封信
#[tokio::test]
async fn 扣住通知_轉交之後視窗改了名_仍對得回那封信() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    put_session_with_id(h.sessions.path(), 5000, "T-丙", SID_A);
    h.core.refresh_roster(T0 + 1_000).await;
    h.core.on_worker_line(held_line(RAW), T0 + 1_001).await;
    let n = bodies(&h, "可能卡在");
    assert_eq!(n.len(), 1, "{n:?}");
    assert!(n[0].contains("你寄給 T-甲 的") && !n[0].contains(RAW), "{}", n[0]);
}

/// 改名通知是收發室自己說的話：視窗用現名回的那句「好的」要認得是回這則通知，不能當成寄給別人的回信轉出去
#[tokio::test]
async fn 改名不合規的通知_視窗現名回的回覆_對得上那則通知_不轉出去() {
    let mut h = standard().await;
    put_session_with_id(h.sessions.path(), 5000, "my other", SID_A);
    h.core.refresh_roster(T0 + 1_000).await;
    let tip = h.said().into_iter().find(|t| t.contains("不合 ASN 的命名規則")).expect("視窗收到通知");
    assert!(tip.contains("to=my other]"), "送進視窗用現名：{tip}");
    h.core.on_worker_line(res(&reply_block("my other", "好的我會改")), T0 + 1_002).await;
    assert!(h.core.log.has("answer to a bridge notice"), "當成回通知的話丟掉");
    assert!(bodies(&h, "好的我會改").is_empty(), "沒有轉給任何人");
}

/// #2498 前置條件 4（b）：扣住通知對回用的現名，是「登記轉交那一次實際送進視窗的現名」。
/// 登記之後、worker 回報已轉交之前對照表被換掉（視窗剛好改了名）：不能在回報那一刻再查一次，不然記成別的名字，CLI 回報的收件人對不回來
#[tokio::test]
async fn _2498_扣住通知_登記轉交之後對照表被換掉_仍對得回那封信() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    assert!(forwards_of(&h.said(), &uid(1))[0].contains(&format!("to={RAW}]")), "登記時送進視窗用現名");
    // 登記與「worker 說已轉交」之間，對照表被換成別的（這個視窗這一刻不在表裡）
    h.core.test_replace_name_map(vec![]);
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    h.core.on_worker_line(held_line(RAW), T0 + 3).await;
    let n = bodies(&h, "可能卡在");
    assert_eq!(n.len(), 1, "對得回寄件人：{n:?}");
    assert!(n[0].contains("你寄給 T-甲 的"), "{}", n[0]);
}

/// #2498 前置條件 4（a）：自動回信的名字來自設定，不進對照表、不經 `raw_of`。就算某個真視窗的 ASN 用的名字剛好同名，
/// 交給 worker 的轉交抬頭仍寫設定的名字，不能換成那個視窗的現名
#[tokio::test]
async fn _2498_自動回信的名字不經對照表_同名的視窗現名不會換進抬頭() {
    let mut h = standard().await;
    assert!(!h.core.name_map_is_empty());
    h.core.cfg.respond = Some("T-甲".into());
    h.core.refresh_roster(T0 + 1_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1_001).await;
    let fw = forwards_of(&h.said(), &uid(1));
    assert_eq!(fw.len(), 1, "{:?}", h.said());
    assert!(fw[0].contains("to=T-甲]") && !fw[0].contains(RAW), "抬頭寫設定的名字，不是真視窗的現名：{}", fw[0]);
}

/// #2498 前置條件 4（c）：名單走正式的 `refresh_roster` 算出名字，不是事後改寫。開關開著顯示 ASN 用的名字，
/// 關著照舊顯示視窗現名（同一份視窗、同一份存檔）
#[tokio::test]
async fn _2498_名單走正式路徑_開著顯示_asn_用的名字_關著顯示現名() {
    let on = standard().await;
    let names = |h: &H| h.core.roster_names();
    assert_eq!(names(&on), vec!["T-乙".to_string(), "T-甲".to_string()], "開著：現名不合規的顯示舊名");
    let off = rig(&[(5000, RAW, SID_A), (5001, "T-乙", SID_B)], &[("T-甲", SID_A)], false).await;
    assert_eq!(names(&off), vec!["T-乙".to_string(), RAW.to_string()], "關著：和以前一樣顯示現名");
}

#[tokio::test]
async fn 回信_視窗現名回的_對回_asn_用的名字的那封等待中的信() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    h.core.on_worker_line(res(&reply_block(RAW, "收到了這是回覆")), T0 + 3).await;
    assert_eq!(bodies(&h, "收到了這是回覆").len(), 1, "回覆寄回原寄件人，沒有被當成對不上的回覆丟掉");
    assert!(!h.core.log.has("unmatched"), "不走對不上的路");
}

#[tokio::test]
async fn 全形空格與半形空格視為同名_扣住通知照樣對回() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    // CLI 回報的收件人把空格寫成全形
    h.core.on_worker_line(held_line("my\u{3000}partner"), T0 + 3).await;
    let n = bodies(&h, "可能卡在");
    assert_eq!(n.len(), 1, "{n:?}");
    assert!(n[0].contains("你寄給 T-甲 的"), "{}", n[0]);
}

/// 開關關著、沒有對照：視窗現名用全形空格，信上寫半形空格也找得到它；它回的信也對得上等待中的信
#[tokio::test]
async fn 全形空格的視窗名_半形寫的信收得到_回信對得上等待中的那封() {
    let mut h = rig(&[(5000, "甲\u{3000}乙", SID_A)], &[], false).await;
    h.fr.put(mail(1, json!({"to_agent": "甲 乙"})));
    h.core.pull("test", T0 + 1).await;
    assert_eq!(forwards_of(&h.said(), &uid(1)).len(), 1, "找得到視窗：{:?}", h.said());
    send_to(&mut h.core, &uid(1), "甲 乙", "toolu_1", T0 + 2).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    h.core.on_worker_line(res(&reply_block("甲\u{3000}乙", "收到了這是回覆")), T0 + 3).await;
    assert_eq!(bodies(&h, "收到了這是回覆").len(), 1, "回覆寄回原寄件人");
    assert!(!h.core.log.has("unmatched"));
}

#[tokio::test]
async fn 兩個視窗算出同一個名字_不對映_各用各的現名() {
    // 視窗 A 現名 my partner（舊名 T-甲），視窗 B 現名就叫 T-甲：不能把寄給 T-甲 的信送給 A
    let mut h = rig(&[(5000, RAW, SID_A), (5001, "T-甲", SID_B)], &[("T-甲", SID_A)], true).await;
    assert!(h.core.name_map_is_empty(), "兩個都不對映");
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    let fw = forwards_of(&h.said(), &uid(1));
    assert!(fw.iter().all(|t| !t.contains(&format!("to={RAW}]"))), "不送進 my partner：{fw:?}");
}

#[tokio::test]
async fn 開關關著_對照表是空的_行為照舊() {
    let mut h = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    assert!(h.core.name_map_is_empty());
    h.fr.put(mail(1, json!({"to_agent": RAW})));
    h.core.pull("test", T0 + 1).await;
    let fw = forwards_of(&h.said(), &uid(1));
    assert_eq!(fw.len(), 1);
    assert!(fw[0].contains(&format!("to={RAW}]")));
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    h.core.on_worker_line(held_line(RAW), T0 + 3).await;
    let n = bodies(&h, "可能卡在");
    assert_eq!(n.len(), 1);
    assert!(n[0].contains(&format!("你寄給 {RAW} 的")), "{}", n[0]);
}

// ---- #2498 3b-2：對照檔、入口別名、失敗通知署名 ----

fn names_file(h: &H, pid: u32) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join("names").join(format!("{pid}.json"))).ok()?).ok()
}

#[tokio::test]
async fn 對照檔_寫現名與asn用的名字_合規的視窗沒有檔_改成合規就刪() {
    let mut h = standard().await;
    let v = names_file(&h, 5000).expect("現名不是 ASN 用的名字的視窗有一份對照檔");
    assert_eq!((v["pid"].as_u64(), v["sessionId"].as_str(), v["raw"].as_str(), v["effective"].as_str()), (Some(5000), Some(SID_A), Some(RAW), Some("T-甲")));
    assert!(names_file(&h, 5001).is_none(), "合規的視窗沒有檔");
    // 使用者把它改成合規的名字：表裡沒有它了，檔要跟著刪
    put_session_with_id(h.sessions.path(), 5000, "T-丙", SID_A);
    h.core.refresh_roster(T0 + 1_000).await;
    assert!(names_file(&h, 5000).is_none(), "名字回到一致，檔就刪");
}

#[tokio::test]
async fn 對照檔_視窗不見了就刪() {
    let mut h = standard().await;
    assert!(names_file(&h, 5000).is_some());
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    assert!(names_file(&h, 5000).is_none());
}

#[tokio::test]
async fn 對照檔_開關關著不寫_殘檔清掉() {
    let mut h = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    assert!(!h.work.path().join("names").exists(), "關著從頭到尾不建資料夾");
    // 殘檔（例如上一版留下的）：下一輪重掃就清掉
    std::fs::create_dir_all(h.work.path().join("names")).unwrap();
    std::fs::write(h.work.path().join("names").join("5000.json"), json!({"pid": 5000, "sessionId": SID_A, "raw": RAW, "effective": "T-甲"}).to_string()).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    assert!(names_file(&h, 5000).is_none());
}

#[tokio::test]
async fn 對照檔_收發室自動回信用的名字來自設定_不會被寫進去() {
    let mut h = standard().await;
    h.core.cfg.respond = Some("T-回信員".into());
    h.core.refresh_roster(T0 + 1_000).await;
    let names: Vec<String> = std::fs::read_dir(h.work.path().join("names")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert_eq!(names, vec!["5000.json".to_string()], "只有名單上對映過的 Claude 視窗有檔");
}

#[tokio::test]
async fn 對照檔_寫失敗_不影響送達_只記一次_log() {
    let mut h = standard().await;
    // names 變成一個檔案：資料夾建不起來
    std::fs::remove_dir_all(h.work.path().join("names")).unwrap();
    std::fs::write(h.work.path().join("names"), "x").unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(h.core.log.count("name files not written"), 1, "同一個原因只記一次");
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 2_001).await;
    assert!(forwards_of(&h.said(), &uid(1))[0].contains(&format!("to={RAW}]")), "照常送達");
}

#[tokio::test]
async fn 入口別名_信上寫的是視窗現名_當成寄給它的_asn_用的名字() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": RAW})));
    h.core.pull("test", T0 + 1).await;
    let fw = forwards_of(&h.said(), &uid(1));
    assert_eq!(fw.len(), 1, "不退回「找不到」：{:?}", h.said());
    assert!(fw[0].contains(&format!("to={RAW}]")));
    assert!(h.core.log.has(&format!("to={RAW} is a window's own name: treated as T-甲")));
    assert!(bodies(&h, "找不到名叫").is_empty());
    send_to(&mut h.core, &uid(1), RAW, "toolu_1", T0 + 2).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn 入口別名_對照表沒有的名字照舊退回_不亂猜() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "不存在的視窗"})));
    h.core.pull("test", T0 + 1).await;
    assert!(!bodies(&h, "找不到名叫「不存在的視窗」").is_empty());
    assert!(!h.core.log.has("is a window's own name"));
}

#[tokio::test]
async fn 轉交失敗通知_署名是_asn_用的名字_不是視窗現名() {
    let mut h = standard().await;
    h.fr.put(mail(1, json!({"to_agent": "T-甲"})));
    h.core.pull("test", T0 + 1).await;
    h.core.on_fail(&uid(1), "測試用失敗").await;
    let from: Vec<String> = h.fr.sent().iter().filter(|s| s["body"].as_str().is_some_and(|b| b.contains("測試用失敗"))).filter_map(|s| s["from_agent"].as_str().map(String::from)).collect();
    assert_eq!(from, vec!["T-甲".to_string()], "{:?}", h.fr.sent());
}
