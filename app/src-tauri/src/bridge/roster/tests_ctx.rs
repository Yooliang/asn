//! 外掛狀態檔的上下文用量讀取時間 `ctxAt`（#2705）：壓縮自動交接靠它判斷用量是不是壓縮之後才讀的。
use super::*;

const NOW: u64 = 10_000_000_000;

fn put_status(d: &Path, sid: &str, v: Value) {
    std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
}

/// 新版外掛（plugins/claude-mod status.ts）寫出來的狀態檔完整形狀；`ctx_at` 給 None 就是舊版外掛（心跳只換 at，沒有這一欄）
fn plugin_doc(at: u64, ctx_at: Option<Value>) -> Value {
    let mut v = json!({"sessionId":"s1","state":"busy","detail":"","at":at,"turnId":"t1","plugin":"asn@0.3.2","model":"claude-opus-5-5","context":{"used":372000,"limit":1000000,"percent":37.2}});
    if let Some(c) = ctx_at {
        v["ctxAt"] = c;
    }
    v
}

#[test]
fn _2705_壓縮交接用的用量讀數_要有讀取時間才信_舊版外掛的檔當讀不到() {
    let d = tempfile::tempdir().unwrap();
    let at = NOW - 1000;
    // 新版外掛：用量與「那個用量是什麼時候讀的」一起給
    put_status(d.path(), "s1", plugin_doc(at, Some(json!(at - 30_000))));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), Some((93, at - 30_000)), "給讀取時間，不是檔案寫入時間");
    put_status(d.path(), "s1", plugin_doc(at, Some(json!(at))));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), Some((93, at)), "讀取時間等於寫入時間也行");
    // 舊版外掛：心跳只換 at、用量照舊，at 新不代表用量新讀，不能拿它當讀取時間
    put_status(d.path(), "s1", plugin_doc(at, None));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), None, "沒有 ctxAt");
    // 亂填的：比檔案寫入時間還晚（未來）、不是數字、負數
    for bad in [json!(at + 1), json!(u64::MAX), json!("昨天"), json!(-5), json!(null)] {
        put_status(d.path(), "s1", plugin_doc(at, Some(bad.clone())));
        assert_eq!(read_mod_context(d.path(), "s1", NOW), None, "ctxAt={bad}");
    }
    // 名單用的還是照舊：舊版外掛的檔，名單上照樣有用量百分比
    let mut ws = [Window::claude("T-甲", Some("idle".into()), "", 1, 0, Some("s1".into()))];
    put_status(d.path(), "s1", plugin_doc(at, None));
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].context_pct, Some(93), "名單的用量百分比不受影響");
}

#[test]
fn 內容用量百分比_2760_各引擎同一個算法_四捨五入夾在_100() {
    assert_eq!(usage_pct(262144, 1048576), Some(25));
    assert_eq!(usage_pct(1000, 200000), Some(1), "0.5% 四捨五入成 1%");
    assert_eq!(usage_pct(999, 200000), Some(0));
    assert_eq!(usage_pct(199, 400), Some(50), "49.75% 是 50 不是截尾的 49");
    assert_eq!(usage_pct(2, 3), Some(67));
    assert_eq!(usage_pct(0, 100), Some(0));
    assert_eq!(usage_pct(300, 100), Some(100));
    assert_eq!(usage_pct(u64::MAX, 1), Some(100));
    assert_eq!(usage_pct(10, 0), None);
}
