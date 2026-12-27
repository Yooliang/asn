use super::query::{cap_local, LOCAL_MAX_MODELS};
use super::*;

fn crowded(name_len: usize) -> VendorModels {
    let row = |p: &str, i: usize| ModelEntry { id: format!("{p}/m{i}"), name: "\"".repeat(name_len) };
    VendorModels::from_list(Vendor::Pi, (0..290).map(|i| row("openrouter", i)).chain((0..4).map(|i| row("xai", i))).collect())
}
fn count(v: &VendorModels, provider: &str) -> usize {
    v.models.iter().filter(|m| m.id.starts_with(&format!("{provider}/"))).count()
}

#[test]
fn pi_一家模型太多_這台的清單其他家也都在() {
    let v = cap_local(vec![crowded(3)]).remove(0);
    assert_eq!(v.models.len(), LOCAL_MAX_MODELS);
    assert_eq!((count(&v, "openrouter"), count(&v, "xai")), (LOCAL_MAX_MODELS - 4, 4));
    assert!(v.reason.contains("294"), "{}", v.reason);
}

#[test]
fn pi_一家模型太多_報出去的清單其他家也都在_大小照舊不超過() {
    for name_len in [3, 80] {
        let r = limit_for_report(vec![crowded(name_len)]);
        assert_eq!(count(&r[0], "xai"), 4, "顯示名 {name_len} 字");
        assert!(serde_json::to_vec(&r).unwrap().len() <= REPORT_MAX_BYTES);
        assert!(r[0].reason.contains("共 294 筆"), "{}", r[0].reason);
    }
    assert!(limit_for_report(vec![crowded(80)])[0].models.len() < PI_REPORT_MAX_MODELS, "要真的走到大小上限");
}
