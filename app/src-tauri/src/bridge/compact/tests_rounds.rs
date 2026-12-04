//! #2705 用量讀數怎麼信：壓縮剛發生後狀態檔可能還是壓縮前的舊值（例如 92），不能讓新的一輪一開始就誤觸發；
//! 讀不到用量的視窗退回「壓縮完才叫」；90% 門檻和畫面端紅色橫幅同一個數字。
use super::gauge::Gauge;
use super::tests::handovers;
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const S1: &str = "sess-0001-aaaa";

/// 一個視窗：已壓縮 `count` 次、最近一筆壓縮標記在 `marker`、狀態檔寫在 `at`、用量 `pct`
fn win(count: u32, marker: u64, at: u64, pct: u8) -> Win {
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: Some(Ctx { pct, at }), last_compact_ms: marker }
}
/// 讀不到用量的視窗
fn blind(count: u32) -> Win {
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: None, last_compact_ms: 0 }
}
fn go(t: &mut Tracker, w: &Win, now: u64) -> Vec<Act> {
    t.step(&Input { wins: std::slice::from_ref(w), enabled: true, n: N, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual: &[], now })
}

// ---------- 壓縮剛過、舊的高用量不觸發 ----------

#[test]
fn _2705_壓縮剛過_狀態檔還是舊的九十二_不觸發_新讀數九十一才觸發() {
    let mut t = Tracker::default();
    // 第 1 輪：用量爬到 92（輪數沒到，不叫），最後看到的是 92
    assert!(go(&mut t, &win(0, 0, T0 + MIN, 88), T0 + MIN).is_empty());
    assert!(go(&mut t, &win(0, 0, T0 + 2 * MIN, 92), T0 + 2 * MIN).is_empty());
    // 第 1 次壓縮發生（T0＋5 分）。外掛的心跳在壓縮之後重寫了狀態檔（at 比壓縮新），但用量還是壓縮前的 92
    let compacted = T0 + 5 * MIN;
    for k in 1..=4 {
        let a = go(&mut t, &win(1, compacted, compacted + k * MIN, 92), compacted + k * MIN);
        assert!(a.is_empty(), "舊的 92% 不能讓第 2 輪一開始就叫：{a:?}");
    }
    assert_eq!(t.last_called(S1), 0);
    // 外掛重讀用量，新讀數 91：這才是真的快滿了
    let a = go(&mut t, &win(1, compacted, compacted + 8 * MIN, 91), compacted + 8 * MIN);
    assert_eq!(handovers(&a), 1, "新讀數 91% 才觸發：{a:?}");
    assert_eq!(t.last_called(S1), 2);
}

#[test]
fn _2705_讀數的寫入時間不比最近一筆壓縮新_高用量也不觸發_換成新時間才觸發() {
    let mut t = Tracker::default();
    let marker = T0 + 10 * MIN;
    // 狀態檔寫在壓縮之前（或剛好同一毫秒）：不管數字是多少，都是壓縮前的讀數
    for at in [marker - 5 * MIN, marker - 1, marker] {
        assert!(go(&mut t, &win(1, marker, at, 95), T0 + 12 * MIN).is_empty(), "at={at}");
    }
    assert_eq!(handovers(&go(&mut t, &win(1, marker, marker + 1, 95), T0 + 12 * MIN)), 1, "比壓縮晚了就算新讀數");
}

#[test]
fn _2705_壓縮後用量掉到九十以下_之後再爬回同一個數字也算新讀數() {
    let mut t = Tracker::default();
    let marker = T0 + 10 * MIN;
    assert!(go(&mut t, &win(0, 0, T0 + MIN, 93), T0 + MIN).is_empty());
    // 第 2 輪一開始：舊的 93（和上一輪最後看到的相同）→ 先不叫
    assert!(go(&mut t, &win(1, marker, marker + MIN, 93), marker + MIN).is_empty());
    // 外掛重讀：掉到 40，證明這一輪已經有新讀數；之後再爬回 93 就是真的快滿了
    assert!(go(&mut t, &win(1, marker, marker + 3 * MIN, 40), marker + 3 * MIN).is_empty());
    assert_eq!(handovers(&go(&mut t, &win(1, marker, marker + 30 * MIN, 93), marker + 30 * MIN)), 1);
}

#[test]
fn _2705_重開_asn_後沒有上一輪的值可比_只看讀數的時間() {
    // 記憶體裡的「上一輪最後看到的值」重開就沒了：剩下的只有時間那一層
    let marker = T0 + 10 * MIN;
    let mut fresh = Tracker::default();
    assert_eq!(handovers(&go(&mut fresh, &win(1, marker, marker + MIN, 92), marker + MIN)), 1, "讀數比壓縮新：信");
    let mut old = Tracker::default();
    assert!(go(&mut old, &win(1, marker, marker - MIN, 92), marker + MIN).is_empty(), "讀數比壓縮舊：不信");
}

