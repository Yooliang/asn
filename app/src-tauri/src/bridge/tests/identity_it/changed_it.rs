//! #2727 診斷 log：同一個視窗跨輪編號被換掉、遠端開窗完成當下目錄給它的編號。走真的 `refresh_roster`／`on_launched`。
//! 還原驗證：拿掉 `identity.rs` 裡 `changed.track` 那段 log 呼叫 → 第一支變紅；拿掉 `tick_ops.rs` 的 `note_launched_id` 呼叫 → 第二支變紅。
use super::*;
use crate::bridge::launcher::Launched;

const PID: u32 = 5002;
const SID2: &str = "sess-0002-bbbb";

fn put_bare_window(dir: &std::path::Path) {
    let bare = json!({"pid": PID, "name": "T-新", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(dir.join(format!("{PID}.json")), bare.to_string()).unwrap();
}

fn put_keyed_window(dir: &std::path::Path) {
    let keyed = json!({"pid": PID, "sessionId": SID2, "name": "T-新", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(dir.join(format!("{PID}.json")), keyed.to_string()).unwrap();
}

fn code(core: &Core) -> String {
    core.roster.iter().find(|w| w.pid == PID).and_then(|w| w.partner_id.as_ref().map(ToString::to_string)).expect("視窗有編號")
}

fn changed_lines(core: &Core) -> Vec<String> {
    core.log.recent().into_iter().filter(|l| l.contains("partner id changed for the same window")).collect()
}

/// 視窗先沒有鍵（目錄發 A）→ 下一輪有鍵：現行目錄**會**把 A 換成 B（A 那一列沒有任何鍵、認不回來，被清掉，B 是新發的）。
/// 這是實測的事實，不是推測；log 記下舊號、新號、前後各有哪幾把鍵。前後都沒鍵的每輪重發不記（不洗版）
#[tokio::test]
async fn _2727_同一視窗先沒鍵後有鍵_目錄把編號換掉_記一行() {
    let rig = Rig::new(ok());
    put_bare_window(rig.sessions.path());
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    let a = code(&core);
    core.refresh_roster(T0 + 10_000).await;
    core.refresh_roster(T0 + 20_000).await;
    assert!(changed_lines(&core).is_empty(), "前後都沒有鍵的每輪重發不記：{:?}", changed_lines(&core));
    let last_bare = code(&core);
    assert_ne!(a, last_bare, "沒鍵時每輪都重發新號（不洗版那條才不是碰巧同號而恆真）");
    put_keyed_window(rig.sessions.path());
    core.refresh_roster(T0 + 30_000).await;
    let b = code(&core);
    assert_ne!(last_bare, b, "實測：沒鍵時發的編號，有鍵之後被換成另一個");
    assert_ne!(a, b);
    let lines = changed_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("window=\"T-新\"") && lines[0].contains(&format!("old={last_bare}")) && lines[0].contains(" new=p_") && !lines[0].contains(&format!("new={last_bare}")), "{}", lines[0]); // #2903：log 寫的是認人當下的暫時編號，同一輪就換成後台給的 `b`
    assert!(lines[0].contains("keys_before=[none]") && lines[0].contains("keys_now=[session]"), "{}", lines[0]);
    assert!(!lines[0].contains("T-乙"), "沒換號的視窗不記");
    // 之後編號穩定：不再記
    core.refresh_roster(T0 + 40_000).await;
    core.refresh_roster(T0 + 50_000).await;
    assert_eq!(code(&core), b);
    assert_eq!(changed_lines(&core).len(), 1);
}

/// 遠端開窗完成：記下目錄此刻給它的編號、是不是下一輪就換、已有的鍵；launch 結果不帶編號
#[tokio::test]
async fn _2727_開窗完成記目錄給的編號_是不是暫時的_鍵種類() {
    let rig = Rig::new(ok());
    put_bare_window(rig.sessions.path());
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    let ev = || Launched { id: "launch-1".into(), requested_by: "PC1".into(), name: "T-新".into(), first_message: None, partner_id: None };
    core.on_launched(ev(), T0).await;
    let lines: Vec<String> = core.log.recent().into_iter().filter(|l| l.contains("launch finished")).collect();
    assert_eq!(lines.len(), 1, "{lines:?}");
    let a = code(&core);
    assert!(lines[0].contains(&format!("window=\"T-新\" directory_partner_id={a} fleeting=true keys=[none] launch_result: no id in launch result")), "{}", lines[0]);
    put_keyed_window(rig.sessions.path());
    core.on_launched(ev(), T0 + 10_000).await;
    let lines: Vec<String> = core.log.recent().into_iter().filter(|l| l.contains("launch finished")).collect();
    assert_eq!(lines.len(), 2, "{lines:?}");
    let b = code(&core);
    assert!(lines[1].contains(&format!("directory_partner_id={b} fleeting=false keys=[session] launch_result")), "{}", lines[1]);
    // 名單上沒有的視窗名：照記，編號寫 none
    core.on_launched(Launched { id: "launch-2".into(), requested_by: "PC1".into(), name: "T-不在".into(), first_message: None, partner_id: None }, T0 + 20_000).await;
    assert_eq!(core.log.count("directory_partner_id=none"), 1);
}

/// 名單上同名兩位：只憑名字認不出是哪一位，log 寫筆數、不寫排前面那位的編號（零位寫 none、一位寫編號見上一支）。
/// 還原驗證：把 `note_launched_id` 改回 `partner_at`（取排前面的）→ 這支變紅
#[tokio::test]
async fn _2727_開窗完成同名兩位_不挑一位寫編號() {
    let rig = Rig::new(ok());
    put_keyed_window(rig.sessions.path());
    let other = json!({"pid": PID + 1, "sessionId": "sess-0003-cccc", "name": "T-新", "cwd": "D:/y", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(rig.sessions.path().join(format!("{}.json", PID + 1)), other.to_string()).unwrap();
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    let ev = Launched { id: "launch-1".into(), requested_by: "PC1".into(), name: "T-新".into(), first_message: None, partner_id: None };
    core.on_launched(ev, T0).await;
    let lines: Vec<String> = core.log.recent().into_iter().filter(|l| l.contains("launch finished")).collect();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("window=\"T-新\" directory_partner_id=ambiguous=2 (same name on roster)"), "{}", lines[0]);
    assert!(!lines[0].contains("p_"), "同名時不寫任何一位的編號：{}", lines[0]);
}
