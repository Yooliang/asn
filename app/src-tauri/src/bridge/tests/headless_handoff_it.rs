//! #2863 3c：把正式的夥伴遠端操作接上橋核心時，沒有視窗版在 bridge.log 講一次不做自動交接；有視窗版不寫。
use super::*;

#[tokio::test]
async fn _2863_3c_啟動時只有沒有視窗版寫不做自動交接() {
    let mut h = harness(&[]).await;
    let d = h.work.path().to_path_buf();
    let relay = Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
    let ops = crate::bridge::partner_ops::PartnerOps::system(relay, h.core.log.clone(), d.clone(), d.clone(), d.join("sessions"), d.join("status"), &d, "T-收發室".into(), Arc::new(|| 0));
    h.core.set_partner_ops(ops);
    assert_eq!(h.core.log.has("不做「壓縮次數到上限自動交接」"), cfg!(not(feature = "gui")), "{:?}", h.core.log.recent());
}
