//! #2498 H1：橋內以名字為鍵的各張表（搬表）、等待／登入通知、群組成員、改名擋下的通知，打開名單顯示之後用的名字。
//! 名單顯示開關正式值固定關著；這裡用 `set_show_effective` 打開，名單走正式的 `refresh_roster`（不事後改寫名單）。
//! 視窗現名「my partner」，ASN 用的名字「T-甲」（從存檔查到的最後一個合規名）。每一項都另有「開關關著、行為不變」的對照。
use super::rooms_launch::{rmsg, room, set_rooms};
use super::*;
use crate::bridge::known::{Known, WindowFacts, KNOWN_FILE};
use crate::bridge::login_alert::LoginWin;
use crate::launch::term::Relabel;
use std::collections::HashMap;

type Calls = Arc<Mutex<Vec<(String, String)>>>;

const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RAW: &str = "my partner";
const W: u64 = crate::bridge::wait_alert::WAIT_AFTER_MS;

struct Rig {
    h: H,
    calls: Calls,
}

/// windows＝(程序編號, 現名, 對話編號)；seed＝先存進 known-windows.json 的（合規名, 對話編號）；on＝名單顯示開關
async fn rig(windows: &[(u32, &str, &str)], seed: &[(&str, &str)], on: bool) -> Rig {
    let fr = FakeRelay::start();
    // 後台認得 partner_sync（回空清單）：不然第一輪就會被當成「後台沒這個動作」而停用，B8 要的「同步成功過」就不會發生
    fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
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
    let created: Arc<Mutex<HashMap<u32, u64>>> = Arc::new(Mutex::new(windows.iter().map(|(p, _, _)| (*p, 1000 + *p as u64)).collect()));
    core.set_created(Arc::new(move |p| created.lock().unwrap().get(&p).copied()));
    let calls: Calls = Arc::new(Mutex::new(Vec::new()));
    let c2 = calls.clone();
    core.set_relabel(Arc::new(move |o, n| {
        c2.lock().unwrap().push((o.to_string(), n.to_string()));
        Relabel::Done { rows: 1 }
    }));
    core.set_show_effective(on);
    core.refresh_roster(T0).await;
    Rig { h: H { core, fr, sink, work, sessions }, calls }
}

impl Rig {
    fn rename_in_file(&self, pid: u32, name: &str, sid: &str) {
        put_session_with_id(self.h.sessions.path(), pid, name, sid);
    }
    fn calls(&self) -> Vec<(String, String)> {
        self.calls.lock().unwrap().clone()
    }
    fn last_posted(&self) -> Vec<String> {
        let rosters = self.h.fr.rosters();
        rosters.last().unwrap()["agents"].as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap().to_string()).collect()
    }
    /// 送進視窗、含「你的名字改成」的通知
    fn told(&self) -> Vec<String> {
        self.h.said().into_iter().filter(|t| t.contains("你的名字改成")).collect()
    }
}

fn pair(a: &str, b: &str) -> (String, String) {
    (a.to_string(), b.to_string())
}

// ---- B1：改名搬表 ------------------------------------------------------------------------------

/// 現名不合規（ASN 用 T-甲）→ 改成合規的 T-乙：各表的鍵從 T-甲 搬到 T-乙（不是從現名「my partner」搬）
#[tokio::test]
async fn h1_b1_不合規改成合規_各表從_asn_名搬到新名() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    assert!(r.h.core.known_entry("T-甲").is_some(), "前提：打開後 known 的鍵是 ASN 用的名字");
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.plant_name_tables("T-甲", T0);
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls(), vec![pair("T-甲", "T-乙")], "終端標題記 ASN 用的名字（H2）：從 T-甲 換成 T-乙，不是現名「my partner」");
    let t = r.h.core.name_tables();
    assert_eq!(t.known, ["T-乙"], "{t:?}");
    assert_eq!(t.probed, ["T-乙"], "{t:?}");
    assert_eq!(t.active, ["T-乙"], "{t:?}");
    assert_eq!(t.last_requester, ["T-乙"], "{t:?}");
    assert_eq!(t.pending_targets, ["T-乙:Waiting", "T-甲:Forwarding"], "等回覆的信改收件名；轉交中的不動：{t:?}");
    assert!(!t.seen_run.contains(&"T-甲".to_string()), "{t:?}");
    assert!(t.missing.is_empty() && t.awaiting.is_empty() && t.partners.is_empty(), "{t:?}");
}

/// 合規的 T-丙 改成不合規的名字、沒有別的舊名：ASN 用的名字沿用 T-丙，沒變 → 各表不搬；終端標題也不動（H2：ASN 名沒變就不呼叫）
#[tokio::test]
async fn h1_b1_合規改成不合規_asn_名沒變_各表不動() {
    let mut r = rig(&[(5000, "T-丙", SID_A)], &[], true).await;
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.plant_name_tables("T-丙", T0);
    r.rename_in_file(5000, "bad name", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.calls().is_empty(), "ASN 用的名字沒變，標題本來就是對的，不呼叫終端出口：{:?}", r.calls());
    let t = r.h.core.name_tables();
    assert_eq!(t.known, ["T-丙"], "{t:?}");
    assert_eq!(t.probed, ["T-丙"], "{t:?}");
    assert_eq!(t.active, ["T-丙"], "{t:?}");
    assert_eq!(t.last_requester, ["T-丙"], "{t:?}");
    assert_eq!(t.pending_targets, ["T-丙:Forwarding", "T-丙:Waiting"], "{t:?}");
    assert_eq!(r.last_posted().iter().filter(|n| n.as_str() == "T-丙").count(), 1, "名單上還是 T-丙");
    assert!(r.h.core.log.has("name-keyed copies kept"), "log 記一行：ASN 用的名字沒變、表沒搬");
}

