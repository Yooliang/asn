//! #2727：手機開的新視窗，電腦目錄發的編號與後台另發的編號沒對上。
//! 剛開的視窗沒有任何可認鍵時，電腦發的編號下一輪就換：這一輪整列不放進夥伴同步（後台就不會替沒編號的列自己另發一個），
//! 名單上傳照樣列出、本來就不帶編號；等有鍵、編號穩定的那一輪才帶電腦發的編號上報，之後每輪同一個。
//! 走真的 `refresh_roster`（讀 sessions 檔 → 認人 → `reportable_windows` → `partner_body`），送出的內容從假後台收到的原文取。
//! 視窗一律用程序編號、對話編號找，不拿名字比對。
use super::*;

const BACKEND_CODE: &str = "p_7c3a91e5d2b84f06a1d9";
const OLD_PID: u32 = 5001;
const FRESH_PID: u32 = 5002;
const FRESH_SID: &str = "sess-0002-bbbb";

/// 一個剛開、還沒有對話編號的視窗：session 檔只有名字，查不到程序建立時間（`set_created(None)`）＝一把鍵都沒有
fn put_bare(dir: &std::path::Path, pid: u32, label: &str) {
    let bare = json!({"pid": pid, "name": label, "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(dir.join(format!("{pid}.json")), bare.to_string()).unwrap();
}

fn code_of(core: &Core, pid: u32) -> Option<String> {
    core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.as_ref().map(ToString::to_string))
}

/// 最近一次夥伴同步裡那一筆帶著這段對話的視窗
fn posted_with_session(rig: &Rig, session: &str) -> Option<Value> {
    rig.posted().into_iter().find(|w| w["session_id"] == json!(session))
}

fn withheld_lines(core: &Core) -> Vec<String> {
    core.log.recent().into_iter().filter(|l| l.contains("withheld unpaired window")).collect()
}

#[tokio::test]
async fn _2727_剛開沒有鍵的視窗暫不上報_有鍵之後帶電腦發的編號_每輪同一個() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    // 夥伴同步：只有有鍵的視窗（帶電腦的編號）和 ASN 自己；剛開的那一列整個不在
    let mine = code_of(&core, OLD_PID).expect("有鍵的視窗有編號");
    assert!(code_of(&core, FRESH_PID).is_some(), "剛開的視窗本機照樣有編號");
    let engines: Vec<Value> = rig.posted().iter().map(|w| w["engine"].clone()).collect();
    assert_eq!(engines, vec![json!("claude"), json!("asn")], "沒有鍵的視窗不放進夥伴同步：{:?}", rig.posted());
    assert_eq!(rig.posted()[0]["partner_id"], json!(mine));
    assert_eq!(rig.posted()[0]["session_id"], json!(SID));
    // 名單上傳：兩位都列、都不帶編號
    let roster = rig.fr.rosters().last().cloned().expect("送過名單");
    let listed: Vec<&str> = roster["agents"].as_array().unwrap().iter().filter_map(|a| a["name"].as_str()).collect();
    assert!(listed.contains(&"T-乙") && listed.contains(&"T-新"), "名單照樣列出：{listed:?}");
    assert!(!roster.to_string().contains("partner_id"), "名單上傳不帶編號：{roster}");
    // log：視窗名、缺哪把鍵、第幾輪
    let lines = withheld_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("T-新") && lines[0].contains("missing_keys=session,process,terminal,worker_id") && lines[0].ends_with("round=1"), "{}", lines[0]);
    assert!(!lines[0].contains("T-乙"), "有鍵的視窗不記");
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(withheld_lines(&core).len(), 1, "連續缺鍵第 2 輪不再寫（節流，見下一支測試）：{:?}", withheld_lines(&core));
    assert_eq!(rig.posted().len(), 2, "第二輪還是只有有鍵的與 ASN");

    // 視窗拿到對話編號（有鍵了）：這一輪起帶電腦發的編號上報，不再記暫不上報
    let keyed = json!({"pid": FRESH_PID, "sessionId": FRESH_SID, "name": "T-新", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(rig.sessions.path().join(format!("{FRESH_PID}.json")), keyed.to_string()).unwrap();
    core.refresh_roster(T0 + 20_000).await;
    let fresh = code_of(&core, FRESH_PID).expect("有鍵了就有編號");
    let sent = posted_with_session(&rig, FRESH_SID).expect("有鍵的那一輪起上報");
    assert_eq!(sent["partner_id"], json!(fresh), "上報的就是電腦目錄發的那一個");
    assert_eq!((withheld_lines(&core).len(), key_lines(&core).len()), (1, 1), "有鍵之後不再記暫不上報，只記一行「已有可認鍵」");
    // 之後每輪同一個編號（手機名單拿到的就是它）
    for step in 3..6 {
        core.refresh_roster(T0 + step * 10_000).await;
        assert_eq!(code_of(&core, FRESH_PID).as_deref(), Some(fresh.as_str()), "第 {step} 輪編號沒換");
        assert_eq!(posted_with_session(&rig, FRESH_SID).expect("每輪都報")["partner_id"], json!(fresh));
    }
    assert_eq!(code_of(&core, OLD_PID).as_deref(), Some(mine.as_str()), "原本有鍵的視窗不受影響");
}

fn key_lines(core: &Core) -> Vec<String> {
    core.log.recent().into_iter().filter(|l| l.contains("has a usable key now")).collect()
}

// 還原驗證：note_withheld 的 round_is_logged 改成永遠 true（每輪都記）→ 第一段「25 輪只寫 2 行」變紅
#[tokio::test]
async fn _2727_連續缺鍵_25輪只寫2行_鍵出現與又消失的那一輪必寫() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    for step in 0..25u64 {
        core.refresh_roster(T0 + step * 10_000).await;
    }
    let lines = withheld_lines(&core);
    assert_eq!(lines.len(), 2, "連續缺鍵 25 輪只寫第 1、21 輪：{lines:?}");
    assert!(lines[0].ends_with("round=1") && lines[1].ends_with("round=21"), "{lines:?}");
    assert!(key_lines(&core).is_empty());

    // 鍵出現的那一輪：記「已有可認鍵」一行，之後不再記暫不上報
    let keyed = json!({"pid": FRESH_PID, "sessionId": FRESH_SID, "name": "T-新", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(rig.sessions.path().join(format!("{FRESH_PID}.json")), keyed.to_string()).unwrap();
    core.refresh_roster(T0 + 25 * 10_000).await;
    assert_eq!(key_lines(&core).len(), 1, "{:?}", key_lines(&core));
    assert!(key_lines(&core)[0].contains("T-新") && key_lines(&core)[0].contains("after_rounds=25"), "{:?}", key_lines(&core));
    core.refresh_roster(T0 + 26 * 10_000).await;
    assert_eq!((withheld_lines(&core).len(), key_lines(&core).len()), (2, 1), "有鍵之後不再記");

    // 又變成缺鍵的那一輪：算第 1 輪重新寫
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    core.refresh_roster(T0 + 27 * 10_000).await;
    let lines = withheld_lines(&core);
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert!(lines[2].ends_with("round=1"), "{lines:?}");
    core.refresh_roster(T0 + 28 * 10_000).await;
    assert_eq!(withheld_lines(&core).len(), 3, "第 2 輪不寫");
    // 缺鍵的這一輪，那個視窗不在夥伴同步裡（只有有鍵的 T-乙 與 ASN 自己）
    let engines: Vec<Value> = rig.posted().iter().map(|w| w["engine"].clone()).collect();
    assert_eq!(engines, vec![json!("claude"), json!("asn")], "缺鍵的視窗不上報：{:?}", rig.posted());
    assert!(posted_with_session(&rig, FRESH_SID).is_none(), "缺鍵那一輪不帶它的對話：{:?}", rig.posted());
}

// 還原驗證：withheld.rs 的 note_withheld 拿掉 `log.keyed_now.contains(&key)` 的判斷（gone 的一律寫）→ 紅
#[tokio::test]
async fn _2727_缺鍵的視窗關掉_不寫有鍵了() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    assert_eq!(withheld_lines(&core).len(), 1, "前提：缺鍵記了一行");
    // 視窗關了（session 檔沒了），不是拿到鍵
    std::fs::remove_file(rig.sessions.path().join(format!("{FRESH_PID}.json"))).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    assert!(code_of(&core, FRESH_PID).is_none(), "前提：視窗已不在名單上");
    assert!(key_lines(&core).is_empty(), "視窗關了不是有鍵了：{:?}", key_lines(&core));
}

// 還原驗證：withheld.rs 的 key_for 改回「沒有程序編號就用視窗名當鍵」並讓 keyed_now 也收沒有程序編號的視窗 → 紅
// 沒有程序編號的視窗：兩個同名、一個有鍵一個沒鍵；缺鍵的那個關掉後，不能誤寫「有鍵了」（拿名字當鍵會把兩個算成同一個）
#[tokio::test]
async fn _2727_沒有程序編號的同名視窗_缺鍵那個關掉_不寫有鍵了_一輪只算一次() {
    let rig = Rig::new(None);
    let mut core = rig.core(T0);
    let win = |sid: Option<&str>| crate::bridge::roster::Window::claude("T-同", Some("idle".into()), "", 0, T0, sid.map(String::from));
    core.roster.clear();
    core.test_add_window(win(Some(FRESH_SID)));
    core.test_add_window(win(None));
    core.test_add_window(win(None));
    core.test_round();
    // 兩個缺鍵的同名視窗：同一桶、一輪只記一行（視窗名只當欄位列出）
    let lines = withheld_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("T-同") && lines[0].ends_with("round=1"), "{}", lines[0]);
    // 缺鍵的兩個都關了，只剩有鍵的那個：分不出是誰有了鍵，不寫「有鍵了」
    core.roster.truncate(1);
    core.test_round();
    assert!(key_lines(&core).is_empty(), "{:?}", key_lines(&core));
    assert_eq!(withheld_lines(&core).len(), 1);
}

