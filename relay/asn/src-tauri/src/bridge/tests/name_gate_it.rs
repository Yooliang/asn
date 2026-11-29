//! #2498 PR-3a：「ASN 實際用哪個名字」的出口接到名單上傳與通知。
//! 這張只動三件事：①超過後台上限又沒有舊名可退的那一筆不上傳；②開著時被改成不合 ASN 命名規則的名字，當下通知；
//! ③改名後終端清單沒跟上（Relabel::Rejected）要把原因講出來。名單顯示、各表與送達用的名字不變（3b）。
use super::*;
use crate::bridge::known::{Known, WindowFacts, KNOWN_FILE};
use crate::launch::term::Relabel;
use std::collections::HashMap;

type Calls = Arc<Mutex<Vec<(String, String)>>>;

const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/// 外觀寫死：後台上限 60 字，這個 70 字、含空格
fn long70() -> String {
    let n = format!("my partner {}", "長".repeat(59));
    assert_eq!(n.chars().count(), 70);
    n
}

struct Rig {
    h: H,
    calls: Calls,
    reject: Arc<Mutex<Option<String>>>,
}

/// windows＝(程序編號, 名字, 對話編號)；seed＝先存進 known-windows.json 的（合規名, 對話編號），模擬重開 ASN 前記過的
async fn rig(windows: &[(u32, &str, &str)], seed: &[(&str, &str)]) -> Rig {
    rig_ps(windows, seed, &[], None, false).await
}

/// 同 rig，名單顯示開關關著（#2498 H4 之前的行為；正式值已打開，關著的版本留作對照）
async fn rig_off(windows: &[(u32, &str, &str)], seed: &[(&str, &str)]) -> Rig {
    rig_full(windows, seed, &[], None, false, false).await
}

/// 同 rig，另外：`known_sids`＝夥伴存檔（partner-sessions.json）裡先記著後台認得的對話編號；`store_text`＝直接把這段文字寫成那個存檔（模擬壞檔）；
/// `sync_ok`＝後台的 partner_sync 會成功（回空的夥伴清單）；false＝後台沒這個動作，這次啟動不會有同步成功過
async fn rig_ps(windows: &[(u32, &str, &str)], seed: &[(&str, &str)], known_sids: &[&str], store_text: Option<&str>, sync_ok: bool) -> Rig {
    rig_full(windows, seed, known_sids, store_text, sync_ok, true).await
}

/// 同 rig_ps，另外 `on`＝名單顯示開關（正式值是開著的）
async fn rig_full(windows: &[(u32, &str, &str)], seed: &[(&str, &str)], known_sids: &[&str], store_text: Option<&str>, sync_ok: bool, on: bool) -> Rig {
    let fr = FakeRelay::start();
    if sync_ok {
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    }
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let store_file = work.path().join(crate::bridge::partner_store::PARTNER_SESSIONS_FILE);
    if !known_sids.is_empty() {
        let mut ps = crate::bridge::partner_store::PartnerStore::default();
        for sid in known_sids {
            assert!(ps.record(sid, PID_B, T0), "前提：存檔收得下這筆");
        }
        assert!(ps.save_if_dirty(&store_file, T0).is_none());
    }
    if let Some(t) = store_text {
        std::fs::write(&store_file, t).unwrap();
    }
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
    let reject: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let (c2, r2) = (calls.clone(), reject.clone());
    core.set_relabel(Arc::new(move |o, n| {
        c2.lock().unwrap().push((o.to_string(), n.to_string()));
        match r2.lock().unwrap().clone() {
            Some(why) => Relabel::Rejected(why),
            None => Relabel::Done { rows: 1 },
        }
    }));
    core.set_show_effective(on);
    core.refresh_roster(T0).await;
    Rig { h: H { core, fr, sink, work, sessions }, calls, reject }
}

