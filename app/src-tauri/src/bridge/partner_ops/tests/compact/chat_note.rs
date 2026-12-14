//! 本機交接（自動、工作管理員）也記同一行系統小字（#3066）；沒確認到新視窗不寫成完成（#3065）。
//! 還原驗證：`run_handover` 不換成 `Unconfirmed` → 信是 auto、這支紅。
use super::*;
use super::super::fake_backend::{rig_with_server, Srv};

#[tokio::test]
async fn _3066_3065_自動交接_成功記已換班_沒看到新視窗記未完成_log_與信照實() {
    for (appears, code, mail, said) in [(true, "handover_ok", "auto", "完成"), (false, "handover_noshow", "auto_noshow", "沒確認到新視窗")] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        register_partner(&r);
        write_compacts(&r, 3);
        if !appears {
            *r.env.appear.lock().unwrap() = None;
        }
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert!(wait_for(|| st.lock().unwrap().mails.len() == 1).await, "{:?}", r.log.recent());
        let s = st.lock().unwrap();
        assert_eq!(s.notes.iter().map(|n| n["code"].as_str().unwrap()).collect::<Vec<_>>(), [code]);
        assert_eq!(s.mails[0]["kind"], json!(mail));
        let line = r.log.recent().into_iter().find(|l| l.starts_with("compact: 交接「")).unwrap();
        assert!(line.contains(&format!("」{said}（")), "{line}");
    }
}

#[tokio::test]
async fn _3066_前任又被壓縮而作罷_不記() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    register_partner(&r);
    write_compacts(&r, 3);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.env.wait_ms.store(u64::MAX / 2, Ordering::SeqCst);
    r.env.poll_ms.store(1, Ordering::SeqCst);
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await);
    write_compacts(&r, 4);
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| r.log.has("作罷（")).await, "{:?}", r.log.recent());
    assert!(st.lock().unwrap().notes.is_empty(), "{:?}", st.lock().unwrap().notes);
}
