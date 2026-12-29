use super::*;
use crate::bridge::known::{Known, KNOWN_FILE};
use crate::bridge::partner_ops::{Op, OpResult, PartnerOps};
use crate::launch::auto_resume::pick;

const FAR_BOOT: u64 = 100_000_000_000;
const GONE_MS: u64 = 300_000;

fn ok() -> OpResult {
    OpResult { status: "ok", detail: String::new(), result: None }
}

fn op(action: &str) -> Op {
    Op { id: "op-3681".into(), name: "T-乙".into(), op: action.into(), new_name: String::new(), model: String::new(), effort: String::new(), session_id: String::new(), note: String::new(), with_handoff: false, by: "PC1".into(), by_label: String::new(), created_at: String::new(), partner_id: String::new(), ask: Default::default(), abandon: None }
}

fn picked(work: &std::path::Path, now: u64) -> Vec<String> {
    let k = Known::load(&work.join(KNOWN_FILE), now);
    pick(k.entries(), Some(1), Some(FAR_BOOT), true, false, &k.archived_ids()).into_iter().map(|e| e.name).collect()
}

async fn running() -> (H, Arc<PartnerOps>) {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5000, "T-乙", "sess-yi");
    put_session_with_id(h.sessions.path(), 5001, "T-丙", "sess-bing");
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    h.core.window_probe = Some(Arc::new(|_| (true, vec![])));
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    let d = h.work.path().to_path_buf();
    let relay = h.core.relay.clone();
    let ops = PartnerOps::system(relay, h.core.log.clone(), d.clone(), d.join("handoff"), h.sessions.path().to_path_buf(), h.core.cfg.status_dir.clone(), &d, "T-收發室".into(), Arc::new(|| 0));
    h.core.set_partner_ops(ops.clone());
    h.core.refresh_roster(T0).await;
    (h, ops)
}

#[tokio::test]
async fn _3681_經_asn_關閉的夥伴_重開機後不會自己跑回來() {
    let (mut h, ops) = running().await;
    assert_eq!(picked(h.work.path(), T0 + 1_000).len(), 2, "前提：兩位都記在存檔裡，換了開機就會被接回");
    ops.note_closed(&op("close"), &ok(), Some("T-乙"));
    h.core.archive_tick(T0 + 2_000).await;
    assert_eq!(picked(h.work.path(), T0 + 3_000), ["T-丙"], "關掉的乙不接，沒關的丙照接");
}

#[tokio::test]
async fn _7892_關掉或自己結束的夥伴_自動接回不看_喚醒還查得到資料夾() {
    let (mut h, ops) = running().await;
    let (yi, bing) = (h.core.test_member("T-乙").id, h.core.test_member("T-丙").id);
    ops.note_closed(&op("close"), &ok(), Some("T-乙"));
    h.core.archive_tick(T0 + 2_000).await;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 3_000).await;
    h.core.refresh_roster(T0 + 3_000 + GONE_MS).await;
    let later = T0 + 4_000 + GONE_MS;
    assert!(picked(h.work.path(), later).is_empty(), "一位按關閉、一位自己結束，都不自動接回");
    let k = Known::load(&h.work.path().join(KNOWN_FILE), later);
    assert!(k.entries().is_empty());
    assert_eq!(k.home_of("sess-yi", &yi).as_deref(), Some("D:\\x"));
    assert_eq!(k.home_of("sess-bing", &bing).as_deref(), Some("D:\\x"));
}

#[tokio::test]
async fn _3681_經_asn_移除的夥伴_重開機後不會自己跑回來() {
    let (mut h, ops) = running().await;
    assert_eq!(picked(h.work.path(), T0 + 1_000).len(), 2);
    ops.note_closed(&op("remove"), &ok(), Some("T-乙"));
    h.core.archive_tick(T0 + 2_000).await;
    assert_eq!(picked(h.work.path(), T0 + 3_000), ["T-丙"]);
}

#[tokio::test]
async fn _3681_關閉沒成功就不忘記_重開機後照接() {
    let (mut h, ops) = running().await;
    let failed = OpResult { status: "failed", detail: "關不掉".into(), result: None };
    ops.note_closed(&op("close"), &failed, Some("T-乙"));
    h.core.archive_tick(T0 + 2_000).await;
    assert_eq!(picked(h.work.path(), T0 + 3_000).len(), 2);
}

#[tokio::test]
async fn _3681_經_asn_封存的夥伴_重開機後不會自己跑回來() {
    let (mut h, _ops) = running().await;
    assert_eq!(picked(h.work.path(), T0 + 1_000).len(), 2);
    let yi = h.core.test_member("T-乙").id;
    h.core.cfg.archive_sync = true;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [yi.to_string()]}]}));
    h.core.archive_tick(T0 + 2_000).await;
    assert_eq!(picked(h.work.path(), T0 + 3_000), ["T-丙"], "封存的乙不接");
    h.core.refresh_roster(T0 + 4_000).await;
    assert_eq!(picked(h.work.path(), T0 + 5_000), ["T-丙"], "視窗還開著、每輪名單都看得到，也不會被記回來");
}

#[tokio::test]
async fn _5890_封存的內建通道工作者_存檔記下它的固定編號_取消封存就拿掉() {
    let (mut h, _ops) = running().await;
    let sealed = crate::bridge::known::test_id("封存的內建通道工作者");
    let acp = crate::bridge::roster::Window { engine: "acp".into(), worker_id: Some("k-acp".into()), partner_id: Some(sealed.clone()), ..crate::bridge::roster::Window::claude("小格", Some("idle".into()), "", 0, 0, None) };
    let other = crate::bridge::roster::Window { engine: "acp".into(), worker_id: Some("k-open".into()), partner_id: Some(crate::bridge::known::test_id("沒封存的工作者")), ..acp.clone() };
    h.core.roster.extend([acp, other]);
    h.core.cfg.archive_sync = true;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [sealed.to_string()]}]}));
    h.core.archive_tick(T0 + 2_000).await;
    let workers = || crate::bridge::known::archived_workers_in(h.work.path()).unwrap();
    assert_eq!(workers(), [crate::bridge::engines::acp_config::WorkerKey::new("k-acp").unwrap()].into(), "只記封存的那一位");
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": []}]}));
    h.core.archive_tick(T0 + 2_000 + 600_000).await;
    assert!(workers().is_empty(), "取消封存後拿掉，下次開 ASN 就建回");
}
