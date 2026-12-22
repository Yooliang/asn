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

#[tokio::test]
async fn _5983_開機第一次查到封存名單_先寫進存檔_開機接回讀得到() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5000, "T-乙", "sess-yi");
    put_session_with_id(h.sessions.path(), 5001, "T-丙", "sess-bing");
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    h.core.window_probe = Some(Arc::new(|_| (true, vec![])));
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    h.core.refresh_roster(T0).await;
    h.core.cfg.archive_sync = true;
    let yi = h.core.test_member("T-乙").id;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [yi.to_string()]}]}));
    h.core.archive_tick(T0 + 1_000).await;
    assert_eq!(picked(h.work.path(), T0 + 1_500), ["T-丙"]);
}

#[test]
fn _5983_守門_查到或查不到都告訴開機接回不用再等_查到的先存檔() {
    let src = crate::settings::src_scan::prod_source_of("bridge/core/archive_sync.rs", crate::settings::src_scan::module_source("bridge/core/archive_sync.rs")).replace("\r\n", "\n");
    let tick = src.split("pub async fn archive_tick(").nth(1).unwrap().split("\n    }\n").next().unwrap().to_string();
    let off = tick.split("if !self.cfg.archive_sync {").nth(1).unwrap().split('}').next().unwrap().to_string();
    assert!(off.contains("known::note_archive_checked()"), "封存同步關著：不用等：{off}");
    let empty = tick.split("if ids.is_empty() {").nth(1).unwrap().split('}').next().unwrap().to_string();
    assert!(empty.contains("known::note_archive_checked()"), "沒有要查的夥伴：不用等：{empty}");
    let ok = tick.split("Ok(v) =>").nth(1).unwrap().split("Err(e) =>").next().unwrap().to_string();
    let (save, note) = (ok.find("self.save_known_now(now)").unwrap(), ok.rfind("known::note_archive_checked()").expect("查到要通知"));
    assert!(save < note, "先存檔再通知，開機接回才讀得到：{ok}");
    let err = tick.split("Err(e) =>").nth(1).unwrap().to_string();
    assert!(err.contains("known::note_archive_checked()"), "查不到（離線、後台出錯）：開機接回不等，照存檔接回：{err}");
}
