//! 手機下令的視窗管理操作寫進往來記錄時：名字用目錄記的現名、標頭是單行。
use super::*;

#[test]
fn 往來記錄的名字用目錄現名_指令帶的是舊名也一樣() {
    let r = rig(Opt::default());
    let id = rig_partner(&r, "目標");
    // 指令帶的名字和目錄記的現名不同（舊名、含換行）；這位的視窗沒有開著，操作回失敗
    let op = mk_op("close", json!({ "partner_id": id, "name": "舊名\n▌ 另一行" }));
    r.ops.record(&op, &failed("這位夥伴的視窗目前沒有開著"));
    let files: Vec<_> = std::fs::read_dir(&r.handoff).unwrap().flatten().collect();
    assert_eq!(files.len(), 1, "寫進這位夥伴的記錄檔");
    let text = std::fs::read_to_string(files[0].path()).unwrap();
    let first = text.lines().next().unwrap();
    assert!(first.starts_with(crate::bridge::corrlog::HEADER_PREFIX) && first.ends_with("目前名字：目標"), "檔頭的名字是目錄現名：{first:?}");
    let heads: Vec<&str> = text.lines().filter(|l| l.starts_with('▌')).collect();
    assert_eq!(heads.len(), 1, "只有一筆記錄標頭：{heads:?}");
    assert!(heads[0].contains("→ 目標｜"), "收件名也是目錄現名：{:?}", heads[0]);
    assert!(!text.contains("舊名"), "指令帶的舊名不進記錄：{text}");
}
