//! 通知信裡的壓縮次數要夾在後台收得下的範圍（1～100，Edge 與資料庫函式都是）：
//! 壓縮超過 100 次的視窗（沒人理它、一路壓縮下去），失敗信照樣寄得出去，數字寫 100；以前會整封被退回、信就丟掉。
use super::*;

#[tokio::test]
async fn _2705_壓縮超過一百次的視窗_通知信的次數夾在一百_信照樣寄得出去() {
    for (done, want) in [(99usize, 99u64), (100, 100), (101, 100), (250, 100)] {
        let got = Arc::new(Mutex::new(Vec::new()));
        let r = rig_notice(Opt::default(), got.clone());
        write_compacts(&r, done); // 沒有狀態檔：退回壓縮完才叫
        r.env.write_on_tell.store(false, Ordering::SeqCst); // 交接沒做成，寄失敗信
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "已壓縮 {done} 次：要寄一封信：{:?}", r.log.recent());
        let b = got.lock().unwrap()[0].clone();
        assert_eq!((b["kind"].as_str(), b["count"].as_u64()), (Some("remind_failed_retry"), Some(want)), "已壓縮 {done} 次：後台只收 1～100：{b}");
    }
}
