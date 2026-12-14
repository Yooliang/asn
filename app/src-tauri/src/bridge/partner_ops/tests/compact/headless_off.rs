//! #2863 3c：沒有視窗版不做「壓縮次數到上限自動交接」，使用者自己按的換班照舊。沿用上層的假作業系統與 rig。
use super::*;

#[tokio::test]
async fn _2863_3c_這台不做自動交接_定時巡檢什麼都不碰_手動換班照舊() {
    for off in [false, true] {
        let got = Arc::new(Mutex::new(Vec::new()));
        let r = rig_notice(Opt::default(), got.clone());
        write_compacts(&r, 1);
        write_status(&r, Some(100.0), NOW + 60_000);
        r.env.auto_off.store(off, Ordering::SeqCst);
        r.env.write_on_tell.store(false, Ordering::SeqCst);
        r.ops.compact_patrol(true, 2, 80, quota_ok).await;
        let told = wait_for(|| !r.env.told.lock().unwrap().is_empty()).await;
        assert_eq!(told, !off, "開著的照叫、沒有視窗版不叫：{:?}", r.log.recent());
        if off {
            assert!(r.terminated().is_empty() && r.launched().is_empty() && got.lock().unwrap().is_empty(), "不關、不開、不寄信");
            r.env.write_on_tell.store(true, Ordering::SeqCst);
            let res = r.run("handover", json!({}));
            assert_eq!(res.status, "ok", "從網頁／手機按的換班照舊：{}", res.detail);
            assert!(r.terminated().contains(&220));
        }
    }
}
