//! #3065：自動交接把舊視窗關了、新視窗開不起來（回的是失敗）→ 寄「沒確認到新視窗」那一封，不寄「之後再叫它交接一次」。
//! 舊視窗還在的失敗照舊寄 remind_failed_retry（上層 compact.rs 的 _2705 幾支守著）。
//! 還原驗證：`run_handover` 不看 `left_without_window` → 兩種都寄 remind_failed_retry、這支紅。
use super::*;
use super::super::fake_backend::{rig_with_server, Srv};

#[tokio::test]
async fn _3065_舊視窗已關又開不起來_自動交接寄沒確認到新視窗那封() {
    // parked＝兩次開窗都逾時、確認沒開成；否則第一次就直接開不起來
    for parked in [false, true] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        register_partner(&r);
        write_compacts(&r, 3);
        *r.env.appear.lock().unwrap() = None;
        *r.env.launch_err.lock().unwrap() = Some(("開不起來".into(), parked));
        *r.env.dropped.lock().unwrap() = Some(Box::new(|_: &str| true));
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert!(wait_for(|| st.lock().unwrap().mails.len() == 1).await, "{:?}", r.log.recent());
        assert_eq!(st.lock().unwrap().mails[0]["kind"], json!("auto_noshow"), "parked={parked}");
        assert_eq!(r.launched().len(), if parked { 2 } else { 1 });
    }
}
