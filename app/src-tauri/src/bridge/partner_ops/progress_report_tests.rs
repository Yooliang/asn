//! #2904：階段回報（`partner_op_progress`）送不出去要寫進 bridge.log。走正式環境 `SystemOpsEnv`，後台指向沒人聽的本機埠。
use super::*;

#[test]
fn _2904_階段回報送不出去_寫進橋的記錄() {
    let tmp = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
    let log = Arc::new(BridgeLog::new(None));
    let dir = tmp.path().to_path_buf();
    let ops = PartnerOps::system(relay, log.clone(), dir.clone(), dir.join("handoff"), dir.join("sessions"), dir.join("status"), &dir, "T-ASN".into(), Arc::new(|| 0));
    let op = Op::parse(&json!({ "id": "op-2904", "op": "handover" }));
    ops.stage(&op, "closing");
    let lines = log.recent();
    assert!(lines.iter().any(|l| l.starts_with("partner_op_progress failed id=op-2904 stage=closing: ")), "{lines:?}");
}
