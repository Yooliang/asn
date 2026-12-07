use super::*;
use crate::bridge::{write_settings, BridgeSettings};

/// #2863 (4)：無視窗版不能被看時（沒有輪詢、設備金鑰沒有系統保護），開關開著也照實回報兩個都不能；視窗版（沒有這道判斷）照開關回報
#[tokio::test]
async fn 無視窗版不能被看_名單上兩個遠端開關報關() {
    let fr = FakeRelay::start();
    let (work, sessions, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put_session(sessions.path(), 5001, "T-甲", "idle", 10);
    write_settings(data.path(), BridgeSettings { allow_remote_launch: true, ..Default::default() }).unwrap();
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    core.cfg.data_dir = Some(data.path().to_path_buf());
    let flags = || {
        let last = fr.st.lock().unwrap().rosters.last().unwrap().clone();
        (last["remote_view"].clone(), last["remote_input"].clone())
    };
    core.cfg.view_gate = Some(|_| false);
    core.refresh_roster(T0).await;
    assert_eq!(flags(), (json!(false), json!(false)));
    assert_eq!(core.headless_viewable(), Some(false));
    core.cfg.view_gate = Some(|_| true);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(flags(), (json!(true), json!(true)));
    core.cfg.view_gate = None;
    assert_eq!(core.headless_viewable(), None, "視窗版");
}
