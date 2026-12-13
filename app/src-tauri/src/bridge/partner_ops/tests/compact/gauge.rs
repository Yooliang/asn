//! 壓縮自動交接讀到的用量（#2705 審查意見）：舊版外掛不信用量、讀不到一次不能退回壓縮完才叫。
use super::*;

/// 舊版外掛（心跳只換 at、沒有 ctxAt）寫的狀態檔：用量照有、讀取時間沒有
fn write_status_legacy(r: &Rig, pct: f64, at: u64) {
    write_status(r, Some(pct), at);
    let path = r.status.join("sid-220.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    v.as_object_mut().unwrap().remove("ctxAt");
    std::fs::write(path, v.to_string()).unwrap();
}

#[test]
fn _2705_掃描遇到舊版外掛的狀態檔_有用量沒有讀取時間_當讀不到() {
    // 心跳只換 at，用量可能是好幾分鐘前的：不信
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    write_status_legacy(&r, 95.0, NOW + 60_000);
    assert_eq!(scanned(&r).context, None, "沒有讀取時間");
}

#[tokio::test]
async fn _2705_舊版外掛的狀態檔沒有讀取時間_用量當讀不到_退回壓縮完才叫_舊的高用量擋不住也觸發不了() {
    // 已壓縮 1 次（第 2 輪、N=2）：舊版外掛寫著 95%，但那個數字可能是壓縮前的：不能因它觸發
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 1);
    write_status_legacy(&r, 95.0, NOW + 60_000);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(!file.exists() && r.env.told.lock().unwrap().is_empty(), "已壓縮 1 次 < N：舊版外掛的 95% 不算數，不叫");
    // 已壓縮 2 次：退回壓縮完才叫（和 #2705 之前的行為一樣）
    let r2 = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r2, 2);
    write_status_legacy(&r2, 10.0, NOW + 60_000);
    let file2 = r2.tmp.path().join(LEDGER_FILE);
    r2.ops.set_compact_store(file2.clone());
    r2.ops.compact_round(true, 2, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file2)["round"], json!(3), "已壓縮 2 次 ≥ N：叫，記第 3 輪");
}

#[tokio::test]
async fn _2705_狀態檔剛好被寫到一半_不當成讀不到用量_用量還低時不叫_寫完真的快滿才叫() {
    // 已壓縮 2 次（第 3 輪、N=2）。若一次讀不到就退回壓縮完才叫，會在 40% 時叫、記下「第 3 輪叫過」，真的到 95% 反而不再叫
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 2);
    write_status(&r, Some(40.0), NOW + 60_000);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(!file.exists(), "40%：不叫");
    // 外掛寫狀態檔寫到一半：只剩前半份 JSON
    let path = r.status.join("sid-220.json");
    let full = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, &full[..full.len() / 2]).unwrap();
    assert_eq!(scanned(&r).context, None, "半份 JSON 讀不出用量");
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(!file.exists() && r.env.told.lock().unwrap().is_empty(), "讀不到不等於讀不到用量：用量還低，不能叫");
    // 外掛寫完了，用量 95%：這一輪的「叫一次」還在，照叫
    write_status(&r, Some(95.0), NOW + 120_000);
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file)["round"], json!(3), "真的快滿時照叫");
}