/// 沒有舊名可沿用：ASN 用的名字就是現名，全形與半形空格互改仍要搬（逐字比對，不用「同一個名字」的判斷）
#[tokio::test]
async fn h1_b1_沒有舊名_全形半形空格互改_仍搬() {
    let half = "甲 乙";
    let full = "甲\u{3000}乙";
    let mut r = rig(&[(5000, half, SID_A)], &[], true).await;
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.plant_name_tables(half, T0);
    r.rename_in_file(5000, full, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    let t = r.h.core.name_tables();
    assert_eq!(t.known, [full], "{t:?}");
    assert_eq!(t.last_requester, [full], "{t:?}");
    assert!(t.pending_targets.contains(&format!("{full}:Waiting")), "{t:?}");
}

/// 開關關著：各表的鍵就是現名，照現名搬（行為與以前完全一樣）——合規→不合規、不合規→合規各一次
#[tokio::test]
async fn h1_b1_開關關著_各表照現名搬_行為不變() {
    let mut r = rig(&[(5000, "T-丙", SID_A)], &[("T-丙", SID_A)], false).await;
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.plant_name_tables("T-丙", T0);
    r.rename_in_file(5000, "bad name", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    let t = r.h.core.name_tables();
    assert_eq!(t.known, ["bad name"], "{t:?}");
    assert_eq!(t.last_requester, ["bad name"], "{t:?}");
    assert_eq!(t.pending_targets, ["T-丙:Forwarding", "bad name:Waiting"], "{t:?}");
    assert!(!r.h.core.log.has("name-keyed copies kept"));
    r.h.core.plant_name_tables("bad name", T0 + 1_000);
    r.rename_in_file(5000, "T-丁", SID_A);
    r.h.core.refresh_roster(T0 + 2_000).await;
    let t = r.h.core.name_tables();
    assert_eq!(t.known, ["T-丁"], "{t:?}");
    assert_eq!(t.last_requester, ["T-丁"], "{t:?}");
}

// ---- H2：終端標題記 ASN 用的名字（B2）與一次性標題對齊（D2）-------------------------------------

/// 讓這個核心的終端標題名單來源回傳 `shared` 的內容，並數它被讀了幾次
fn fake_titles(r: &mut Rig, shared: &Arc<Mutex<Vec<String>>>) -> Arc<std::sync::atomic::AtomicUsize> {
    let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (s, n) = (shared.clone(), reads.clone());
    r.h.core.set_title_names(Arc::new(move || {
        n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        s.lock().unwrap().clone()
    }));
    reads
}

/// B2：開關關著，改名照現名呼叫終端出口（行為與以前一樣）
#[tokio::test]
async fn h2_b2_開關關著_終端標題照現名() {
    let mut r = rig(&[(5000, "T-丙", SID_A)], &[("T-丙", SID_A)], false).await;
    r.rename_in_file(5000, "bad name", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls(), vec![pair("T-丙", "bad name")]);
}

/// B2：標題還掛著舊的現名（打開名單顯示之後第一輪、剛好同一輪改名，D2 還沒對齊）：先用 ASN 用的名字找，找不到再用現名找一次，新名一律是 ASN 用的名字
#[tokio::test]
async fn h2_b2_標題還是舊現名_退一步用現名找_新名仍是_asn_名() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let calls = r.calls.clone();
    r.h.core.set_relabel(Arc::new(move |o, n| {
        calls.lock().unwrap().push((o.to_string(), n.to_string()));
        if o == "T-甲" {
            Relabel::NoRows
        } else {
            Relabel::Done { rows: 1 }
        }
    }));
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls(), vec![pair("T-甲", "T-乙"), pair(RAW, "T-乙")]);
}

/// D2：打開後第一輪，標題上還是現名的列換成 ASN 用的名字；已經是 ASN 用的名字的、沒有對應視窗的（別人）不動；之後每輪冪等
#[tokio::test]
async fn h2_d2_標題對齊成_asn_名_之後每輪冪等() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let shared = Arc::new(Mutex::new(vec![RAW.to_string(), "T-乙".to_string(), "別人".to_string()]));
    fake_titles(&mut r, &shared);
    r.h.core.refresh_roster(T0 + 500).await;
    assert_eq!(r.calls(), vec![pair(RAW, "T-甲")], "只對齊現名≠ASN 名的那一列");
    // 終端出口做完之後，標題名單變成 ASN 用的名字
    *shared.lock().unwrap() = vec!["T-甲".to_string(), "T-乙".to_string(), "別人".to_string()];
    r.h.core.refresh_roster(T0 + 1_000).await;
    r.h.core.refresh_roster(T0 + 1_500).await;
    assert_eq!(r.calls(), vec![pair(RAW, "T-甲")], "之後每輪什麼都不做");
}

/// D2：開關關著 ASN 用的名字就是現名，什麼都不做（連標題名單都不讀）
#[tokio::test]
async fn h2_d2_開關關著_什麼都不做() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let shared = Arc::new(Mutex::new(vec![RAW.to_string(), "T-甲".to_string()]));
    let reads = fake_titles(&mut r, &shared);
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.calls().is_empty(), "{:?}", r.calls());
    assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 0);
}

/// D2：新名被終端標題規則拒絕（理論上才會發生）：不通知、同一組只記一行 log，每輪不重複
#[tokio::test]
async fn h2_d2_被拒_只記一行_log() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    r.h.core.set_relabel(Arc::new(|_, _| Relabel::Rejected("標題最多 80 個字".into())));
    let shared = Arc::new(Mutex::new(vec![RAW.to_string()]));
    fake_titles(&mut r, &shared);
    r.h.core.refresh_roster(T0 + 500).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.h.core.log.count("term titles not aligned"), 1);
}

// ---- B6：改名被擋下的通知 ----------------------------------------------------------------------

/// 兩個視窗接力改名、其中一個被擋（接力）：通知寄給名單上的名字（T-甲，不是現名）；
/// 文字裡「改成」的是使用者剛打的現名，「還是顯示」的是 ASN 用的名字
async fn chained_rig(on: bool) -> Rig {
    let mut r = rig(&[(5000, "my old", SID_A), (5001, RAW, SID_B)], &[("T-甲", SID_A), ("T-乙", SID_B)], on).await;
    r.rename_in_file(5001, "T-丁", SID_B);
    r.rename_in_file(5000, RAW, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    r
}

#[tokio::test]
async fn h1_b6_改名被擋_寄給名單上的名字_文字用現名與_asn_名() {
    let r = chained_rig(true).await;
    let told = r.told();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].contains(&format!("你的名字改成「{RAW}」了")), "「改成」是使用者剛打的現名：{}", told[0]);
    assert!(told[0].contains("還是顯示「T-甲」") && !told[0].contains("my old"), "「還是顯示」是 ASN 用的名字：{}", told[0]);
    assert!(told[0].contains(&format!("to={RAW}]")), "送進視窗仍用現名：{}", told[0]);
    assert!(r.h.core.notice_told("T-甲"), "通知記在名單上的名字底下（視窗回這則通知時才認得出來）");
    assert!(!r.h.core.notice_told(RAW));
}

