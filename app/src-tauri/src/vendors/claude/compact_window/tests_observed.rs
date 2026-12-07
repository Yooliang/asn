//! 觀測校準（#2835 B）：這個視窗的壓縮窗取 ASN 的窗與「最近一次自動壓縮的壓縮前 token 數＋緩衝」的小者。
//! 測試建置裡 `window_for` 固定回預設的 40 萬，所以 ASN 的窗在這裡都是 400000。
use super::observed::{calibrate, record, Seen, AUTO_COMPACT_BUFFER, KEEP};
use super::*;
use std::time::Instant;

/// 這張單最早查到的 13 次自動壓縮的壓縮前 token 數（取自真的對話紀錄的 compactMetadata.preTokens）
const REAL_PRE: [u64; 13] = [297_603, 368_774, 367_417, 367_353, 367_281, 367_307, 366_537, 371_723, 367_175, 368_150, 367_321, 367_843, 367_457];

#[test]
fn 校準_壓縮前_25_萬的視窗_窗是_28_3_萬不是_40_萬() {
    assert_eq!(calibrate(DEFAULT_WINDOW, Some(250_000)), 283_000);
    assert_eq!(AUTO_COMPACT_BUFFER, 33_000, "官方兩個例子的差，估計值");
}

#[test]
fn 校準_十三筆真實值_正常視窗幾乎不動_只有偏小的那一筆生效() {
    let want = [330_603, 400_000, 400_000, 400_000, 400_000, 400_000, 399_537, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000];
    let got: Vec<u64> = REAL_PRE.iter().map(|p| calibrate(DEFAULT_WINDOW, Some(*p))).collect();
    assert_eq!(got, want);
}

#[test]
fn 校準_沒有取樣就是原本的窗_比窗大不放大_太小夾到下限() {
    assert_eq!(calibrate(DEFAULT_WINDOW, None), DEFAULT_WINDOW, "沒壓縮過、只有手動、舊版標記：和沒有校準時一樣");
    assert_eq!(calibrate(DEFAULT_WINDOW, Some(967_000)), DEFAULT_WINDOW, "實際壓縮點比 ASN 的窗大：不放大，照 ASN 的窗叫");
    assert_eq!(calibrate(DEFAULT_WINDOW, Some(50_000)), MIN_WINDOW, "太小的值夾到官方下限，不被壞資料把窗壓得很小");
    assert_eq!(calibrate(DEFAULT_WINDOW, Some(u64::MAX)), DEFAULT_WINDOW, "加緩衝不溢位");
    assert_eq!(calibrate(200_000, Some(250_000)), 200_000, "模型本身的窗比較小時不放大");
}

#[test]
fn 校準後的百分比_用量_28_萬在偏小視窗上是_85_沒校準是_70() {
    // 實際壓縮點偏小的視窗（preTokens 297,603）：窗 330,603；用量 28 萬 → 85%，過 80% 叫點；沒校準的窗 40 萬 → 70%
    let w = calibrate(DEFAULT_WINDOW, Some(297_603));
    assert_eq!(percent_of(280_000.0, w).round(), 85.0);
    assert_eq!(percent_of(280_000.0, DEFAULT_WINDOW).round(), 70.0);
    assert_eq!(percent_of(250_000.0, w).round(), 76.0, "25 萬還沒到叫點");
}

#[test]
fn 登記簿_記下_更新_沒有取樣就清掉_太久沒更新的視窗被丟掉() {
    let t0 = Instant::now();
    let mut m = Seen::new();
    record(&mut m, "a", Some(250_000), t0);
    record(&mut m, "b", Some(367_000), t0);
    assert_eq!((m.get("a").map(|x| x.0), m.get("b").map(|x| x.0)), (Some(250_000), Some(367_000)));
    record(&mut m, "a", Some(260_000), t0);
    assert_eq!(m.get("a").map(|x| x.0), Some(260_000), "更新成最近一次");
    record(&mut m, "a", None, t0);
    assert!(!m.contains_key("a"), "沒有取樣（檔案換掉、只有手動）就清掉舊的");
    // 視窗已經關了：b 超過保留時間沒被巡檢更新，下一次記別的視窗時順便丟掉
    let later = t0 + KEEP + std::time::Duration::from_secs(1);
    record(&mut m, "c", Some(300_000), later);
    assert_eq!((m.contains_key("b"), m.contains_key("c")), (false, true));
    // 活著的視窗每一輪都被更新，不會被丟
    record(&mut m, "c", Some(300_000), later + KEEP / 2);
    record(&mut m, "d", Some(1), later + KEEP / 2 + KEEP / 2);
    assert!(m.contains_key("c") && m.contains_key("d"));
}

#[test]
fn 出口_window_of_依對話編號查_別的視窗與沒登記的視窗不受影響() {
    // 登記簿是全程式共用的：這裡的對話編號只有這支測試用，不會和別的測試撞
    let (a, b) = ("calib-unit-a", "calib-unit-b");
    assert_eq!(window_of(a, None), DEFAULT_WINDOW, "沒登記過");
    observe(a, Some(250_000));
    assert_eq!(window_of(a, None), 283_000);
    assert_eq!(window_of(b, None), DEFAULT_WINDOW, "別的視窗不受影響");
    observe(a, Some(367_457));
    assert_eq!(window_of(a, Some("claude-sonnet-5-5")), DEFAULT_WINDOW, "壓縮點回到 40 萬附近就回到 ASN 的窗");
    observe(a, None);
    assert_eq!(window_of(a, None), DEFAULT_WINDOW, "取樣清掉就回到 ASN 的窗");
}
