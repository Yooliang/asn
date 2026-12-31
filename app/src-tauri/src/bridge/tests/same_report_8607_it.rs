use super::*;

const SIDS: [&str; 3] = ["sess-8607-aaaa", "sess-8607-bbbb", "sess-8607-cccc"];

struct Machine {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Machine {
    fn start() -> Machine {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for (i, (name, status)) in [("T-甲", "idle"), ("T-乙", "busy"), ("T-丙", "idle")].iter().enumerate() {
            let row = json!({"pid": 5001 + i, "sessionId": SIDS[i], "name": name, "cwd": "/srv/work", "status": status, "kind": "interactive", "entrypoint": "cli", "updatedAt": 100 + i});
            std::fs::write(sessions.path().join(format!("{}.json", 5001 + i)), row.to_string()).unwrap();
        }
        #[cfg(unix)]
        std::fs::set_permissions(work.path(), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        crate::device_id::load_or_create(work.path(), &crate::auth::PlainFile).unwrap();
        crate::settings::account_security::put(work.path(), "remote_launch", true).unwrap();
        Machine { fr, work, sessions }
    }

    fn core(&self, windowless: bool, now: u64) -> Core {
        let mut core = new_core(&self.fr, self.work.path(), self.sessions.path(), Arc::new(FakeSink::default()), now);
        core.cfg.data_dir = Some(self.work.path().to_path_buf());
        if windowless {
            crate::headless::windowless(&Default::default(), &mut core.cfg);
        }
        core
    }

    fn talk(&self, core: &Core) {
        let rows = SIDS.iter().enumerate().map(|(i, sid)| crate::bridge::usage_totals::WindowRow { session_id: sid.to_string(), new_tokens: 10 + i as u64, output_tokens: 40, cache_read_tokens: 900, sub_tokens: 4, compact: Some(2), age_s: 5, custom_config: None, compact_none: false }).collect();
        assert_eq!(core.roster.len(), 3);
        crate::bridge::usage_totals::set_published_for_test(self.work.path(), T0 + 1, rows);
    }

    async fn sent(&self, windowless: bool, now: u64) -> (Value, Value) {
        let mut core = self.core(windowless, now);
        core.on_worker_line(super::quota_it::quota_line(now / 1000 + 3 * 3600), now).await;
        core.refresh_roster(now).await;
        let st = self.fr.st.lock().unwrap();
        (st.rosters.last().unwrap().clone(), st.partner_posts.last().unwrap().clone())
    }
}

fn take_asn_window(rows: &mut Value) -> usize {
    let rows = rows.as_array_mut().unwrap();
    let before = rows.len();
    rows.retain(|r| r["engine"] != "asn");
    before - rows.len()
}

#[tokio::test]
async fn _8607_同一批夥伴_有沒有畫面送出的名單_夥伴同步_額度都一樣_只差_asn_視窗那一列() {
    let m = Machine::start();
    let mut first = m.core(false, T0);
    first.refresh_roster(T0).await;
    m.talk(&first);
    drop(first);
    let (mut roster_d, mut sync_d) = m.sent(false, T0 + 2).await;
    let (mut roster_h, mut sync_h) = m.sent(true, T0 + 2).await;
    assert_eq!((take_asn_window(&mut roster_d["agents"]), take_asn_window(&mut roster_h["agents"])), (1, 0));
    assert_eq!((take_asn_window(&mut sync_d["windows"]), take_asn_window(&mut sync_h["windows"])), (1, 0));
    assert_eq!(sync_h["usage"].as_array().map(Vec::len), Some(3), "{sync_h}");
    assert_eq!(roster_h["remote_view"], json!(true), "兩個遠端開關也一起比");
    assert!(roster_h["inbox_hold_until"].is_u64(), "{roster_h}");
    assert_eq!(roster_h, roster_d);
    assert_eq!(sync_h, sync_d);
}