#[tokio::test]
async fn h1_b6_開關關著_通知照舊用現名() {
    let r = chained_rig(false).await;
    let told = r.told();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].contains(&format!("你的名字改成「{RAW}」了")) && told[0].contains("還是顯示「my old」"), "{}", told[0]);
    assert!(r.h.core.notice_told(RAW) && !r.h.core.notice_told("T-甲"));
}

// ---- B5：等待／登入通知 ------------------------------------------------------------------------

fn put_waiting(dir: &std::path::Path, pid: u32, name: &str, sid: &str, since: u64) {
    let v = json!({"pid": pid, "sessionId": sid, "cwd": "D:\\x", "startedAt": since, "version": "2.1.318", "peerProtocol": 1, "kind": "interactive", "entrypoint": "cli",
        "name": name, "nameSource": "cli", "updatedAt": since, "status": "waiting", "waitingFor": "permission prompt", "statusUpdatedAt": since});
    std::fs::write(dir.join(format!("{pid}.json")), v.to_string()).unwrap();
}

async fn wait_window_for(on: bool) -> String {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], on).await;
    r.h.core.cfg.wait_alert = true;
    put_waiting(r.h.sessions.path(), 5000, RAW, SID_A, T0);
    r.h.core.refresh_roster(T0 + W).await;
    r.h.core.wait_notice_tick(T0 + W).await;
    let n = r.h.fr.wait_notices();
    assert_eq!(n.len(), 1, "{n:?}");
    n[0]["window"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn h1_b5_等待通知的視窗名_和名單同名() {
    assert_eq!(wait_window_for(true).await, "T-甲");
}

#[tokio::test]
async fn h1_b5_開關關著_等待通知仍用現名() {
    assert_eq!(wait_window_for(false).await, RAW);
}

/// 登入通知：終端標題上的名字不管是現名或 ASN 用的名字，都要找得到對話編號，上傳用名單上的名字
#[tokio::test]
async fn h1_b5_登入通知_現名或_asn_名都找得到對話編號() {
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let want = vec![LoginWin::new("T-甲", Some(SID_A))];
    assert_eq!(r.h.core.login_wins(&[RAW.to_string()]), want, "標題是現名（今天的樣子）");
    assert_eq!(r.h.core.login_wins(&["T-甲".to_string()]), want, "標題是 ASN 用的名字（H2 之後）");
}

#[tokio::test]
async fn h1_b5_開關關著_登入通知照現名() {
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    assert_eq!(r.h.core.login_wins(&[RAW.to_string()]), vec![LoginWin::new(RAW, Some(SID_A))]);
}

// ---- B7：群組成員 ------------------------------------------------------------------------------

/// 這一則群組訊息被轉交給哪個視窗（轉交指令裡的收件視窗）
fn room_targets(said: &[String]) -> Vec<String> {
    said.iter().filter(|t| t.starts_with("[BRIDGE-FORWARD") && t.contains("[群組")).map(|t| t.lines().next().unwrap().split("to=").nth(1).unwrap().trim_end_matches(']').to_string()).collect()
}

async fn room_to(member: &str, on: bool) -> (Vec<String>, Vec<Value>, Value) {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], on).await;
    let who = member.split('~').nth(1).unwrap();
    set_rooms(&r.h, vec![room(vec![rmsg(2, json!({"forMe": {who: true}}))], json!([{"member": member, "read_seq": 1}]))]);
    r.h.core.pull("test", T0 + 1).await;
    let reads = r.h.fr.st.lock().unwrap().room_reads.clone();
    let cursor: Value = serde_json::from_str(&std::fs::read_to_string(r.h.work.path().join("rooms-cursor.json")).unwrap_or_else(|_| "{}".into())).unwrap();
    (room_targets(&r.h.said()), reads, cursor)
}

/// 後台成員字串存的是打開前的現名（T~my partner）：先換成名單上的名字再找視窗，才找得到；送進視窗用現名
#[tokio::test]
async fn h1_b7_群組成員存的是現名_打開後找得到視窗() {
    let (to, reads, cursor) = room_to("T~my partner", true).await;
    assert_eq!(to, [RAW], "轉交給現名「my partner」那個視窗");
    assert!(reads.iter().any(|r| r["as_agent"] == RAW), "對後台讀群組仍用成員字串裡的名字（後台認的是它）：{reads:?}");
    assert_eq!(cursor["R1|T~my partner"].as_u64(), Some(2), "游標與重補的鍵都是成員字串，不受名字換算影響：{cursor}");
}

/// 後台成員字串存的就是 ASN 用的名字（T~T-甲）：本來就找得到，換算不能弄壞它
#[tokio::test]
async fn h1_b7_群組成員存的是_asn_名_仍找得到視窗() {
    let (to, reads, _) = room_to("T~T-甲", true).await;
    assert_eq!(to, [RAW]);
    assert!(reads.iter().any(|r| r["as_agent"] == "T-甲"));
}

#[tokio::test]
async fn h1_b7_開關關著_群組照現名轉交() {
    let (to, reads, cursor) = room_to("T~my partner", false).await;
    assert_eq!(to, [RAW]);
    assert!(reads.iter().any(|r| r["as_agent"] == RAW));
    assert_eq!(cursor["R1|T~my partner"].as_u64(), Some(2));
}

// ---- H4a：送給畫面的名字一律是 ASN 用的名字；收進來的名字在入口換回現名 ------------------------------

/// 活著的視窗（讀 sessions 檔，和正式版同一條讀法）
fn live_windows(r: &Rig) -> Vec<crate::bridge::roster::Window> {
    crate::bridge::roster::read_sessions_with(r.h.sessions.path(), |_, _| true, 0, "").unwrap()
}

fn names_of(r: &Rig) -> crate::bridge::name_map::SharedNames {
    r.h.core.shared_names()
}

/// 本機視窗清單（`local_windows` 回給畫面的）：名字是 ASN 用的名字，和名單上傳的名字同一個鍵；前端拿它比對才不會把這位標成離線
#[tokio::test]
async fn h4a_本機視窗清單_名字是_asn_名_和名單同一個鍵() {
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    let view = crate::bridge::name_map::local_view(&live_windows(&r), &crate::bridge::name_map::read_names(&names));
    let shown: Vec<String> = view.as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap().to_string()).collect();
    assert_eq!(shown, ["T-甲"], "{view}");
    assert!(r.last_posted().contains(&shown[0]), "名單上傳的是同一個名字：{:?}", r.last_posted());
}

