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
fn long_alias() -> String {
    format!("my-partner-{}", "長".repeat(49))
}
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

/// windows＝(程序編號, 名字, 對話編號)；seed＝先存進 known-partners.json 的（合規名, 對話編號），模擬重開 ASN 前記過的
async fn rig(windows: &[(u32, &str, &str)], seed: &[(&str, &str)]) -> Rig {
    rig_ps(windows, seed, &[], None, false).await
}

/// 同 rig，另外：`known_sids`＝夥伴存檔（partner-sessions.json）裡先記著後台認得的對話編號；`store_text`＝直接把這段文字寫成那個存檔（模擬壞檔）；
/// `sync_ok`＝後台的 partner_sync 會成功（回空的夥伴清單）；false＝後台沒這個動作，這次啟動不會有同步成功過
async fn rig_ps(windows: &[(u32, &str, &str)], seed: &[(&str, &str)], known_sids: &[&str], store_text: Option<&str>, sync_ok: bool) -> Rig {
    let fr = FakeRelay::start();
    if sync_ok {
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    }
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let store_file = work.path().join(crate::partner::store::OLD_SESSIONS_FILE);
    if !known_sids.is_empty() {
        let entries: serde_json::Map<String, Value> = known_sids.iter().map(|sid| (sid.to_string(), json!({ "partner_id": PID_B, "seen": T0 }))).collect();
        std::fs::write(&store_file, json!({ "version": 1, "sessions": entries }).to_string()).unwrap();
    }
    if let Some(t) = store_text {
        std::fs::write(&store_file, t).unwrap();
    }
    seed_known(work.path(), seed);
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
const RULE: &str = "outside the ASN rule";
const RULE_TEXT: &str = "不合 ASN 的命名規則";

#[tokio::test]
async fn _2622_後台從沒認得_70字沒有舊名_上傳轉好的名字_不叫人改短_其他視窗照傳() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A), (5002, "T-乙", SID_B)], &[], &[], None, true).await;
    assert!(r.last_posted().contains(&long), "第一輪還沒同步、轉換名還沒分好：照原樣傳，不扣下");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&long_alias()));
    assert!(r.last_posted().contains(&"T-乙".to_string()), "名單其他照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0, "有轉好的名字就不講太長");
    assert_eq!(r.tips("/rename"), 0, "不叫人改短");
    assert_eq!(r.h.core.log.count(&long), 0, "log 不寫名字原文");
    for i in 2..=3u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
        assert!(r.last_posted().contains(&long_alias()), "每輪同一個轉換名");
    }
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
}

#[tokio::test]
async fn _2622_後台認得過_70字沒有舊名_上傳轉好的名字_後台丟了才講() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[SID_A], None, true).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&long_alias()), "上傳轉好的名字，不會被當成離開");
    assert!(!r.last_posted().contains(&long));
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
    r.h.fr.st.lock().unwrap().roster_resp = Some(json!({"ok": true, "dropped": [long.clone()]}));
    r.h.core.refresh_roster(T0 + 2_000).await;
    assert_eq!(r.h.core.log.count("手機和別台暫時看不到這位"), 1, "後台丟掉才講（#2503 原本的那句）");
    assert_eq!(r.tips("/rename"), 1);
}

#[tokio::test]
async fn _2622_沒超過上限_含空格_上傳轉好的名字() {
    let n45 = format!("長 {}", "長".repeat(43));
    let mut r = rig_ps(&[(5001, &n45, SID_A)], &[], &[], None, true).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&format!("長-{}", "長".repeat(43))));
    assert!(!r.last_posted().contains(&n45));
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
}

#[tokio::test]
async fn _2622_存檔壞檔_不猜_上傳轉好的名字() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], Some("壞掉了{"), true).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&long_alias()), "存檔讀不到也不扣下：有轉好的名字照傳");
    assert!(!r.last_posted().contains(&long));
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
}

#[tokio::test]
async fn _2622_重開後還沒同步成功過_每輪上傳轉好的名字_不通知() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], None, false).await;
    for i in 1..=2u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
        assert!(r.last_posted().contains(&long_alias()), "還沒同步成功過：照傳轉好的名字");
        assert!(!r.last_posted().contains(&long));
    }
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("/rename"), 0);
}

