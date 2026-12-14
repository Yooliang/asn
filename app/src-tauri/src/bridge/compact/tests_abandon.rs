//! #2705 交接作罷（狀態機，純邏輯）：等前任寫交接時它又被壓縮、交接檔還沒寫出來，這一次先不交接。
//! 不算失敗（不寄信）、「叫過這一輪」的紀錄留著（同一輪不會再叫）、狀態放開，下一輪到門檻（80%）照常再叫。
//! 誰來判斷「又被壓縮了」與等待迴圈怎麼收手，在執行端的測試（`partner_ops/tests/compact/abandon.rs`）。
use super::tests::handovers;
use super::tests_retry::win; // 已壓縮 count 次、用量 pct%、狀態檔剛寫的視窗（讀數永遠比最近一筆壓縮標記新）
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const S1: &str = "sess-0001-aaaa";

fn step(t: &mut Tracker, w: &Win, manual: &[String], now: u64) -> Vec<Act> {
    t.step(&Input { wins: std::slice::from_ref(w), enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual, now })
}

fn state(t: &Tracker) -> &'static str {
    t.view()[S1].state
}

#[test]
fn _2705_自動交接作罷_狀態放開_紀錄留著_同一輪不再叫_進下一輪到九十照叫() {
    let mut t = Tracker::default();
    assert_eq!(handovers(&step(&mut t, &win(1, 95), &[], T0)), 1, "第 2 輪到 90%：叫");
    assert_eq!(state(&t), "handing");
    // 等前任寫交接的時候它又被壓縮了（巡檢更新次數，交接中的視窗不判斷），交接檔沒寫出來：作罷
    assert!(step(&mut t, &win(2, 30), &[], T0 + MIN).is_empty(), "交接中不再叫");
    t.abandon(S1);
    assert_eq!(state(&t), "remind", "放開了：回到『請交接』（叫過的視窗平常的樣子），不再是交接中");
    assert_eq!(t.last_called(S1), 2, "第 2 輪叫過的紀錄留著");
    // 同一輪（第 2 輪）就算用量又到 90% 也不再叫
    assert!(step(&mut t, &win(1, 95), &[], T0 + 2 * MIN).is_empty(), "同一輪不再叫：作罷不等於這一輪沒叫過");
    assert_eq!(t.last_called(S1), 2);
    // 進了第 3 輪：用量還低不叫，到 90% 就照常再叫一次
    assert!(step(&mut t, &win(2, 30), &[], T0 + 3 * MIN).is_empty());
    let a = step(&mut t, &win(2, 95), &[], T0 + 4 * MIN);
    assert_eq!(handovers(&a), 1, "第 3 輪到 90%：再叫：{a:?}");
    assert_eq!(t.last_called(S1), 3);
}

#[test]
fn _2705_自動交接作罷_不寄任何信() {
    // 作罷不經過 finish、也不產生任何動作：失敗信（每一輪最多一封）只在真的沒做成時才寄
    let mut t = Tracker::default();
    step(&mut t, &win(1, 95), &[], T0);
    t.abandon(S1);
    for k in 1..5u8 {
        let a = step(&mut t, &win(2, 30 + k), &[], T0 + u64::from(k) * MIN);
        assert!(a.is_empty(), "作罷之後沒有任何信或動作：{a:?}");
    }
}

#[test]
fn _2705_手動交接作罷_不耗掉該輪_回到只顯示次數() {
    let mut t = Tracker::default();
    let a = step(&mut t, &win(1, 40), &[S1.to_string()], T0);
    assert_eq!(handovers(&a), 1, "本人按了交接");
    assert_eq!(state(&t), "handing");
    t.abandon(S1);
    assert_eq!(state(&t), "count", "手動的沒有叫過的紀錄：回到只顯示次數");
    assert_eq!(t.last_called(S1), 0, "手動交接不佔該輪的『叫一次』");
}

#[test]
fn _2705_作罷只放開交接中的視窗_別的狀態與不認得的視窗不動() {
    let mut t = Tracker::default();
    t.abandon("sess-none-0000"); // 不認得的視窗：什麼都不會發生
    assert!(t.view().is_empty());
    // 提醒中的視窗（額度不夠）不是交接中，作罷不碰它
    let low = Quota::Known { five: 8.0, week: 55.0 };
    t.step(&Input { wins: &[win(1, 95)], enabled: true, n: N, quota_used_pct: 80, quota: &low, manual: &[], now: T0 });
    assert_eq!(state(&t), "remind");
    t.abandon(S1);
    assert_eq!(state(&t), "remind");
    assert_eq!(t.last_called(S1), 0);
}