#[tokio::test]
async fn h4a_開關關著_本機視窗清單照現名() {
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let names = names_of(&r);
    let view = crate::bridge::name_map::local_view(&live_windows(&r), &crate::bridge::name_map::read_names(&names));
    assert_eq!(view[0]["name"], RAW);
    assert!(r.last_posted().contains(&RAW.to_string()));
}

/// 名字對照表只有一份：橋、遠端操作（`PartnerOps`）、`Manager` 拿到的是同一個 Arc，Core 一寫、大家馬上讀得到
#[tokio::test]
async fn h4a_對照表只有一份_橋與遠端操作讀同一個() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), r.h.work.path().to_path_buf(), r.h.work.path().to_path_buf());
    r.h.core.share_names(mgr.names());
    assert!(r.h.core.name_map_is_empty(), "全新的 Manager 表本來就是空的（開關打開時換上不清空，見 h4b_橋重啟…）");
    let ops = crate::bridge::partner_ops::PartnerOps::system(r.h.core.relay.clone(), r.h.core.log.clone(), r.h.work.path().to_path_buf(), r.h.work.path().join("handoff"), r.h.sessions.path().to_path_buf(), r.h.core.cfg.status_dir.clone(), "T-收發室".into(), Arc::new(|| 0));
    r.h.core.set_partner_ops(ops.clone());
    assert!(r.h.core.shared_names().same_table(&mgr.names()) && ops.names_arc().same_table(&mgr.names()), "三邊同一份，不是副本");
    r.h.core.refresh_roster(T0 + 500).await;
    assert_eq!(crate::bridge::name_map::read_names(&mgr.names()).effective_of_raw(RAW), "T-甲", "Core 寫的，Manager 馬上讀得到");
    assert_eq!(crate::bridge::name_map::read_names(&ops.names_arc()).effective_of_raw(RAW), "T-甲", "遠端操作也是");
}

/// 讀畫面監看：sessions 的視窗名換成 ASN 用的名字，才跟終端標題（H2 記的是 ASN 用的名字）對得上
#[tokio::test]
async fn h4a_畫面監看_session_名換成_asn_名_比對得上() {
    use crate::launch::screen_watch::{match_sessions, sessions_by_asn};
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let partners = vec![("7".to_string(), "T-甲".to_string())];
    let sessions = sessions_by_asn(live_windows(&r), &crate::bridge::name_map::read_names(&names_of(&r)));
    assert_eq!(match_sessions(&partners, &sessions), vec![("7".to_string(), SID_A.to_string())]);
}

#[tokio::test]
async fn h4a_開關關著_畫面監看照現名比() {
    use crate::launch::screen_watch::{match_sessions, sessions_by_asn};
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let sessions = sessions_by_asn(live_windows(&r), &crate::bridge::name_map::read_names(&names_of(&r)));
    assert_eq!(match_sessions(&[("7".to_string(), RAW.to_string())], &sessions), vec![("7".to_string(), SID_A.to_string())]);
    assert!(match_sessions(&[("7".to_string(), "T-甲".to_string())], &sessions).is_empty(), "行為與以前相同：ASN 名對不上現名");
}

/// 找活著的視窗（手機與本機畫面的確認框入口）：現名或 ASN 用的名字都找得到同一個程序
#[tokio::test]
async fn h4a_找活著的視窗_現名或_asn_名都找得到() {
    use crate::launch::screen_watch::live_pid_named;
    let r = rig(&[(5000, RAW, SID_A), (5001, "T-乙", SID_B)], &[("T-甲", SID_A)], true).await;
    let (live, names) = (live_windows(&r), names_of(&r));
    let names = crate::bridge::name_map::read_names(&names);
    assert_eq!(live_pid_named(&live, &names, "T-甲"), Some(5000));
    assert_eq!(live_pid_named(&live, &names, RAW), Some(5000));
    assert_eq!(live_pid_named(&live, &names, "T-乙"), Some(5001), "沒對映的視窗照舊");
    assert_eq!(live_pid_named(&live, &names, "別人"), None);
}

#[tokio::test]
async fn h4a_開關關著_找活著的視窗只認現名() {
    use crate::launch::screen_watch::live_pid_named;
    let r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let (live, names) = (live_windows(&r), names_of(&r));
    let names = crate::bridge::name_map::read_names(&names);
    assert_eq!(live_pid_named(&live, &names, RAW), Some(5000));
    assert_eq!(live_pid_named(&live, &names, "T-甲"), None, "行為與以前相同");
}

/// 工作管理員：視窗名單上的名字換成 ASN 用的名字，和「認得的名字」（known-windows.json 的鍵）才是同一個鍵，同一位不會列成開著又沒開
#[tokio::test]
async fn h4a_工作管理員_視窗名換成_asn_名() {
    let on = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let shown: Vec<String> = crate::launch::taskmgr::claude_named(Some(live_windows(&on)), &names_of(&on)).unwrap().into_iter().map(|w| w.name).collect();
    assert_eq!(shown, ["T-甲"]);
    let off = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let shown: Vec<String> = crate::launch::taskmgr::claude_named(Some(live_windows(&off)), &names_of(&off)).unwrap().into_iter().map(|w| w.name).collect();
    assert_eq!(shown, [RAW], "開關關著原樣");
    // 讀不到視窗名單照舊回錯，不當成沒有程式
    assert!(crate::launch::taskmgr::claude_named(None, &names_of(&off)).is_err());
}

/// 沒登記共用對照表就查名字：測試版直接 panic（接線漏了不能悄悄退回現名）；正式版是記一行 log（`names_not_registered`）
#[cfg(feature = "gui")]
#[test]
#[should_panic(expected = "還沒登記")]
fn h4a_沒登記共用對照表就查名字_測試版直接_panic() {
    crate::launch::term::with_names(|_| ());
}