#[tokio::test]
async fn _2622_改好之後照傳合規名_全程不講太長() {
    let long = long70();
    let mut r = rig_ps(&[(5001, &long, SID_A)], &[], &[], None, true).await;
    r.h.core.refresh_roster(T0 + 500).await;
    assert!(r.last_posted().contains(&long_alias()));
    r.rename_in_file(5001, "T-甲", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&"T-甲".to_string()), "改好：照傳");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0, "全程沒講太長");
}

#[tokio::test]
async fn _2622_冷啟動_70字但同一段對話有舊名_上傳轉好的名字() {
    let long = long70();
    let r = rig(&[(5001, &long, SID_A)], &[("T-甲", SID_A)]).await;
    assert!(r.last_posted().contains(&long_alias()), "轉好的名字優先於舊名");
    assert!(!r.last_posted().contains(&long));
    assert_eq!(r.h.core.log.count(TOO_LONG), 0);
    assert_eq!(r.tips("改名之前其他設備看不到"), 0);
}

#[tokio::test]
async fn _2622_開著時改成70字_有舊名_上傳轉好的名字_各表照搬原文() {
    let long = long70();
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, &long, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert!(r.last_posted().contains(&long_alias()), "上傳轉好的名字");
    assert!(!r.last_posted().contains(&long));
    assert_eq!(r.calls(), vec![("T-甲".to_string(), long.clone())], "本機各表照搬原文");
    assert_eq!(r.h.core.log.count(TOO_LONG), 0, "有舊名不是「看不到它」那一種");
    assert_eq!(r.h.core.log.count(RULE), 1);
}

#[tokio::test]
async fn _2498_開著時改成含空格的名字_當下通知一次_各表照搬_改好再壞可再講() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.calls(), vec![("T-甲".to_string(), "my partner".to_string())], "照搬，行為不變");
    assert!(r.h.core.known_entry("my partner").is_some() && r.h.core.known_entry("T-甲").is_none());
    assert_eq!(r.h.core.log.count(RULE), 1, "只寫進 log 一次");
    assert_eq!(r.h.core.log.count(RULE_TEXT), 0, "不再對使用者講");
    assert_eq!(r.tips(RULE_TEXT), 0, "視窗不再收到");
    assert_eq!(r.tips("/rename"), 0);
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

/// 改名被擋（撞名）時，改名偵測每一輪都會回報同一筆：同一個名字只講一次，不能每輪重發
#[tokio::test]
async fn _2498_改名被撞名擋下_每輪偵測到同一筆_不合規的名字只講一次() {
    let mut r = rig(&[(5000, "T-甲", SID_A), (5001, "my partner", SID_B)], &[]).await;
    r.rename_in_file(5000, "my partner", SID_A);
    for i in 1..=3u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
    }
    assert!(r.calls().is_empty(), "撞名：終端清單不動（確認每輪真的是被擋下的同一筆）");
    assert_eq!(r.h.core.log.count(RULE), 1, "三輪 log 只寫一次");
    assert_eq!(r.tips(RULE_TEXT), 0, "視窗不再收到");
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

/// 同一次改名，新名既不合 ASN 命名規則（含空格）、終端標題規則又拒：只講「終端清單沒跟著改」（不合命名規則只進 log）
#[tokio::test]
async fn _2622_新名不合命名規則又被終端拒_只講終端沒跟上這一則() {
    let mut r = rig(&[(5000, "T-甲", SID_A)], &[]).await;
    *r.reject.lock().unwrap() = Some("標題最多 40 個字".into());
    let n45 = format!("長 {}", "長".repeat(43));
    r.rename_in_file(5000, &n45, SID_A);
    r.h.core.refresh_roster(T0 + 1_000).await;
    assert_eq!(r.h.core.log.count("relabel rejected"), 1, "原因仍進 log");
    assert_eq!(r.tips(RULE_TEXT), 0, "不合命名規則那則已拿掉");
    assert_eq!(r.tips("終端清單沒有跟著改"), 1, "終端沒跟上要讓使用者知道");
    assert_eq!(r.tips("/rename"), 1, "視窗總共只收到一則");
    assert_eq!(r.h.core.log.count("終端清單沒有跟著改"), 1);
    assert_eq!(r.h.core.log.count(RULE), 1);
}