impl Rig {
    fn rename_in_file(&self, pid: u32, name: &str, sid: &str) {
        put_session_with_id(self.h.sessions.path(), pid, name, sid);
    }
    fn calls(&self) -> Vec<(String, String)> {
        self.calls.lock().unwrap().clone()
    }
    /// 最近一次名單上傳的名字
    fn last_posted(&self) -> Vec<String> {
        let rosters = self.h.fr.rosters();
        rosters.last().unwrap()["agents"].as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap().to_string()).collect()
    }
    fn tips(&self, needle: &str) -> usize {
        self.h.said().iter().filter(|t| t.contains(needle)).count()
    }
}

const TOO_LONG: &str = "改名之前其他設備看不到它"; // 不上傳那一版的通知句，這次不做，測試確認不會出現
const RULE: &str = "不合 ASN 的命名規則";

/// #2544：名字太長、沒有舊名、後台從沒認得這段對話（夥伴存檔裡沒有）→ 這一筆不上傳，其餘照傳；畫面一則、那個視窗一則，只講一次，log 不寫名字原文
#[tokio::test]
async fn _2544_後台從沒認得_70字沒有舊名_不上傳且只講一次_其他視窗照傳() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A), (5002, "T-乙", SID_B)], &[], &[], None, true).await;
    // 第一輪：這次啟動還沒有同步成功過（名單上傳在同步之前），存檔空的不能當「後台沒認得過」→ 照傳、不通知
    assert!(r.last_posted().contains(&long), "還沒同步成功過：照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
    // 同步成功一次之後、存檔仍沒有這段對話：扣下並通知
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(!r.last_posted().contains(&long), "這一筆不上傳");
    assert!(r.last_posted().contains(&"T-乙".to_string()), "名單其他照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 1, "畫面講一次");
    assert_eq!(r.tips("改名之前其他設備看不到你"), 1, "那個視窗收到一則");
    assert_eq!(r.tips("/rename"), 1);
    assert_eq!(r.h.core.log.count(&long), 0, "log 不寫名字原文");
    // 之後每輪照樣不傳、不重複講
    for i in 2..=3u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
        assert!(!r.last_posted().contains(&long));
    }
    assert_eq!(r.h.core.log.count(TOO_LONG), 1);
    assert_eq!(r.tips("/rename"), 1);
    assert_eq!(r.h.core.log.count("手機和別台暫時看不到這位"), 0, "沒傳就沒有後台的 dropped 那一則，同一件事只講一次");
}

/// 後台認得過這段對話（存檔裡有夥伴編號）：照傳，交給後台 #2500 只丟那一筆，由 dropped 那支講（不另外講）
#[tokio::test]
async fn _2544_後台認得過_70字沒有舊名_照傳_由後台_dropped_那支講() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[SID_A], None, true).await;
    r.h.core.refresh_roster(T0 + 1_000).await; // 同步成功過一次之後仍然照傳
    assert!(r.last_posted().contains(&long), "認得過：照傳（不傳會被當成離開）");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
    r.h.fr.st.lock().unwrap().roster_resp = Some(json!({"ok": true, "dropped": [long.clone()]}));
    r.h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(r.h.core.log.count("手機和別台暫時看不到這位"), 1, "後台丟掉才講（#2503 原本的那句）");
    assert_eq!(r.tips("/rename"), 1);
}

/// 沒超過上限（45 字，不合規但不到 60）：照傳
#[tokio::test]
async fn _2544_沒超過上限_沒舊名也照傳() {
    let n45 = "長".repeat(45);
    let mut r = rig_ps(&[(5001, &n45, SID_A)], &[], &[], None, true).await;
    r.h.core.refresh_roster(T0 + 1_000).await; // 同步成功過之後
    assert!(r.last_posted().contains(&n45));
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
}