/// 不靠 Tauri 也能守的接線：呼叫處改回現名、或拿掉登記，這幾支就紅（行為測試只蓋得到換算本身）
#[test]
fn h4a_接線_登記共用對照表與各呼叫處都用換算() {
    let src = |f: &str| {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(f);
        std::fs::read_to_string(root).unwrap().replace("\r\n", "\n")
    };
    // 取頂層函式的本體文字：從簽名到第一個獨佔一行的 `}`
    let chunk = |text: &str, sig: &str| -> String {
        let at = text.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
        let rest = &text[at..];
        rest[..rest.find("\n}\n").unwrap_or_else(|| panic!("{sig} 找不到結尾"))].to_string()
    };
    let lib = src("lib.rs");
    // 登記：建好 Manager 之後、同一個 Manager 的對照表，整個 lib.rs 只能一次
    let mgr_at = lib.find("bridge::Manager::new(").expect("lib.rs 要建 Manager");
    let reg = "launch::term::set_shared_names(bridge_mgr.names())";
    assert_eq!(lib.matches(reg).count(), 1, "lib.rs 要登記一次共用的名字對照表（沒登記，讀畫面監看與找視窗會退回現名）");
    assert!(lib.find(reg).unwrap() > mgr_at, "登記要在建好 Manager 之後");
    assert!(!lib.lines().any(|l| l.trim_start().starts_with("//") && l.contains(reg)), "登記被註解掉了");
    // 本機視窗清單：經 Manager 的對照表、走 local_windows_with（H4c：快照或直接讀，兩條路都經 local_view 用共用對照表換名字）
    let lw = chunk(&lib, "async fn local_windows(");
    assert!(lw.contains("m.names()") && lw.contains("local_windows_with(&names,"), "local_windows 要用共用對照表換名字：{lw}");
    let map = src("bridge/name_map.rs");
    let with = chunk(&map, "pub fn local_windows_with(");
    assert!(with.contains("snapshot_view(") && with.contains("local_view(&list, &read_names(names))"), "直接讀的那條路要查共用對照表換名字：{with}");
    assert!(map.contains("SnapshotState::Fresh(local_view(&s.windows, self))"), "快照那條路要用同一把鎖裡的對照表換名字");
    // 工作管理員：把共用對照表傳進 collect
    let tm = chunk(&lib, "async fn task_manager_list(");
    assert!(tm.contains("m.names()") && tm.contains("collect(") && tm.contains("&names)"), "task_manager_list 要把共用對照表傳給 collect：{tm}");
    let collect = chunk(&src("launch/taskmgr.rs"), "pub(crate) fn collect(");
    assert!(collect.contains("claude_named(claude_read, names)"), "collect 的視窗名單要經 claude_named 換算：{collect}");
    // 讀畫面監看、找活著的視窗
    let term = src("launch/term.rs");
    let live = chunk(&term, "fn live_session_named(");
    assert!(live.contains("with_names(") && live.contains("live_pid_named("), "live_session_named 要經共用對照表比對：{live}");
    let watch = chunk(&term, "pub fn start_screen_watch(");
    assert!(watch.contains("with_names(") && watch.contains("sessions_by_asn("), "讀畫面監看的 sessions 要換成 ASN 名：{watch}");
    // 切換／關閉找窗格：RealOs 要走 mux_session_by_asn
    let sw = src("launch/switch.rs");
    let at = sw.find("fn mux_session_of(&self, pid: u32) -> Option<String> {\n        // 名字從").expect("RealOs::mux_session_of");
    let body = &sw[at..sw[at..].find("\n    }\n").map(|i| at + i).unwrap()];
    assert!(body.contains("mux_session_by_asn(") && body.contains("effective_name_of"), "RealOs::mux_session_of 要先把現名換成 ASN 名：{body}");
}

/// 型別保證只有橋能寫（不靠字串比對）：對外只有 read；寫入把手 `write` 只開放給 `bridge::core`
#[test]
fn h4a_共用對照表_對外只讀_寫入只開給橋的核心() {
    let s = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/core/shared_names.rs")).unwrap().replace("\r\n", "\n");
    assert!(s.contains("pub(in crate::bridge::core) fn write_for("), "寫入把手 write_for 只准開給 bridge::core");
    assert!(s.contains("pub(in crate::bridge) fn invalidate("), "invalidate 只准開給 bridge（Manager::stop）");
    assert!(s.contains("pub(in crate::bridge::core) fn claim("), "claim 只准開給 bridge::core（Core::share_names）");
    assert!(!s.lines().any(|l| (l.contains("fn write_for(") || l.contains("fn invalidate(") || l.contains("fn claim(")) && l.trim_start().starts_with("pub fn")), "寫入相關的方法不准是公開的");
    assert!(s.contains("#[cfg(test)]\n    pub(crate) fn test_write("), "測試用的寫入口只在測試建置");
}

// ---- H4b：前端傳進命令入口的名字，入口換成現名再往下查 ---------------------------------------------------

fn shared_of(pairs: &[(&str, &str)]) -> crate::bridge::name_map::SharedNames {
    let s = crate::bridge::name_map::SharedNames::default();
    *s.test_write() = crate::bridge::name_map::NameMap::for_test(pairs);
    s
}

fn session_json(pid: u32, name: &str) -> serde_json::Value {
    json!({ "pid": pid, "name": name, "sessionId": SID_A, "kind": "interactive", "startedAt": 1 })
}

/// 子代理、背景工作、切換模型、倉庫查詢都是拿名字去比 sessions 的現名（`pick_session_pid`）：
/// 畫面傳來的是 ASN 用的名字，入口換成現名之後找得到；不換就找不到（H4b 修的毛病）
#[test]
fn h4b_入口換成現名_比_sessions_找得到() {
    let sessions = vec![session_json(5000, RAW)];
    let names = shared_of(&[("T-甲", RAW)]);
    let at_entry = crate::bridge::name_map::raw_name(&names, "T-甲");
    assert_eq!(at_entry, RAW);
    assert_eq!(crate::launch::console::pick_session_pid(&sessions, &at_entry, |_| true), Some(5000));
    assert_eq!(crate::launch::console::pick_session_pid(&sessions, "T-甲", |_| true), None, "沒換的話就是修之前的樣子：找不到");
}

#[test]
fn h4b_開關關著_入口名字原樣_行為不變() {
    let sessions = vec![session_json(5000, "T-乙")];
    let names = shared_of(&[]);
    assert_eq!(crate::bridge::name_map::raw_name(&names, "T-乙"), "T-乙");
    assert_eq!(crate::launch::console::pick_session_pid(&sessions, &crate::bridge::name_map::raw_name(&names, "T-乙"), |_| true), Some(5000));
    assert_eq!(crate::bridge::name_map::raw_name(&names, RAW), RAW, "現名也原樣");
}