#[test]
fn _2498_同對話最後一個合規名_挑最新的一列_不合規的列不算() {
    let dir = tempfile::tempdir().unwrap();
    let mut k = Known::default();
    let facts = |sid: &str| WindowFacts { session: sid.into(), cwd: "D:\\x".into(), ..Default::default() };
    for (n, at, sid) in [("T-舊", 100u64, SID_A), ("T-新", 200, SID_A), ("my partner", 300, SID_A), ("T-別段", 400, SID_B)] {
        let id = crate::bridge::known::test_id(n);
        k.touch(&id, n, "claude", at);
        k.set_facts(&id, facts(sid));
    }
    k.save_if_dirty(&dir.path().join(KNOWN_FILE), 500).unwrap();
    let back = Known::load(&dir.path().join(KNOWN_FILE), 500);
    assert_eq!(back.last_good_for(SID_A).as_deref(), Some("T-新"), "最新且合規的那一列");
    assert_eq!(back.last_good_for(SID_B).as_deref(), Some("T-別段"));
    assert_eq!(back.last_good_for("cccccccc-cccc-4ccc-8ccc-cccccccccccc"), None);
    assert_eq!(back.last_good_for(""), None, "沒有對話編號不猜");
}

fn alias_of_name(r: &Rig, file: &str) -> Option<String> {
    let id = r.h.core.known_entry(file).and_then(|e| e.id)?;
    r.h.core.alias_of(&id)
}

#[tokio::test]
async fn _2622_名單輪到不合規的名字_同一輪裡先分好轉換名_連跑兩輪不換() {
    let mut r = rig(&[(5001, "my partner", SID_A), (5002, "My-Partner", SID_B)], &[]).await;
    assert_eq!(alias_of_name(&r, "my partner").as_deref(), Some("my-partner-2"), "別位視窗的現名只差大小寫也算撞名");
    assert_eq!(alias_of_name(&r, "My-Partner"), None, "合規的名字不轉");
    for i in 1..=3u64 {
        r.h.core.refresh_roster(T0 + i * 1_000).await;
        assert_eq!(alias_of_name(&r, "my partner").as_deref(), Some("my-partner-2"), "第 {i} 輪還是同一個");
    }
}

#[tokio::test]
async fn _2622_開關打開_名單上傳轉好的名字() {
    let mut r = rig(&[(5001, "my partner", SID_A)], &[]).await;
    assert_eq!(alias_of_name(&r, "my partner").as_deref(), Some("my-partner"));
    r.h.core.refresh_roster(T0 + 1_000).await;
    let posted = r.last_posted();
    assert!(posted.contains(&"my-partner".to_string()) && !posted.contains(&"my partner".to_string()), "開關打開：上傳的是轉好的名字：{posted:?}");
}

#[tokio::test]
async fn _2622_轉好的名字_夥伴同步與名單都帶同一個編號() {
    let mut r = rig_ps(&[(5001, "my partner", SID_A)], &[], &[], None, true).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    r.h.core.refresh_roster(T0 + 2_000).await;
    let sync = r.h.fr.st.lock().unwrap().partner_posts.last().cloned().unwrap();
    let synced = sync["windows"].as_array().unwrap().iter().find(|w| w["session_id"] == SID_A).unwrap();
    assert_eq!(synced["name"], "my-partner", "夥伴同步送轉好的名字，後台那一列才認得：{sync}");
    let id = synced["partner_id"].as_str().expect("夥伴同步帶編號");
    let roster = r.h.fr.rosters().last().cloned().unwrap();
    let agent = roster["agents"].as_array().unwrap().iter().find(|a| a["partner_id"] == id).expect("名單宣告同一個編號");
    assert_eq!(agent["name"], "my-partner", "名單那一列是轉好的名字，後台才列得出來：{roster}");
}