/// 夥伴存檔壞掉（讀不到）：不猜，照現行照傳
#[tokio::test]
async fn _2544_存檔壞檔_不猜_照傳() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], Some("壞掉了{"), true).await;
    r.h.core.refresh_roster(T0 + 1_000).await; // 同步成功過之後存檔仍判斷不了
    assert!(r.last_posted().contains(&long), "存檔讀不到：不能說後台沒認得過，照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
}

/// 這次啟動一直沒有同步成功過（後台沒這個動作）：存檔沒有這段對話也不能說後台沒認得過，每輪都照傳、不通知
#[tokio::test]
async fn _2544_重開後還沒同步成功過_存檔沒有這段對話_照傳不通知() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], None, false).await;
    for i in 1..=2u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
        assert!(r.last_posted().contains(&long), "還沒同步成功過：照傳");
    }
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
}

/// 改好名字之後不再擋
#[tokio::test]
async fn _2544_改好之後不再擋() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], None, true).await;
    r.h.core.refresh_roster(T0 + 500).await;
    assert!(!r.last_posted().contains(&long));
    r.rename_in_file(5001, "T-甲", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&"T-甲".to_string()), "改好：照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 1, "沒有再講");
}

#[tokio::test]
async fn _2498_冷啟動_70字但同一段對話有舊名_照傳_行為同_2503() {
    let long = long70();
    let r = rig(&[(5001, &long, SID_A)], &[("T-甲", SID_A)]).await;
    // #2498 H4（開關已打開）：名單上是 ASN 用的名字（沿用同一段對話最後一個合規名），不再是 70 字的現名；仍然照傳、沒有被扣下
    assert!(r.last_posted().contains(&"T-甲".to_string()) && !r.last_posted().contains(&long), "有最後合規名：用它照傳，讓後台判斷、後台丟了再用 dropped 講");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("改名之前其他設備看不到"), 0);
}

/// 開關關著的對照（H4 之前的行為）：名單上是 70 字的現名
#[tokio::test]
async fn _2498_冷啟動_70字但同一段對話有舊名_開關關著_照傳現名() {
    let long = long70();
    let r = rig_off(&[(5001, &long, SID_A)], &[("T-甲", SID_A)]).await;
    assert!(r.last_posted().contains(&long), "有最後合規名：照傳，讓後台判斷、後台丟了再用 dropped 講");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("改名之前其他設備看不到"), 0);
}

#[tokio::test]
async fn _2498_開著時改成70字_有舊名_照傳_搬名字的行為不變_只講一次規則() {
    let long = long70();
    let mut r = rig_off(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, &long, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&long), "有舊名：照傳");
    assert_eq!(r.calls(), vec![("T-甲".to_string(), long.clone())], "各表照舊照搬（開關關著）");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0, "有舊名不是「看不到它」那一種");
    assert_eq!(r.h.core.log.count(RULE), 1);
}

/// #2498 H4（開關已打開）：改成 70 字的名字，ASN 用的名字沿用 T-甲：名單上還是 T-甲、終端標題與各表都不用動
#[tokio::test]
async fn _2498_h4_改成70字_有舊名_名單仍是舊名_終端標題與各表不動_只講一次規則() {
    let long = long70();
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, &long, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&"T-甲".to_string()) && !r.last_posted().contains(&long), "名單上是 ASN 用的名字");
    assert!(r.calls().is_empty(), "ASN 用的名字沒變：終端標題不動：{:?}", r.calls());
    assert!(r.h.core.known_entry("T-甲").is_some());
    assert_eq!(r.h.core.log.count(TOO_LONG), 0, "有舊名不是「看不到它」那一種");
    assert_eq!(r.h.core.log.count(RULE), 1);
}

