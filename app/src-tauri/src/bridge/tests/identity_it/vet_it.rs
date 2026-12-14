//! #2479 一審修正：套用後台回覆前先核對代號。
//! 併號（replaced）的舊號要是這一輪送出去的、新號不能是名單上其他視窗現用的；不收（refused）的編號要是這一輪送出去的。
//! 對不上的略過、記一行 log（只有代號），其餘照常套用。
use super::*;

/// 不是這一輪送出去的代號
const UNSENT: &str = "p_1111111111111111111a";
const UNSENT_TO: &str = "p_2222222222222222222b";

fn reply(rig: &Rig, answer: Value) {
    rig.fr.st.lock().unwrap().partner_resp = Some(answer);
}

fn skipped_lines(core: &Core) -> Vec<String> {
    core.log.recent().into_iter().filter(|l| l.contains("skipped after code check")).collect()
}

#[tokio::test]
async fn 併號的舊號不是這一輪送出去的_略過_只記代號_也不當成後台收下了() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let mine = id_of(&core).expect("有代號");
    reply(&rig, json!({"ok": true, "partners": [{"name": "T-乙", "partner_id": UNSENT_TO, "replaced": UNSENT}]}));
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(mine.as_str()), "名單上的代號沒被動");
    assert_eq!(core.log.count(&format!("rekeyed {UNSENT} -> {UNSENT_TO}")), 0, "目錄沒搬");
    let lines = skipped_lines(&core);
    assert_eq!(lines.len(), 1, "記一行：{lines:?}");
    assert!(lines[0].contains(UNSENT) && lines[0].contains(UNSENT_TO) && !lines[0].contains("T-乙"), "只寫代號：{}", lines[0]);
    assert!(!core.directory_handle().confirmed(&UNSENT_TO.parse().unwrap()), "略過的新號不記成後台收下過");
    core.refresh_roster(T0 + 20_000).await;
    assert_eq!(skipped_lines(&core).len(), 1, "後台每輪回同一句不洗版");
}

#[tokio::test]
async fn 不收的編號不是這一輪送出去的_略過_名單上的代號不換() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let mine = id_of(&core).expect("有代號");
    reply(&rig, json!({"ok": true, "partners": [], "refused": [UNSENT]}));
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(mine.as_str()));
    let lines = skipped_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains(UNSENT), "{}", lines[0]);
}

#[tokio::test]
async fn 併進另一個視窗現用的代號_略過_兩個視窗各自的代號都沒動() {
    let rig = Rig::new(ok());
    put_session_with_id(rig.sessions.path(), 5002, "T-丙", "sess-0002-bbbb");
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let codes: Vec<String> = core.roster.iter().filter_map(|w| w.partner_id.as_ref().map(|id| id.to_string())).collect();
    assert_eq!(codes.len(), 2, "前提：兩個視窗各有代號");
    reply(&rig, json!({"ok": true, "partners": [{"name": "T-乙", "partner_id": codes[1], "replaced": codes[0]}]}));
    core.refresh_roster(T0 + 10_000).await;
    let after: Vec<String> = core.roster.iter().filter_map(|w| w.partner_id.as_ref().map(|id| id.to_string())).collect();
    assert_eq!(after, codes, "兩個視窗的代號都照舊，沒有變成同一個");
    let lines = skipped_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains(&codes[0]) && lines[0].contains(&codes[1]), "{}", lines[0]);
}

#[tokio::test]
async fn 同一份答覆裡核對過的照常套用_沒過的才略過() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let mine = id_of(&core).expect("有代號");
    reply(&rig, json!({"ok": true, "partners": [
        {"name": "T-乙", "partner_id": NEW, "replaced": mine},
        {"name": "甲", "partner_id": UNSENT_TO, "replaced": UNSENT},
    ]}));
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(NEW), "核對過的併號照常套用");
    let lines = skipped_lines(&core);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains(UNSENT) && !lines[0].contains(&mine), "{}", lines[0]);
}
