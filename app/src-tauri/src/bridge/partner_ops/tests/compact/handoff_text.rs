//! 請夥伴交接的那封信（#2705 審查意見）：所有出口都要帶擁有者的那一句，而且出口只有一個。
use super::*;

/// 擁有者 2026-12-04 的原話：請夥伴交接的信一定要帶這一句（怎麼交接由夥伴自己判斷，不強制中斷子代理與進行中的工作）。
/// 測試故意寫死一份原文、不引用程式裡的常數：常數裡這句被刪掉或改掉，測試才會紅
const OWNER_HANDOFF_SENTENCE: &str = "請依現在的狀況自己判斷怎麼交接；不一定要強制中斷你手上的子代理或進行中的工作，能收尾的收尾，沒做完的寫進交接檔就好。";

#[tokio::test]
async fn _2705_壓縮自動交接送進舊視窗的信_交給夥伴自己判斷怎麼交接_不強制中斷子代理() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3); // 沒有狀態檔：已壓縮 3 次 ≥ N=2，退回壓縮完才叫
    r.ops.compact_round(true, 2, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "要請舊視窗寫交接：{:?}", r.log.recent());
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert!(told.starts_with("要換手了：請把交接寫到 "), "第一行照舊：{told}");
    assert!(told.contains(OWNER_HANDOFF_SENTENCE), "壓縮自動交接的信也要帶「自己判斷、不強制中斷」那一句：{told}");
}

#[test]
fn _2705_手動換班送進舊視窗的信_也帶同一句() {
    let r = rig(Opt::default());
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert!(told.contains(OWNER_HANDOFF_SENTENCE), "換班的信要帶「自己判斷、不強制中斷」那一句：{told}");
}

#[test]
fn _2705_請夥伴交接的文字只有一個出口_沒有別的地方另寫一份說法() {
    // 正式程式（不含測試檔）裡寫著「請把交接寫到」的檔案只能是 partner_ops.rs（ask_handoff_text）：
    // 之後若有人在別處另寫一段請夥伴交接的話，這裡會紅，提醒要改走 ask_handoff_text、帶上同一句「自己判斷、不強制中斷」
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                if p.file_name().is_some_and(|n| n != "tests" && n != "target") {
                    walk(&p, out);
                }
            } else if p.extension().is_some_and(|x| x == "rs") && !p.file_name().unwrap().to_string_lossy().starts_with("tests") {
                out.push(p);
            }
        }
    }
    let mut files = Vec::new();
    walk(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
    let hits: Vec<String> = files.iter().filter(|p| std::fs::read_to_string(p).is_ok_and(|t| t.contains("請把交接寫到"))).map(|p| p.file_name().unwrap().to_string_lossy().to_string()).collect();
    assert_eq!(hits, vec!["partner_ops.rs".to_string()], "請夥伴交接的文字只能在 ask_handoff_text 一處");
    assert!(ask_handoff_text(Path::new("/x/y.md")).contains(OWNER_HANDOFF_SENTENCE));
}
