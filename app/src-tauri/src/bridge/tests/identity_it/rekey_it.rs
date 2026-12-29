//! #2479 一審修正：後台說併號（replaced）或不收（refused）時，記在代號上的每一張表都要跟著換號。
//! 先讓每一張表都有那一位的紀錄，再套後台的答覆，逐張斷言新號有、舊號沒有；拿掉 `apply_partner_answer` 裡任何一行搬動，
//! 就會有一張表（斷言訊息會列出是哪幾張）新號沒有或舊號還在。
use super::*;
use crate::bridge::roster::PartnerAnswer;
use crate::partner::id::PartnerId;
use crate::partner::record::Presence;
use std::collections::HashSet;

const NEW2: &str = "p_aabbccddeeff00112233";

/// 名單上那個視窗，換號前後每一張表都該有的紀錄（ASN 自己的代號另外算）
const WINDOW_TABLES: [&str; 26] = [
    "roster", "directory", "active", "last_requester", "up_health", "up_stranded", "up_memo", "up_stranded_memo", "seen_run", "missing", "awaiting", "mux_pending", "mux_lost", "mux_exited",
    "notice_windows", "known", "just_closed", "told_only", "pending", "told_withheld", "told_name_rule", "told_rename", "told_relabel", "told_clip", "told_dropped", "told_awaiting", "told_self_pull",
];
/// ASN 自己的視窗：只有自己的代號與目錄裡的列
const OWN_TABLES: [&str; 2] = ["asn", "directory"];

fn pid(code: &str) -> PartnerId {
    code.parse().unwrap()
}

/// 跑一輪名單：視窗與 ASN 自己的視窗各拿到代號
async fn ready(rig: &Rig) -> (Core, PartnerId, PartnerId) {
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let window = pid(&id_of(&core).expect("視窗有代號"));
    let asn = core.test_asn_id().expect("ASN 自己的視窗有代號");
    (core, window, asn)
}

fn replaced(pairs: &[(&PartnerId, &PartnerId)]) -> PartnerAnswer {
    PartnerAnswer { accepted: pairs.iter().map(|(_, to)| (*to).clone()).collect(), replaced: pairs.iter().map(|(from, to)| ((*from).clone(), (*to).clone())).collect(), refused: vec![] }
}

#[tokio::test]
async fn 後台說併掉了_記在代號上的每一張表都搬到新號_舊號一張都不留() {
    let rig = Rig::new(ok());
    let (mut core, w, a) = ready(&rig).await;
    core.test_seed_tables(&w, T0);
    assert_eq!(core.test_tables_with(&w), WINDOW_TABLES, "前提：每一張表都有這一位");
    assert_eq!(core.test_tables_with(&a), OWN_TABLES, "前提：ASN 自己的代號與目錄的列");
    let (nw, na) = (pid(NEW), pid(NEW2));
    core.test_apply_answer(replaced(&[(&w, &nw), (&a, &na)]), T0 + 1);
    assert_eq!(core.test_tables_with(&nw), WINDOW_TABLES, "新號每一張表都要有");
    assert_eq!(core.test_tables_with(&w), Vec::<&str>::new(), "舊號每一張表都不能留");
    assert_eq!(core.test_tables_with(&na), OWN_TABLES, "ASN 自己的代號跟著換");
    assert_eq!(core.test_tables_with(&a), Vec::<&str>::new());
    assert_eq!(core.test_asn_id(), Some(na));
    assert_eq!(id_of(&core).as_deref(), Some(NEW), "名單上的視窗換成新號");
}

#[tokio::test]
async fn 後台不收_換一個新代號_每一張表也都搬過去() {
    let rig = Rig::new(ok());
    let (mut core, w, a) = ready(&rig).await;
    core.test_seed_tables(&w, T0);
    core.test_apply_answer(PartnerAnswer { accepted: vec![], replaced: vec![], refused: vec![w.clone(), a.clone()] }, T0 + 1);
    let (fresh_w, fresh_a) = (pid(&id_of(&core).expect("視窗換了新的")), core.test_asn_id().expect("ASN 自己的代號換了新的"));
    assert!(fresh_w != w && fresh_a != a, "前提：兩個都換了新號");
    assert_eq!(core.test_tables_with(&fresh_w), WINDOW_TABLES, "新號每一張表都要有");
    assert_eq!(core.test_tables_with(&w), Vec::<&str>::new(), "舊號每一張表都不能留");
    assert_eq!(core.test_tables_with(&fresh_a), OWN_TABLES);
    assert_eq!(core.test_tables_with(&a), Vec::<&str>::new());
}

#[tokio::test]
async fn 新號本來就有一列_搬過來的是現在這個視窗的那一列_各表以搬過來的為準() {
    let rig = Rig::new(ok());
    // 目錄存檔裡本來就有一列離線的夥伴，代號正是後台要併進去的那一個
    let old_row = json!({"version": 1, "partners": {NEW: {"engine": "claude", "display": "舊的", "raw": "舊的", "session": "other-0001", "seen": T0 - 1000}}, "sessions": {}, "workers": [], "confirmed": []});
    std::fs::write(rig.work.path().join(PARTNER_DIRECTORY_FILE), old_row.to_string()).unwrap();
    let (mut core, w, _) = ready(&rig).await;
    let nw = pid(NEW);
    let before = core.directory_handle().get(&nw).expect("前提：新號本來就有一列");
    assert!(matches!(before.presence, Presence::Offline { .. }) && before.display.to_string() == "舊的", "前提：那一列離線、是別人的");
    core.test_seed_tables(&w, T0 + 500);
    core.test_seed_tables(&nw, T0 + 100);
    core.test_apply_answer(replaced(&[(&w, &nw)]), T0 + 1);
    assert_eq!(core.test_tables_with(&nw), WINDOW_TABLES, "新號每一張表都要有");
    assert_eq!(core.test_tables_with(&w), Vec::<&str>::new(), "舊號每一張表都不能留");
    assert_eq!(core.test_active_of(&nw), Some(T0 + 500), "新號原有的紀錄被搬過來的蓋掉");
    let row = core.directory_handle().get(&nw).expect("新號有一列");
    assert!(matches!(row.presence, Presence::Online), "那一列是現在這個視窗的，不是原本離線的那一列：{:?}", row.presence);
    assert_eq!(row.display.to_string(), "T-乙");
    assert_eq!(row.session.map(|s| s.to_string()).as_deref(), Some(SID));
    let all = core.directory_handle().list();
    assert_eq!(all.iter().filter(|p| p.id == nw).count(), 1, "同一個新號不會有兩列");
    assert_eq!(all.len(), 2, "只剩這個視窗與 ASN 自己兩列：{:?}", all.iter().map(|p| p.id.to_string()).collect::<Vec<_>>());
}

#[tokio::test]
async fn 後台說併掉了_封存名單裡的舊號也跟著換() {
    let rig = Rig::new(ok());
    let (mut core, w, _) = ready(&rig).await;
    core.test_set_known_archived(std::slice::from_ref(&w));
    assert_eq!(core.test_known_archived(), HashSet::from([w.clone()]), "前提：舊號在封存名單裡");
    let nw = pid(NEW);
    core.test_apply_answer(replaced(&[(&w, &nw)]), T0 + 1);
    assert_eq!(core.test_known_archived(), HashSet::from([nw]), "封存記號換成新號、舊號不留");
}
