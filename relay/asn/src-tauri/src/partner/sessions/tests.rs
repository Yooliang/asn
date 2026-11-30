//! #2479 步驟 0：對話編號 → 夥伴編號的存檔。
use super::*;
use serde_json::json;
use std::collections::BTreeMap;

const SID_A: &str = "sess-0001-aaaa";
const SID_B: &str = "sess-0002-bbbb";
const PID_A: &str = "p_00112233445566778899";
const PID_B: &str = "p_ffeeddccbbaa99887766";
const T0: u64 = 1_800_000_000_000;
const DAY: u64 = 24 * 3_600_000;

fn file_in(d: &tempfile::TempDir) -> std::path::PathBuf {
    d.path().join(PARTNER_SESSIONS_FILE)
}

fn win(name: &str, sid: Option<&str>) -> Window {
    Window::claude(name, None, "", 1, 0, sid.map(String::from))
}

#[test]
fn 寫入後讀回_重開還在() {
    let d = tempfile::tempdir().unwrap();
    let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(note, None, "沒有檔案是正常的，不算壞");
    assert!(s.record(SID_A, PID_A, T0));
    assert_eq!(s.save_if_dirty(&file_in(&d), T0), None);
    let (back, note) = PartnerStore::load(&file_in(&d), T0 + 1000);
    assert_eq!(note, None);
    assert_eq!(back.get(SID_A), Some(PID_A));
    assert_eq!(back.get(SID_B), None);
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file_in(&d)).unwrap()).unwrap();
    assert_eq!(v["version"], json!(1), "帶版本欄位");
    assert_eq!(v["sessions"][SID_A]["partner_id"], json!(PID_A));
}

#[test]
fn 沒有變動就不寫檔_滿一小時才補寫最後看到的時間() {
    let d = tempfile::tempdir().unwrap();
    let (mut s, _) = PartnerStore::load(&file_in(&d), T0);
    s.record(SID_A, PID_A, T0);
    s.save_if_dirty(&file_in(&d), T0);
    std::fs::remove_file(file_in(&d)).unwrap();
    assert!(!s.record(SID_A, PID_A, T0 + 1000), "同樣的對照不算變動");
    s.save_if_dirty(&file_in(&d), T0 + 1000);
    assert!(!file_in(&d).exists(), "沒變動、還沒滿一小時：不寫");
    s.save_if_dirty(&file_in(&d), T0 + REFRESH_SAVE_MS);
    assert!(file_in(&d).exists(), "滿一小時：補寫");
}

#[test]
fn 沒有任何對照時不建空檔() {
    let d = tempfile::tempdir().unwrap();
    let (mut s, _) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(s.save_if_dirty(&file_in(&d), T0 + 10 * REFRESH_SAVE_MS), None);
    assert!(!file_in(&d).exists());
}

#[test]
fn 壞檔當作沒有_回報原因_之後照常寫() {
    let d = tempfile::tempdir().unwrap();
    for bad in ["不是 json{", "[1,2]", "{\"sessions\":{}}", "{\"version\":1}", ""] {
        std::fs::write(file_in(&d), bad).unwrap();
        let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
        assert_eq!(note, Some(LoadNote::Bad), "{bad}");
        assert_eq!(s.len(), 0);
        s.record(SID_A, PID_A, T0);
        assert_eq!(s.save_if_dirty(&file_in(&d), T0), None);
        assert_eq!(PartnerStore::load(&file_in(&d), T0).0.get(SID_A), Some(PID_A), "壞檔會被好檔取代：{bad}");
    }
}

#[test]
fn 版本不認得_當作沒有_而且不覆寫那個檔() {
    let d = tempfile::tempdir().unwrap();
    let newer = json!({"version": 2, "sessions": {SID_A: {"partner_id": PID_A, "seen": T0}}, "extra": true}).to_string();
    std::fs::write(file_in(&d), &newer).unwrap();
    let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(note, Some(LoadNote::UnknownVersion(2)));
    assert_eq!(s.get(SID_A), None, "不猜新版的內容");
    assert!(s.record(SID_B, PID_B, T0), "記憶體照常用");
    assert_eq!(s.get(SID_B), Some(PID_B));
    assert_eq!(s.save_if_dirty(&file_in(&d), T0 + 10 * REFRESH_SAVE_MS), None);
    assert_eq!(std::fs::read_to_string(file_in(&d)).unwrap(), newer, "新版寫的檔原樣留著，降版再升版不會被洗掉");
}