/// 主控台前台／背景：找程序比現名、比終端標題仍用 ASN 用的名字，兩個名字各管各的
#[test]
fn h4b_主控台請求_找程序用現名_終端標題用_asn_名() {
    use crate::launch::console_resolve::{resolve_pid, Ask, Sources};
    let src = Sources { sessions: vec![session_json(5000, RAW)], ..Default::default() };
    let names = shared_of(&[("T-甲", RAW)]);
    let req = crate::launch::PartnerConsoleReq { engine: "claude".into(), name: "T-甲".into(), visible: None, kind: None, pid: None, session_name: None };
    let raw = crate::bridge::name_map::raw_name(&names, &req.name);
    let req = req.with_session_name(raw);
    assert_eq!(req.name, "T-甲", "比終端標題的名字不動");
    assert_eq!(req.session_name(), RAW);
    let ask = Ask { engine: &req.engine, name: req.session_name(), kind: "", pid: None };
    assert_eq!(resolve_pid(&ask, &src, &|_| true), Ok(5000));
    let before = Ask { engine: &req.engine, name: &req.name, kind: "", pid: None };
    assert!(resolve_pid(&before, &src, &|_| true).is_err(), "沒換的話找不到");
}

#[test]
fn h4b_開關關著_主控台請求照原名() {
    use crate::launch::console_resolve::{resolve_pid, Ask, Sources};
    let src = Sources { sessions: vec![session_json(5000, "T-乙")], ..Default::default() };
    let names = shared_of(&[]);
    let req = crate::launch::PartnerConsoleReq { engine: "claude".into(), name: "T-乙".into(), visible: None, kind: None, pid: None, session_name: None };
    let raw = crate::bridge::name_map::raw_name(&names, &req.name);
    let req = req.with_session_name(raw);
    assert_eq!(req.session_name(), "T-乙");
    assert_eq!(resolve_pid(&Ask { engine: &req.engine, name: req.session_name(), kind: "", pid: None }, &src, &|_| true), Ok(5000));
}

/// `session_name` 只由入口記，不從前端收：JSON 帶了 `session_name` 也要被忽略（拿掉 `#[serde(skip)]` 會紅），
/// 否則前端可以自己塞現名，繞過入口的換算。內部呼叫與前端沒帶時 `session_name()` 退回 `name`
#[test]
fn h4b_前端帶的_session_name_不收() {
    use crate::launch::PartnerConsoleReq;
    let req: PartnerConsoleReq = serde_json::from_value(json!({ "engine": "claude", "name": "T-甲", "session_name": "別人的視窗現名" })).unwrap();
    assert_eq!(req.session_name, None, "前端塞進來的 session_name 要被忽略");
    assert_eq!(req.session_name(), "T-甲", "沒記現名就用 name");
    let out = serde_json::to_value(req.with_session_name(RAW.into())).unwrap();
    assert!(out.get("session_name").is_none(), "也不寫出去");
}

/// 橋重啟（開關打開）：換上 Manager 那份共用表時不清空，第一輪重算之前本機視窗清單仍回 ASN 用的名字，畫面不會閃「離線」
#[tokio::test]
async fn h4b_橋重啟換上共用表_第一輪前本機視窗清單仍是_asn_名() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), r.h.work.path().to_path_buf(), r.h.work.path().to_path_buf());
    *mgr.names().test_write() = crate::bridge::name_map::NameMap::for_test(&[("T-甲", RAW)]); // 上一個橋最後算出的對照
    r.h.core.share_names(mgr.names());
    let view = crate::bridge::name_map::local_view(&live_windows(&r), &crate::bridge::name_map::read_names(&mgr.names()));
    assert_eq!(view[0]["name"], "T-甲", "第一輪 refresh 之前就換算得出來：{view}");
    r.h.core.refresh_roster(T0 + 500).await;
    assert_eq!(crate::bridge::name_map::read_names(&mgr.names()).effective_of_raw(RAW), "T-甲", "第一輪整份換成這一輪算出的");
    // 視窗不在了：第一輪之後留不下舊的對映
    let mut gone = rig(&[], &[], true).await;
    let mgr2 = crate::bridge::Manager::new(None, None, "T".into(), gone.h.work.path().to_path_buf(), gone.h.work.path().to_path_buf());
    *mgr2.names().test_write() = crate::bridge::name_map::NameMap::for_test(&[("T-甲", RAW)]);
    gone.h.core.share_names(mgr2.names());
    gone.h.core.refresh_roster(T0 + 500).await;
    assert!(crate::bridge::name_map::read_names(&mgr2.names()).is_empty(), "舊對映不留");
}

#[tokio::test]
async fn h4b_開關關著_橋重啟換上共用表照舊清空() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], false).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), r.h.work.path().to_path_buf(), r.h.work.path().to_path_buf());
    *mgr.names().test_write() = crate::bridge::name_map::NameMap::for_test(&[("T-甲", RAW)]);
    r.h.core.share_names(mgr.names());
    assert!(crate::bridge::name_map::read_names(&mgr.names()).is_empty(), "開關關著表一定是空的");
    let view = crate::bridge::name_map::local_view(&live_windows(&r), &crate::bridge::name_map::read_names(&mgr.names()));
    assert_eq!(view[0]["name"], RAW);
}

/// 橋重啟：舊 Core 在新 Core 換上共用表之後才寫入（舊橋還沒完全停）→ 丟掉，不能蓋掉新橋的對照
#[tokio::test]
async fn h4b_舊橋在新橋換上後寫入_不生效() {
    let mut old = rig(&[(5001, "other partner", SID_B)], &[("T-乙", SID_B)], true).await;
    let mut new = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), new.h.work.path().to_path_buf(), new.h.work.path().to_path_buf());
    old.h.core.share_names(mgr.names());
    new.h.core.share_names(mgr.names()); // 新橋換上：領到比舊橋新的世代
    new.h.core.refresh_roster(T0 + 500).await;
    assert_eq!(crate::bridge::name_map::read_names(&mgr.names()).effective_of_raw(RAW), "T-甲");
    old.h.core.refresh_roster(T0 + 600).await; // 舊橋收尾時又算一次、又寫一次
    let shared = mgr.names();
    let t = crate::bridge::name_map::read_names(&shared);
    assert_eq!(t.effective_of_raw(RAW), "T-甲", "舊橋的寫入不能蓋掉新橋的對照");
    assert_eq!(t.effective_of_raw("other partner"), "other partner", "舊橋算出的對映沒有進來");
}

/// 橋真的停了：表清空、舊 Core 之後再寫也進不來；開關關著表本來就空，行為不變
#[tokio::test]
async fn h4b_橋停了_表清空_舊橋收尾寫不進來() {
    let mut r = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), r.h.work.path().to_path_buf(), r.h.work.path().to_path_buf());
    r.h.core.share_names(mgr.names());
    r.h.core.refresh_roster(T0 + 500).await;
    assert_eq!(crate::bridge::name_map::read_names(&mgr.names()).effective_of_raw(RAW), "T-甲");
    mgr.stop();
    assert!(crate::bridge::name_map::read_names(&mgr.names()).is_empty(), "停掉後畫面不留舊對映");
    r.h.core.refresh_roster(T0 + 600).await;
    assert!(crate::bridge::name_map::read_names(&mgr.names()).is_empty(), "舊橋收尾的寫入進不來");
}