#[tokio::test]
async fn _2498_開著時改成含空格的名字_當下通知一次_各表照搬_改好再壞可再講() {
    let mut r = rig_off(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls(), vec![("T-甲".to_string(), "my partner".to_string())], "照搬（開關關著）");
    assert!(r.h.core.known_entry("my partner").is_some() && r.h.core.known_entry("T-甲").is_none());
    assert_eq!(r.h.core.log.count(RULE), 1, "使用者畫面講一次");
    assert_eq!(r.tips(RULE), 1, "視窗收到一次");
    assert!(r.tips("/rename") >= 1);
    r.h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(r.h.core.log.count(RULE), 1, "同名不重複");
    // 改成合規：照搬、不通知
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 3_000).await;
    assert_eq!(r.calls().len(), 2);
    assert_eq!(r.h.core.log.count(RULE), 1);
    // 再壞：再講一次
    r.rename_in_file(5000, "my partner 2", SID_A);
    r.h.core.refresh_roster(T0 + 4_000).await;
    assert_eq!(r.h.core.log.count(RULE), 2);
}

/// #2498 H4（開關已打開）：改成含空格的名字，ASN 用的名字沿用 T-甲：各表不搬、通知照講；改成合規名才搬一次
#[tokio::test]
async fn _2498_h4_改成含空格的名字_當下通知一次_asn_名沒變各表不搬_改好才搬_改好再壞可再講() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.calls().is_empty(), "ASN 用的名字沒變：終端標題不動：{:?}", r.calls());
    assert!(r.h.core.known_entry("T-甲").is_some() && r.h.core.known_entry("my partner").is_none(), "known 的鍵還是 ASN 用的名字");
    assert_eq!(r.h.core.log.count(RULE), 1, "使用者畫面講一次");
    assert_eq!(r.tips(RULE), 1, "視窗收到一次");
    assert!(r.tips("/rename") >= 1);
    r.h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(r.h.core.log.count(RULE), 1, "同名不重複");
    // 改成合規：ASN 用的名字換了，搬一次、不通知
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 3_000).await;
    assert_eq!(r.calls(), vec![("T-甲".to_string(), "T-乙".to_string())]);
    assert_eq!(r.h.core.log.count(RULE), 1);
    // 再壞：再講一次（ASN 用的名字沿用 T-乙，不搬）
    r.rename_in_file(5000, "my partner 2", SID_A);
    r.h.core.refresh_roster(T0 + 4_000).await;
    assert_eq!(r.h.core.log.count(RULE), 2);
    assert_eq!(r.calls().len(), 1);
}

/// 改名被擋（撞名）時，改名偵測每一輪都會回報同一筆：同一個名字只講一次，不能每輪重發
#[tokio::test]
async fn _2498_改名被撞名擋下_每輪偵測到同一筆_不合規的名字只講一次() {
    let mut r = rig(&[(5000, "T-甲", SID_A), (5001, "my partner", SID_B)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    for i in 1..=3u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
    }
    assert!(r.calls().is_empty(), "撞名：終端清單不動（確認每輪真的是被擋下的同一筆）");
    assert_eq!(r.h.core.log.count(RULE), 1, "三輪只講一次");
    assert_eq!(r.tips(RULE), 1, "視窗只收到一次");
}

/// 名字改好（合規）之後就忘掉；之後同一個名字再被改壞，可以再講一次
#[tokio::test]
async fn _2498_改好之後忘掉_同一個壞名字再出現_可再講一次() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.h.core.log.count(RULE), 1);
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 2_000).await;
    r.rename_in_file(5000, "my partner", SID_A);
    r.h.core.refresh_roster(T0 + 3_000).await;
    assert_eq!(r.h.core.log.count(RULE), 2, "同一個名字改好後又壞：再講一次");
}

#[tokio::test]
async fn _2498_合規的改名不通知() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls().len(), 1);
    assert_eq!(r.h.core.log.count(RULE), 0);
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
}

