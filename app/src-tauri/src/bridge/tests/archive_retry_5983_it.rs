use super::*;
use crate::bridge::known::{Known, KNOWN_FILE};
use crate::launch::auto_resume::pick;

const FAR_BOOT: u64 = 100_000_000_000;

fn picked(work: &std::path::Path, now: u64) -> Vec<String> {
    let k = Known::load(&work.join(KNOWN_FILE), now);
    let mut v: Vec<String> = pick(k.entries(), Some(1), Some(FAR_BOOT), true, false, &k.archived_ids()).into_iter().map(|e| e.name).collect();
    v.sort();
    v
}

async fn booted() -> H {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5000, "T-乙", "sess-yi");
    put_session_with_id(h.sessions.path(), 5001, "T-丙", "sess-bing");
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    h.core.window_probe = Some(Arc::new(|_| (true, vec![])));
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    h.core.refresh_roster(T0).await;
    h.core.cfg.archive_sync = true;
    h
}

fn archived_list(h: &H, who: &str) -> Value {
    let id = h.core.test_member(who).id;
    json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [id.to_string()]}]})
}

#[tokio::test]
async fn _5983_開機第一次查封存名單失敗_十秒後再查_不等十分鐘() {
    let mut h = booted().await;
    h.core.archive_tick(T0 + 1_000).await;
    assert_eq!(picked(h.work.path(), T0 + 1_500), ["T-丙", "T-乙"], "前提：第一次查不到，兩位都還會被接回");
    h.fr.st.lock().unwrap().list_resp = Some(archived_list(&h, "T-乙"));
    h.core.archive_tick(T0 + 11_000).await;
    assert_eq!(picked(h.work.path(), T0 + 11_500), ["T-丙"], "十秒後再查一次，電腦關著時封存的乙不接回");
}

#[tokio::test]
async fn _5983_查到過一次之後_失敗照舊十分鐘才再查() {
    let mut h = booted().await;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": []}]}));
    h.core.archive_tick(T0 + 1_000).await;
    h.fr.st.lock().unwrap().list_resp = None;
    h.core.archive_tick(T0 + 1_000 + 600_000).await;
    h.fr.st.lock().unwrap().list_resp = Some(archived_list(&h, "T-乙"));
    h.core.archive_tick(T0 + 1_000 + 620_000).await;
    assert_eq!(picked(h.work.path(), T0 + 1_000 + 621_000).len(), 2, "查到過就不每十秒重查");
    h.core.archive_tick(T0 + 1_000 + 1_200_000).await;
    assert_eq!(picked(h.work.path(), T0 + 1_000 + 1_201_000), ["T-丙"]);
}

#[tokio::test]
async fn _5983_一直查不到後台_快速重查只在啟動後一分鐘內_之後回到十分鐘() {
    let mut h = booted().await;
    for t in (1_000..=61_000).step_by(10_000) {
        h.core.archive_tick(T0 + t).await;
    }
    h.fr.st.lock().unwrap().list_resp = Some(archived_list(&h, "T-乙"));
    h.core.archive_tick(T0 + 71_000).await;
    assert_eq!(picked(h.work.path(), T0 + 71_500).len(), 2, "啟動一分鐘後查不到，不再每十秒打後台");
    h.core.archive_tick(T0 + 61_000 + 600_000).await;
    assert_eq!(picked(h.work.path(), T0 + 662_000), ["T-丙"]);
}

#[test]
fn _5983_守門_查完封存名單才告訴開機接回可以開() {
    let src = crate::settings::src_scan::prod_source_of("bridge/core/archive_sync.rs", crate::settings::src_scan::module_source("bridge/core/archive_sync.rs")).replace("\r\n", "\n");
    let done = src.split("fn archive_done(").nth(1).unwrap().split("\n    }\n").next().unwrap().to_string();
    assert!(done.contains("known::note_archive_checked()"), "{done}");
    let tick = src.split("pub async fn archive_tick(").nth(1).unwrap().split("\n    }\n").next().unwrap().to_string();
    let ok = tick.split("Ok(v) =>").nth(1).unwrap().split("Err(e) =>").next().unwrap().to_string();
    assert!(ok.contains("self.archive_done()"), "查到了要通知：{ok}");
    let err = tick.split("Err(e) =>").nth(1).unwrap().to_string();
    assert!(!err.contains("archive_done") && !err.contains("note_archive_checked"), "查不到不算查完，開機接回等到上限：{err}");
}