/// 守門：對照表空的（開關關著）時，找活著的視窗不能把含全形空格的名字當成相同（若改回 `NameMap::window_is` 的比法會紅）
#[tokio::test]
async fn h4b_找活著的視窗_空表時全形空格不當成相同() {
    use crate::launch::screen_watch::live_pid_named;
    let r = rig(&[(5000, "my partner", SID_A)], &[], false).await;
    let (live, names) = (live_windows(&r), names_of(&r));
    let names = crate::bridge::name_map::read_names(&names);
    assert_eq!(live_pid_named(&live, &names, "my partner"), Some(5000));
    assert_eq!(live_pid_named(&live, &names, "my\u{3000}partner"), None, "行為與以前相同：逐字比，不把全形空格當同名");
}

// ---- H4c：本機視窗清單讀橋這一輪的快照（跟對照表同一輪） ----------------------------------------------

use crate::bridge::name_map::{local_windows_with, read_names, FallbackNote, SnapshotState};

/// `local_windows` 命令的本體：直接讀的那條路讀這個 rig 的 sessions 檔
fn local_list(r: &Rig, names: &crate::bridge::name_map::SharedNames, now_ms: u64) -> (Value, Option<FallbackNote>) {
    let (view, note) = local_windows_with(names, now_ms, || Some(live_windows(r)));
    (view.expect("讀得到"), note)
}

fn real_now() -> u64 {
    crate::heartbeat::now_ms()
}

fn snapshot_of(names: &crate::bridge::name_map::SharedNames) -> SnapshotState {
    read_names(names).snapshot_view(real_now())
}

/// 改名成不合規、橋還沒輪到重算的空檔：本機清單仍回 ASN 用的名字，和名單上傳的是同一個鍵（以前回現名，前端把這位標成離線）
#[tokio::test]
async fn h4c_改名空檔_本機清單仍是_asn_名() {
    let r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    r.rename_in_file(5000, RAW, SID_A);
    let (view, note) = local_list(&r, &names_of(&r), real_now());
    assert_eq!(view[0]["name"], "T-甲", "{view}");
    assert!(r.last_posted().contains(&"T-甲".to_string()), "名單上的是同一個鍵：{:?}", r.last_posted());
    assert_eq!(note, None);
}

#[tokio::test]
async fn h4c_開關關著_本機清單照舊直接讀() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], false).await;
    let names = names_of(&r);
    assert_eq!(snapshot_of(&names), SnapshotState::Absent, "開關關著：名單回報不寫快照");
    r.rename_in_file(5000, RAW, SID_A);
    let direct = crate::bridge::name_map::local_view(&live_windows(&r), &read_names(&names));
    let (view, note) = local_list(&r, &names, real_now());
    assert_eq!(view, direct, "和直接讀完全相同");
    assert_eq!((view[0]["name"].as_str(), note), (Some(RAW), None));
    // 監看那一輪也不寫快照、不碰對照表
    r.h.core.test_replace_name_map(vec![pair("留著", "看有沒有被改")]);
    r.h.core.watch_local(T0 + 10).await;
    assert_eq!(snapshot_of(&names), SnapshotState::Absent);
    assert_eq!(read_names(&names).effective_of_raw("看有沒有被改"), "留著", "開關關著監看不寫對照表");
}

#[tokio::test]
async fn h4c_快照過期_退回直接讀_只記一次() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    r.rename_in_file(5000, RAW, SID_A);
    let (view, note) = local_list(&r, &names, real_now() + 3_000);
    assert_eq!((view[0]["name"].as_str(), note), (Some("T-甲"), None), "5 秒內用快照");
    let (view, note) = local_list(&r, &names, real_now() + 6_000);
    assert_eq!((view[0]["name"].as_str(), note), (Some(RAW), Some(FallbackNote::Started)), "超過 5 秒：直接讀再查表（這時表還是舊的）");
    for _ in 0..3 {
        assert_eq!(local_list(&r, &names, real_now() + 6_000).1, None, "退回期間不重複記");
    }
    r.h.core.refresh_roster(T0 + 500).await;
    let (view, note) = local_list(&r, &names, real_now());
    assert_eq!((view[0]["name"].as_str(), note), (Some("T-甲"), Some(FallbackNote::Recovered)));
    assert_eq!(local_list(&r, &names, real_now()).1, None, "恢復也只記一次");
    // 直接讀也讀不到：回 None（命令回錯誤），不當成空清單
    assert_eq!(local_windows_with(&names, real_now() + 6_000, || None).0, None);
}

/// 監看一輪（還在回報名單的防抖間隔內、不重拉名單）之後，快照裡的狀態、上下文、系統管理員標記都是新的
#[tokio::test]
async fn h4c_watch_local_每秒換快照() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    let (view, _) = local_list(&r, &names, real_now());
    assert_eq!((view[0]["status"].as_str(), view[0]["context_pct"].as_u64(), view[0]["elevated"].as_bool()), (Some("idle"), None, Some(false)));
    std::fs::create_dir_all(&r.h.core.cfg.status_dir).unwrap();
    std::fs::write(r.h.core.cfg.status_dir.join(format!("{SID_A}.json")), json!({"sessionId": SID_A, "state": "busy", "at": T0 + 10, "context": {"percent": 42}}).to_string()).unwrap();
    r.h.core.set_elevated_check(Arc::new(|_| true));
    let posted = r.h.fr.rosters().len();
    assert!(!r.h.core.watch_local(T0 + 10).await);
    assert_eq!(r.h.fr.rosters().len(), posted, "這一輪沒有回報名單：快照是監看自己換的");
    // 不給直接讀：值只能來自快照
    let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
    assert_eq!((view[0]["status"].as_str(), view[0]["context_pct"].as_u64(), view[0]["elevated"].as_bool()), (Some("busy"), Some(42), Some(true)), "{view}");
}