#[test]
fn _2544_後台認得過沒有_存檔可信才回答_讀不到壞檔版本不認得有略過都回不知道() {
    let d = tempfile::tempdir().unwrap();
    // 沒有檔案是正常的：存檔可信，沒有就是「後台沒認得過」
    let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(note, None);
    assert_eq!(s.backend_knew(SID_A), None, "這次啟動還沒同步成功過：存檔可能缺，不猜");
    s.mark_synced();
    assert_eq!(s.backend_knew(SID_A), Some(false));
    s.record(SID_A, PID_A, T0);
    assert_eq!(s.backend_knew(SID_A), Some(true));
    // record 本身也算同步成功過
    let (mut s2, _) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(s2.backend_knew(SID_B), None);
    s2.record(SID_A, PID_A, T0);
    assert_eq!(s2.backend_knew(SID_B), Some(false));
    // 不能用的存檔：不猜
    for bad in ["不是 json{".to_string(), json!({"version": 2, "sessions": {}}).to_string(), json!({"version": 1, "sessions": {SID_B: 7}}).to_string()] {
        std::fs::write(file_in(&d), &bad).unwrap();
        let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
        assert!(note.is_some(), "{bad}");
        s.mark_synced();
        assert_eq!(s.backend_knew(SID_A), None, "{bad}");
    }
}

#[test]
fn 單筆格式不對只略過那一筆() {
    let d = tempfile::tempdir().unwrap();
    let body = json!({"version": 1, "sessions": {
        SID_A: {"partner_id": PID_A, "seen": T0},
        "短": {"partner_id": PID_B, "seen": T0},
        SID_B: {"partner_id": "p_壞", "seen": T0},
        "sess-0003-cccc": {"partner_id": PID_B},
        "sess-0004-dddd": 7,
    }});
    std::fs::write(file_in(&d), body.to_string()).unwrap();
    let (s, note) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(note, Some(LoadNote::SkippedEntries(4)));
    assert_eq!(s.len(), 1);
    assert_eq!(s.get(SID_A), Some(PID_A));
}

#[test]
fn 格式不對的編號不收() {
    let mut s = PartnerStore::default();
    assert!(!s.record("短", PID_A, T0));
    assert!(!s.record(SID_A, "p_zz", T0));
    assert!(!s.record(SID_A, "", T0));
    assert_eq!(s.len(), 0);
}

#[test]
fn 清理_超過一百八十天沒看到的移除_載入時與記錄時都清() {
    let d = tempfile::tempdir().unwrap();
    let body = json!({"version": 1, "sessions": {
        SID_A: {"partner_id": PID_A, "seen": T0 - 181 * DAY},
        SID_B: {"partner_id": PID_B, "seen": T0 - 179 * DAY},
    }});
    std::fs::write(file_in(&d), body.to_string()).unwrap();
    let (mut s, _) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(s.get(SID_A), None, "載入時就清掉過期的");
    assert_eq!(s.get(SID_B), Some(PID_B));
    s.save_if_dirty(&file_in(&d), T0);
    assert_eq!(PartnerStore::load(&file_in(&d), T0).0.len(), 1, "清掉的也從檔案拿掉");
    s.record("sess-0009-zzzz", PID_A, T0 + 2 * DAY);
    assert_eq!(s.get(SID_B), None, "記錄時也清：SID_B 已滿 181 天沒看到");
    // 一直有看到的不會過期
    let mut t = PartnerStore::default();
    t.record(SID_A, PID_A, T0);
    t.record(SID_A, PID_A, T0 + 120 * DAY);
    t.record(SID_B, PID_B, T0 + 240 * DAY);
    assert_eq!(t.get(SID_A), Some(PID_A), "120 天時再看到一次，到 240 天還在 180 天內");
}

#[test]
fn 清理_超過上限移掉最久沒看到的() {
    let mut s = PartnerStore::default();
    // 分給很多位（每位不超過段數上限），只量整份上限；直接放進表裡，最後一筆走 record 觸發清理
    for i in 0..MAX_SESSIONS + 2 {
        s.map.insert(format!("sess-{i:08}"), (format!("p_{:020x}", i / PER_PARTNER), T0 + i as u64));
    }
    assert_eq!(s.len(), MAX_SESSIONS + 2, "前提：清理前超過上限");
    s.record(&format!("sess-{:08}", MAX_SESSIONS + 2), PID_A, T0 + (MAX_SESSIONS + 2) as u64);
    assert_eq!(s.len(), MAX_SESSIONS);
    assert_eq!(s.get("sess-00000000"), None, "最舊的先走");
    assert_eq!(s.get("sess-00000002"), None);
    assert!(s.get("sess-00000003").is_some());
    assert_eq!(s.get(&format!("sess-{:08}", MAX_SESSIONS + 2)), Some(PID_A));
}