// 還原驗證：withheld.rs 的 note_withheld 拿掉開頭 `fresh` 的判斷（每次同步都算一輪、清計數）→ 紅
#[tokio::test]
async fn _2727_畫面按重試直接同步_不多算一輪_不重寫第1輪() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    assert_eq!(withheld_lines(&core).len(), 1);
    let health = core.partner_health();
    assert!(health.request_retry());
    core.partner_retry_tick(T0 + 1_000).await;
    core.refresh_roster(T0 + 10_000).await;
    let lines = withheld_lines(&core);
    assert_eq!(lines.len(), 1, "重試沒有重新認人，下一輪是第 2 輪（不寫），不是又一個第 1 輪：{lines:?}");
}

// 還原驗證：roster_upload.rs 的 note_sync_dups 改回 `partner_sync_dups(&self.roster)` → 紅
#[tokio::test]
async fn _2727_同名重複其中一列暫不上報_不誤報重複() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), FRESH_PID, "T-乙");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|pid| (pid == OLD_PID).then_some(u64::from(pid))));
    core.refresh_roster(T0).await;
    assert!(code_of(&core, OLD_PID).is_some() && code_of(&core, FRESH_PID).is_some(), "前提：兩列都在名單上");
    assert_eq!(core.roster.len(), 2, "前提：名單上兩列（都叫 T-乙，檔名見上面的 session 檔）");
    assert_eq!(rig.posted().iter().map(|w| w["engine"].clone()).collect::<Vec<_>>(), vec![json!("claude"), json!("asn")], "前提：缺鍵那列沒上報");
    assert_eq!(core.log.count("名單同步"), 0, "沒上報的那列不算同名重複：{:?}", core.log.recent());
}