/// 監看換快照時對照表同一輪重算：改成不合規名之後、名單還沒重拉，本機清單就回 ASN 用的名字
#[tokio::test]
async fn h4c_watch_local_對照表同一輪換上() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    r.rename_in_file(5000, RAW, SID_A);
    let posted = r.h.fr.rosters().len();
    assert!(!r.h.core.watch_local(T0 + 10).await);
    assert_eq!(r.h.fr.rosters().len(), posted);
    assert_eq!(read_names(&names).effective_of_raw(RAW), "T-甲", "對照表跟著這一輪換");
    let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
    assert_eq!(view[0]["name"], "T-甲", "{view}");
}

/// 模擬「橋剛讀完某個 sessions 檔，視窗就改了名（或檔案正在重寫）」：判活的檢查是在讀完那個檔的內容之後才呼叫的，
/// 在檢查裡改檔，同一輪若再讀第二次就會拿到新名字，而用第一次內容算的對照表沒有它。回傳檢查被呼叫的次數（＝讀了幾次）
fn rename_right_after_read(r: &mut Rig) -> Arc<std::sync::atomic::AtomicUsize> {
    let dir = r.h.sessions.path().to_path_buf();
    let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = reads.clone();
    r.h.core.set_claude_check(Arc::new(move |pid| {
        count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        put_session_with_id(&dir, pid, RAW, SID_A);
        true
    }));
    reads
}

#[tokio::test]
async fn h4c_watch_local_只讀一次_讀完就改名_快照與對照表仍是同一份() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    let reads = rename_right_after_read(&mut r);
    assert!(!r.h.core.watch_local(T0 + 10).await);
    let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
    assert_eq!(view[0]["name"], "T-甲", "快照出現了對照表沒有的新現名，這位會被前端判離線：{view}");
    assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 1, "監看一輪只讀一次");
    // 下一輪讀到新現名：對照表同一輪跟上
    r.h.core.watch_local(T0 + 20).await;
    let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
    assert_eq!(view[0]["name"], "T-甲", "{view}");
    assert_eq!(read_names(&names).effective_of_raw(RAW), "T-甲");
}

#[tokio::test]
async fn h4c_refresh_roster_只讀一次_讀完就改名_快照與對照表仍是同一份() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[("T-甲", SID_A)], true).await;
    let names = names_of(&r);
    let reads = rename_right_after_read(&mut r);
    r.h.core.refresh_roster(T0 + 500).await;
    let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
    assert_eq!(view[0]["name"], "T-甲", "{view}");
    assert!(r.last_posted().contains(&"T-甲".to_string()), "名單同一個鍵：{:?}", r.last_posted());
    assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 1, "名單回報一輪只讀一次");
}

/// 本機視窗清單原本就不排除任何視窗，快照要一樣含收發室；名單、對照表、監看的指紋用拿掉它的那份
#[tokio::test]
async fn h4c_快照含收發室視窗_名單與監看指紋不含() {
    const MAILBOX: &str = "T-收發室";
    let mut r = rig(&[(5000, "T-甲", SID_A), (5001, MAILBOX, SID_B)], &[], true).await;
    let names = names_of(&r);
    let snapshot_names = || -> Vec<String> {
        let view = local_windows_with(&names, real_now(), || None).0.expect("快照");
        view.as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(snapshot_names(), [MAILBOX, "T-甲"], "名單回報那一輪的快照");
    assert!(!r.last_posted().contains(&MAILBOX.to_string()), "{:?}", r.last_posted());
    // 過了防抖間隔：指紋如果把收發室算進去，就會和名單回報時的不同、每輪都重報
    assert!(!r.h.core.watch_local(T0 + 100_000).await, "只有收發室的差別不算名單變了");
    assert_eq!(snapshot_names(), [MAILBOX, "T-甲"], "監看那一輪的快照");
    assert_eq!(r.h.core.roster_names(), ["T-甲"]);
}

/// 新橋換上共用表：上一個橋的快照清掉（對照照 H4b 留著）；橋停了也清掉
#[tokio::test]
async fn h4c_新橋接手_快照清空() {
    let mut old = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mut new = rig(&[(5000, RAW, SID_A)], &[("T-甲", SID_A)], true).await;
    let mgr = crate::bridge::Manager::new(None, None, "T".into(), new.h.work.path().to_path_buf(), new.h.work.path().to_path_buf());
    old.h.core.share_names(mgr.names());
    old.h.core.refresh_roster(T0 + 500).await;
    assert!(matches!(snapshot_of(&mgr.names()), SnapshotState::Fresh(_)));
    new.h.core.share_names(mgr.names());
    assert_eq!(snapshot_of(&mgr.names()), SnapshotState::Absent, "第一輪之前一律直接讀");
    assert_eq!(read_names(&mgr.names()).effective_of_raw(RAW), "T-甲", "對照留著");
    new.h.core.refresh_roster(T0 + 600).await;
    assert!(matches!(snapshot_of(&mgr.names()), SnapshotState::Fresh(_)));
    mgr.stop();
    assert_eq!(snapshot_of(&mgr.names()), SnapshotState::Absent, "橋停了不留快照");
}

// ---- B8：名單上傳扣下的名字 --------------------------------------------------------------------

const TOO_LONG: &str = "改名之前其他設備看不到它";

fn long70() -> String {
    format!("my partner {}", "長".repeat(59))
}

/// 名字太長、沒有舊名：扣下的名字和名單上的名字是同一種（打開後也是），這一筆不上傳、其他照傳
#[tokio::test]
async fn h1_b8_打開後_超長沒舊名那筆不上傳_有舊名的用_asn_名照傳() {
    let long = long70();
    let mut r = rig(&[(5000, &long, SID_A), (5001, RAW, SID_B)], &[("T-乙", SID_B)], true).await;
    r.h.core.refresh_roster(T0 + 1_000).await; // 第一輪同步成功之後才會扣
    let posted = r.last_posted();
    assert!(!posted.contains(&long), "超長又沒有舊名的那筆不上傳：{posted:?}");
    assert!(posted.contains(&"T-乙".to_string()) && !posted.contains(&RAW.to_string()), "有舊名的那筆用 ASN 用的名字照傳：{posted:?}");
    assert_eq!(r.h.core.log.count(TOO_LONG), 1);
}

/// 開關關著：同樣的名單，有舊名的那筆照現名上傳
#[tokio::test]
async fn h1_b8_開關關著_上傳與扣下都照現名() {
    let long = long70();
    let mut r = rig(&[(5000, &long, SID_A), (5001, RAW, SID_B)], &[("T-乙", SID_B)], false).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    let posted = r.last_posted();
    assert!(!posted.contains(&long) && posted.contains(&RAW.to_string()), "{posted:?}");
}