#[tokio::test]
async fn _2622_待編號臨時號_夥伴同步沒有它_名單列出但不宣告編號() {
    let mut r = rig_ps(&[(5001, "my partner", SID_A)], &[], &[], None, true).await;
    let bare = json!({"pid": 5002, "name": "T-新", "cwd": "D:/x", "status": "busy", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(r.h.sessions.path().join("5002.json"), bare.to_string()).unwrap();
    r.h.core.refresh_roster(T0 + 1_000).await;
    r.h.core.refresh_roster(T0 + 2_000).await;
    let fresh_at = r.h.core.roster.iter().position(|w| w.pid == 5002).expect("待編號視窗在本機名單");
    let temp_id = r.h.core.roster[fresh_at].partner_id.as_ref().expect("待編號視窗本機有臨時號").to_string();
    let sync = r.h.fr.st.lock().unwrap().partner_posts.last().cloned().unwrap();
    assert!(sync["windows"].as_array().unwrap().iter().all(|w| w["partner_id"] != temp_id.as_str()), "夥伴同步沒有待編號視窗：{sync}");
    let roster = r.h.fr.rosters().last().cloned().unwrap();
    let agents = roster["agents"].as_array().unwrap();
    let fresh = &agents[fresh_at];
    assert_eq!(fresh["name"], "T-新", "名單列出待編號視窗：{roster}");
    assert!(fresh.get("partner_id").is_none(), "待編號臨時號不宣告：{roster}");
    assert!(fresh["active_at"].is_u64(), "忙碌的待編號視窗照帶最後活動時間：{roster}");
    let renamed_id = r.h.core.roster.iter().find(|w| w.pid == 5001).and_then(|w| w.partner_id.as_ref()).expect("轉好的名字視窗有編號").to_string();
    let renamed = agents.iter().find(|a| a["partner_id"] == renamed_id.as_str()).expect("名單宣告正式編號");
    assert_eq!(renamed["name"], "my-partner", "名單有轉好的名字：{roster}");
}

#[test]
fn _2622_名單上傳在組好之後換成轉好的名字_問的是名單顯示開關() {
    let src = include_str!("../core/roster_upload.rs");
    let prod = src.split("#[cfg(test)]").next().unwrap();
    let (build, show) = (prod.find("let mut upload"), prod.find("display_windows(&mut upload, crate::bridge::name_gate::display_effective())"));
    let body = prod.find("roster::assemble_roster_body(");
    assert!(build.is_some() && show.is_some() && body.is_some(), "上傳的名字要經過轉名，且看名單顯示開關");
    assert!(build < show && show < body, "順序：挑出要上傳的 → 換名 → 組 body");
    let known = include_str!("../core/windows_known.rs");
    assert!(known.contains("self.known.assign_all(&live)"), "每輪在同一個函式裡先分配");
}

fn forward_head(r: &Rig, n: u32) -> Option<String> {
    let id = uid(n);
    r.h.said().into_iter().find(|t| t.starts_with("[BRIDGE-FORWARD") && t.lines().next().unwrap().contains(&format!("id={id} ")))
}

#[tokio::test]
async fn _2498_手機照名單上轉好的名字寄信_橋找得到那個視窗_送進去的是視窗現名() {
    let mut r = rig(&[(5001, "my partner", SID_A)], &[]).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    let shown = r.last_posted();
    assert!(shown.contains(&"my-partner".to_string()) && !shown.contains(&"my partner".to_string()), "名單上傳的是轉好的名字：{shown:?}");
    r.h.fr.put(mail(1, json!({"to_agent": "my-partner"})));
    r.h.core.pull("test", T0 + 2_000).await;
    let head = forward_head(&r, 1).unwrap_or_else(|| panic!("用名單上的名字寄信卻沒有轉進視窗：{:?}", r.h.said()));
    assert!(head.lines().next().unwrap().contains("my partner"), "送進視窗的要是現名：{head}");
}

#[tokio::test]
async fn _2498_手機用夥伴代號寄信_轉好名字的視窗也找得到() {
    let mut r = rig(&[(5001, "my partner", SID_A)], &[]).await;
    r.h.core.refresh_roster(T0 + 1_000).await;
    let id = r.h.core.known_entry("my partner").and_then(|e| e.id).unwrap().to_string();
    r.h.fr.put(mail(2, json!({"to_agent": id})));
    r.h.core.pull("test", T0 + 2_000).await;
    let head = forward_head(&r, 2).unwrap_or_else(|| panic!("用代號寄信卻沒有轉進視窗：{:?}", r.h.said()));
    assert!(head.lines().next().unwrap().contains("my partner"), "送進視窗的要是現名：{head}");
}