#[tokio::test]
async fn _2727_名單上只剩沒有鍵的視窗_夥伴同步只剩_asn_自己() {
    let rig = Rig::new(ok());
    put_bare(rig.sessions.path(), OLD_PID, "T-乙");
    put_bare(rig.sessions.path(), FRESH_PID, "T-新");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    assert!(code_of(&core, OLD_PID).is_some() && code_of(&core, FRESH_PID).is_some(), "本機照樣有編號");
    assert_eq!(rig.posted().iter().map(|w| w["engine"].clone()).collect::<Vec<_>>(), vec![json!("asn")], "沒有鍵的視窗一個都不送，也就不會讓後台當成舊版電腦的名單替它們另發");
    assert_eq!(withheld_lines(&core).len(), 2);
}

#[tokio::test]
async fn _2727_後台答覆的編號目錄不認得_記一行_不建目錄的列_名單代號不換() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let mine = code_of(&core, OLD_PID).expect("有編號");
    // 後台另發了一個目錄沒有的編號（沒帶 replaced、也不是這一輪送出去的）
    rig.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [{"name": "T-乙", "partner_id": mine}, {"name": "T-新", "partner_id": BACKEND_CODE}]}));
    core.refresh_roster(T0 + 10_000).await;
    let lines: Vec<String> = core.log.recent().into_iter().filter(|l| l.contains("does not know")).collect();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("window=\"T-新\"") && lines[0].contains(&format!("backend_code={BACKEND_CODE}")), "{}", lines[0]);
    assert!(!lines[0].contains(&mine), "認得的不記");
    // 只記 log：目錄沒有為這個編號建列，名單上的編號沒換。
    // 後台答覆照舊套用（accepted 裡的編號會進「後台收過」的記錄），所以不斷言「目錄完全沒動」
    assert!(core.directory_handle().get(&BACKEND_CODE.parse().unwrap()).is_none());
    assert_eq!(code_of(&core, OLD_PID).as_deref(), Some(mine.as_str()));
    assert!(core.roster.iter().all(|w| w.partner_id.as_ref().map(ToString::to_string).as_deref() != Some(BACKEND_CODE)));
    core.refresh_roster(T0 + 20_000).await;
    assert_eq!(core.log.count("does not know"), 1, "同一份答覆每輪都回，不洗版");
}