#[test]
fn 後台改判以後台為準() {
    let mut s = PartnerStore::default();
    s.record(SID_A, PID_A, T0);
    assert!(s.record(SID_A, PID_B, T0 + 1), "同一段對話換了夥伴編號：算變動");
    assert_eq!(s.get(SID_A), Some(PID_B));
}

#[test]
fn 補到視窗上_存檔有值就覆寫_沒有對話編號或存檔沒有的不動() {
    let mut s = PartnerStore::default();
    s.record(SID_A, PID_A, T0);
    let mut ws = vec![win("甲", Some(SID_A)), win("乙", None), win("丙", Some(SID_B)), win("丁", Some(SID_A))];
    ws[3].partner_id = Some(PID_B.into());
    s.fill(&mut ws);
    assert_eq!(ws[0].partner_id.as_deref(), Some(PID_A));
    assert_eq!(ws[1].partner_id, None);
    assert_eq!(ws[2].partner_id, None, "存檔沒有的對話就是沒有，不猜");
    assert_eq!(ws[3].partner_id.as_deref(), Some(PID_A), "名單上的舊編號以存檔為準，後台改判後要跟著換");
    let mut keep = vec![win("戊", Some(SID_B))];
    keep[0].partner_id = Some(PID_B.into());
    s.fill(&mut keep);
    assert_eq!(keep[0].partner_id.as_deref(), Some(PID_B), "存檔沒有的不動、不清掉");
}

#[test]
fn 暫時讀不到不是壞檔_這一輪只用記憶體不覆寫_下一輪讀到再併入() {
    let d = tempfile::tempdir().unwrap();
    // 檔案路徑上放一個資料夾：讀它會出錯，但不是「不存在」也不是內容壞
    std::fs::create_dir(file_in(&d)).unwrap();
    let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
    assert!(matches!(note, Some(LoadNote::Unreadable(_))), "{note:?}");
    s.record(SID_A, PID_A, T0);
    assert_eq!(s.save_if_dirty(&file_in(&d), T0 + 10 * REFRESH_SAVE_MS), None, "暫時讀不到時不寫檔");
    assert!(file_in(&d).is_dir(), "沒有被覆寫");
    assert_eq!(s.retry_load(&file_in(&d), T0 + 1), Reread::StillUnreadable, "還讀不到：維持原狀、不重複回報");
    // 之後檔案可讀了，裡面有別的對話
    std::fs::remove_dir(file_in(&d)).unwrap();
    let body = json!({"version": 1, "sessions": {SID_B: {"partner_id": PID_B, "seen": T0}, SID_A: {"partner_id": PID_B, "seen": T0}}});
    std::fs::write(file_in(&d), body.to_string()).unwrap();
    assert_eq!(s.retry_load(&file_in(&d), T0 + 2), Reread::Done(None));
    assert_eq!(s.get(SID_B), Some(PID_B), "檔裡的併進來");
    assert_eq!(s.get(SID_A), Some(PID_A), "記憶體裡後台剛回的優先");
    assert_eq!(s.save_if_dirty(&file_in(&d), T0 + 3), None);
    let back = PartnerStore::load(&file_in(&d), T0 + 4).0;
    assert_eq!((back.get(SID_A), back.get(SID_B)), (Some(PID_A), Some(PID_B)));
    assert_eq!(s.retry_load(&file_in(&d), T0 + 5), Reread::Done(None), "已讀成功就不再重讀");
}

#[test]
fn 內容壞掉照現行_當作沒有並可覆寫() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(file_in(&d), [0xffu8, 0xfe, 0x00, 0x9f]).unwrap();
    let (mut s, note) = PartnerStore::load(&file_in(&d), T0);
    assert_eq!(note, Some(LoadNote::Bad), "不是合法文字＝壞檔，不是暫時讀不到");
    s.record(SID_A, PID_A, T0);
    assert_eq!(s.save_if_dirty(&file_in(&d), T0), None);
    assert_eq!(PartnerStore::load(&file_in(&d), T0).0.get(SID_A), Some(PID_A));
}

#[test]
fn 從名單與後台回應算對照_同名兩個的不收_沒有對話編號的不收() {
    let by_name: BTreeMap<String, String> = [("甲", PID_A), ("乙", PID_B), ("丙", PID_B)].iter().map(|(n, p)| (n.to_string(), p.to_string())).collect();
    let ws = vec![win("甲", Some(SID_A)), win("乙", Some(SID_B)), win("乙", Some("sess-0003-cccc")), win("丙", None), win("丁", Some("sess-0004-dddd"))];
    assert_eq!(pairs_from(&ws, &by_name), vec![(SID_A.to_string(), PID_A.to_string())]);
}