#[test]
fn _2705_讀數太舊是這一輪先不叫_不退回壓縮完才叫() {
    // 已壓縮次數 ≥ N（count=2、N=2）：如果「讀數太舊」被當成「讀不到」，會立刻走壓縮完才叫；規則是等新讀數
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &win(1, T0 + 5 * MIN, T0 + 6 * MIN, 92), T0 + 6 * MIN)), 1, "第 2 輪 92% 新讀數：叫");
    t.finish(S1, false, T0 + 7 * MIN);
    let marker = T0 + 20 * MIN;
    let a = go(&mut t, &win(2, marker, marker - MIN, 92), marker + MIN);
    assert!(a.is_empty(), "第 3 輪讀數比壓縮舊：不叫，也不退回壓縮完才叫：{a:?}");
    assert_eq!(t.last_called(S1), 2);
}

#[test]
fn _2705_讀數單元_換輪後的狀態() {
    let mut s = Seen::default();
    let c = |pct, at| Some(Ctx { pct, at });
    assert_eq!(s.read(1, None, 0), Gauge::Missing);
    assert_eq!(s.read(1, c(92, 10), 0), Gauge::Pct(92), "第一次看到：沒有舊值可比");
    assert_eq!(s.read(2, c(92, 30), 20), Gauge::Stale, "換輪、和上一輪最後的值相同");
    assert_eq!(s.read(2, c(91, 31), 20), Gauge::Pct(91), "和上一輪最後的值不同");
    assert_eq!(s.read(2, c(92, 32), 20), Gauge::Pct(92), "這一輪已經有新讀數，之後都信");
    assert_eq!(s.read(2, c(95, 15), 20), Gauge::Stale, "時間比壓縮舊，永遠不信");
    assert_eq!(s.read(3, c(92, 50), 40), Gauge::Pct(92), "又換輪：上一輪最後看到 95（那筆太舊也記著），和 92 不同就算新");
}

// ---------- 讀不到用量：退回壓縮完才叫 ----------

#[test]
fn _2705_讀不到用量的視窗_壓縮完才叫_一輪一次() {
    let mut t = Tracker::default();
    assert!(go(&mut t, &blind(0), T0).is_empty());
    assert!(go(&mut t, &blind(1), T0 + MIN).is_empty(), "已壓縮 1 次 < N=2：不叫");
    let a = go(&mut t, &blind(2), T0 + 2 * MIN);
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 2, auto: true, pct5: Some(62) }], "已壓縮 2 次 ≥ N：叫");
    for k in 1..=3 {
        assert!(go(&mut t, &blind(2), T0 + (2 + k) * MIN).is_empty(), "同一輪不重複");
    }
    // 沒成功：這一輪不再叫；再壓縮進下一輪，每個已壓縮次數的值叫一次
    assert!(t.finish(S1, false, T0 + 10 * MIN).is_some());
    assert!(go(&mut t, &blind(2), T0 + 11 * MIN).is_empty());
    for count in 3..=5u32 {
        assert_eq!(handovers(&go(&mut t, &blind(count), T0 + u64::from(count) * 20 * MIN)), 1, "已壓縮 {count} 次：再叫一次");
        assert_eq!(t.last_called(S1), count + 1);
        assert!(t.finish(S1, false, T0 + u64::from(count) * 20 * MIN + MIN).is_some());
    }
}

#[test]
fn _2705_有用量讀數的視窗_沒壓縮完不退回舊做法() {
    // 有讀數：第 2 輪（count=1）用量 50% 不叫；沒讀數的視窗到 count=2 才叫
    let mut t = Tracker::default();
    assert!(go(&mut t, &win(1, T0 + 5 * MIN, T0 + 6 * MIN, 50), T0 + 6 * MIN).is_empty());
    assert!(go(&mut t, &win(2, T0 + 15 * MIN, T0 + 16 * MIN, 50), T0 + 16 * MIN).is_empty(), "有讀數就看用量：已壓縮 2 次但用量才 50%，不叫");
}

// ---------- 門檻和畫面端一致 ----------

#[test]
fn _2705_門檻和畫面端紅色橫幅同一個數字() {
    let js = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("ui").join("lib").join("account").join("context-usage.mjs");
    let text = std::fs::read_to_string(&js).expect("讀得到畫面端的用量門檻檔");
    let line = text.lines().find(|l| l.trim_start().starts_with("export const CONTEXT_WARN_PCT")).expect("畫面端有 CONTEXT_WARN_PCT");
    let value: String = line.split('=').nth(1).unwrap_or("").trim_start().chars().take_while(char::is_ascii_digit).collect();
    assert_eq!(value.parse::<u8>().ok(), Some(CONTEXT_CALL_PCT), "兩邊的 90 要一起改：{line}");
    assert_eq!(CONTEXT_CALL_PCT, 90);
}