#[tokio::test]
async fn _2498_終端清單沒跟上改名_原因進通知_同一組只講一次_known照舊照搬() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    *r.reject.lock().unwrap() = Some("標題最多 40 個字".into());
    r.rename_in_file(5000, "T-乙", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.h.core.log.count("終端清單沒有跟著改：標題最多 40 個字"), 1, "原因帶進通知");
    assert_eq!(r.h.core.log.count("relabel rejected"), 1, "原因也進 log");
    assert_eq!(r.tips("終端清單沒有跟著改：標題最多 40 個字"), 1, "視窗收到");
    assert!(r.h.core.known_entry("T-乙").is_some(), "known 照舊照搬（3b 才改）");
    r.h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(r.h.core.log.count("終端清單沒有跟著改"), 1);
}

/// 同一次改名，新名既不合 ASN 命名規則（45 字）、終端標題規則又拒：視窗只收到「不合命名規則」那一則，不另收「終端清單沒跟著改」
#[tokio::test]
async fn _2498_新名不合命名規則又被終端拒_同一件事只講一次() {
    // #2498 H4（開關已打開）：ASN 用的名字沿用 T-甲，根本不會去改終端標題，也就沒有被終端拒絕這回事；只剩「不合命名規則」那一則
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    *r.reject.lock().unwrap() = Some("標題最多 40 個字".into());
    let n45 = "長".repeat(45);
    r.rename_in_file(5000, &n45, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.calls().is_empty(), "ASN 用的名字沒變，不呼叫終端出口：{:?}", r.calls());
    assert_eq!(r.h.core.log.count("relabel rejected"), 0);
    assert_eq!(r.tips(RULE), 1, "收到不合命名規則那則");
    assert_eq!(r.tips("終端清單沒有跟著改"), 0);
    assert_eq!(r.tips("/rename"), 1, "視窗總共只收到一則");
    assert_eq!(r.h.core.log.count(RULE), 1);
}

/// 開關關著（H4 之前的行為）：終端標題照現名改、被拒時原因進 log，視窗只收到「不合命名規則」那一則
#[tokio::test]
async fn _2498_新名不合命名規則又被終端拒_開關關著_同一件事只講一次() {
    let mut r = rig_off(&[(5000, "T-甲", SID_A)], &[]).await;
    *r.reject.lock().unwrap() = Some("標題最多 40 個字".into());
    let n45 = "長".repeat(45);
    r.rename_in_file(5000, &n45, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.h.core.log.count("relabel rejected"), 1, "原因仍進 log");
    assert_eq!(r.tips(RULE), 1, "收到不合命名規則那則");
    assert_eq!(r.tips("終端清單沒有跟著改"), 0, "不再另發終端那則");
    assert_eq!(r.tips("/rename"), 1, "視窗總共只收到一則");
    assert_eq!(r.h.core.log.count("終端清單沒有跟著改"), 0);
    assert_eq!(r.h.core.log.count(RULE), 1);
}

#[test]
fn _2498_同對話最後一個合規名_挑最新的一列_不合規的列不算() {
    let dir = tempfile::tempdir().unwrap();
    let mut k = Known::default();
    let facts = |sid: &str| WindowFacts { session: sid.into(), cwd: "D:\\x".into(), ..Default::default() };
    for (n, at, sid) in [("T-舊", 100u64, SID_A), ("T-新", 200, SID_A), ("my partner", 300, SID_A), ("T-別段", 400, SID_B)] {
        k.touch(n, "claude", at);
        k.set_facts(n, facts(sid));
    }
    k.save_if_dirty(&dir.path().join(KNOWN_FILE), 500).unwrap();
    let back = Known::load(&dir.path().join(KNOWN_FILE), 500);
    assert_eq!(back.last_good_for(SID_A).as_deref(), Some("T-新"), "最新且合規的那一列");
    assert_eq!(back.last_good_for(SID_B).as_deref(), Some("T-別段"));
    assert_eq!(back.last_good_for("cccccccc-cccc-4ccc-8ccc-cccccccccccc"), None);
    assert_eq!(back.last_good_for(""), None, "沒有對話編號不猜");
}
