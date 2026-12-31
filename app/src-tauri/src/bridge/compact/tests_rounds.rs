//! #2705 用量讀數怎麼信：壓縮剛發生後狀態檔可能還是壓縮前的舊值（例如 92），不能讓新的一輪一開始就誤觸發；
//! 讀到過的視窗偶爾一次讀不到，不能當成「讀不到用量」就退回壓縮完才叫；從來讀不到用量的視窗退回「壓縮完才叫」；用量門檻（80%）和畫面端紅色橫幅同一個數字。
use super::gauge::{Gauge, GAP_MS};
use super::tests::handovers;
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const S1: &str = "sess-0001-aaaa";

/// 一個視窗：已壓縮 `count` 次、最近一筆壓縮標記在 `marker`、外掛讀那個用量的時間是 `at`（狀態檔的 ctxAt）、用量 `pct`
fn win(count: u32, marker: u64, at: u64, pct: u8) -> Win {
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: Some(Ctx { pct, at }), last_compact_ms: marker }
}
/// 從來讀不到用量的視窗
fn blind(count: u32) -> Win {
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: None, last_compact_ms: 0 }
}
/// 這一刻讀不到用量（狀態檔剛好寫到一半、剛好過期……）的視窗；最近一筆壓縮標記在 `marker`
fn dark(count: u32, marker: u64) -> Win {
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: None, last_compact_ms: marker }
}
fn go(t: &mut Tracker, w: &Win, now: u64) -> Vec<Act> {
    t.step(&Input { wins: std::slice::from_ref(w), enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual: &[], now })
}

// ---------- 壓縮剛過、舊的高用量不觸發 ----------

#[test]
fn _2705_壓縮剛過_外掛還沒重讀_讀數是壓縮前的九十二_不觸發_重讀後的新讀數才算() {
    let mut t = Tracker::default();
    // 第 1 輪：用量爬到 92（輪數沒到，不叫）
    assert!(go(&mut t, &win(0, 0, T0 + MIN, 88), T0 + MIN).is_empty());
    assert!(go(&mut t, &win(0, 0, T0 + 2 * MIN, 92), T0 + 2 * MIN).is_empty());
    // 第 1 次壓縮發生（T0＋5 分）。外掛還沒重讀：狀態檔裡的讀取時間在壓縮之前（或剛好同一毫秒），用量還是壓縮前的 92
    let compacted = T0 + 5 * MIN;
    for (k, at) in [(1, compacted - 20_000), (2, compacted - 1), (3, compacted)] {
        let a = go(&mut t, &win(1, compacted, at, 92), compacted + k * 10_000);
        assert!(a.is_empty(), "壓縮前讀的 92% 不能讓第 2 輪一開始就叫：{a:?}");
    }
    assert_eq!(t.last_called(S1), 0);
    // 外掛重讀用量：壓縮把用量降到 35，這一輪還不用叫
    assert!(go(&mut t, &win(1, compacted, compacted + 30_000, 35), compacted + MIN).is_empty());
    // 之後又長到 91：真的快滿了
    let a = go(&mut t, &win(1, compacted, compacted + 8 * MIN, 91), compacted + 8 * MIN);
    assert_eq!(handovers(&a), 1, "新讀數 91% 才觸發：{a:?}");
    assert_eq!(t.last_called(S1), 2);
}

#[test]
fn _2705_讀數的讀取時間不比最近一筆壓縮新_高用量也不觸發_換成新時間才觸發() {
    let mut t = Tracker::default();
    let marker = T0 + 10 * MIN;
    // 讀取時間在壓縮之前（或剛好同一毫秒）：不管數字是多少，都是壓縮前的讀數
    for at in [marker - 5 * MIN, marker - 1, marker] {
        assert!(go(&mut t, &win(1, marker, at, 95), T0 + 12 * MIN).is_empty(), "at={at}");
    }
    assert_eq!(handovers(&go(&mut t, &win(1, marker, marker + 1, 95), T0 + 12 * MIN)), 1, "比壓縮晚了就算新讀數");
}

#[test]
fn _2705_壓縮之後重讀到的讀數就信_數字和壓縮前最後看到的一樣也一樣() {
    // 以前要靠「和上一輪最後看到的值不同」才信，那只比上一次巡檢、重開 ASN 就沒了；現在外掛心跳會重讀並記讀取時間，只看時間
    let marker = T0 + 10 * MIN;
    let mut t = Tracker::default();
    assert!(go(&mut t, &win(0, 0, T0 + MIN, 93), T0 + MIN).is_empty(), "第 1 輪 93%：輪數沒到");
    assert_eq!(handovers(&go(&mut t, &win(1, marker, marker + 30_000, 93), marker + MIN)), 1, "壓縮之後重讀還是 93%：就是 93%，第 2 輪叫");
    // 重開 ASN（記憶體是空的）：一樣只看時間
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

// ---------- 讀到過的視窗偶爾讀不到：不當成「讀不到用量」 ----------

#[test]
fn _2705_讀到過的視窗_剛好有一次讀不到_不退回壓縮完才叫_用量還低時不叫_真的快滿才叫() {
    // 已壓縮 2 次（第 3 輪、N=2）：若這一刻讀不到就當成「讀不到用量」，會因為「已壓縮次數 ≥ N」在 40% 時就叫，還記下「第 3 輪叫過了」
    let marker = T0 + 20 * MIN;
    let mut t = Tracker::default();
    assert!(go(&mut t, &win(2, marker, marker + 30_000, 40), marker + MIN).is_empty(), "40%：不到");
    // 狀態檔剛好被外掛寫到一半（半份 JSON 讀不出來）：這一刻讀不到
    let a = go(&mut t, &dark(2, marker), marker + 2 * MIN);
    assert!(a.is_empty(), "讀不到不等於讀不到用量：用量還低，不能叫：{a:?}");
    assert_eq!(t.last_called(S1), 0, "沒有記下「這一輪叫過了」");
    // 下一次讀得到了：用量真的到了 93%，這一輪的「叫一次」還在
    let a = go(&mut t, &win(2, marker, marker + 3 * MIN, 93), marker + 3 * MIN);
    assert_eq!(handovers(&a), 1, "真的快滿時照叫：{a:?}");
    assert_eq!(t.last_called(S1), 3);
}

#[test]
fn _2705_讀到過的視窗連續讀不到滿十分鐘_才退回壓縮完才叫() {
    let marker = T0 + 20 * MIN;
    let mut t = Tracker::default();
    assert!(go(&mut t, &win(2, marker, marker + 30_000, 40), marker + MIN).is_empty());
    let gap_start = marker + 2 * MIN;
    assert!(go(&mut t, &dark(2, marker), gap_start).is_empty(), "第一次讀不到：從這一次起算");
    assert!(go(&mut t, &dark(2, marker), gap_start + GAP_MS - 1).is_empty(), "差 1 毫秒滿十分鐘：還不退回");
    let a = go(&mut t, &dark(2, marker), gap_start + GAP_MS);
    assert_eq!(handovers(&a), 1, "連續讀不到滿十分鐘：退回壓縮完才叫（已壓縮 2 次 ≥ N=2）：{a:?}");
    assert_eq!(t.last_called(S1), 3);
}

#[test]
fn _2705_中間讀到一次就重新算_兩段讀不到不會加在一起() {
    let marker = T0 + 20 * MIN;
    let mut t = Tracker::default();
    assert!(go(&mut t, &win(2, marker, marker + 30_000, 40), marker + MIN).is_empty());
    let first = marker + 2 * MIN;
    assert!(go(&mut t, &dark(2, marker), first).is_empty());
    assert!(go(&mut t, &dark(2, marker), first + 9 * MIN).is_empty(), "9 分鐘：還沒滿");
    // 讀到一次（用量 50%，還不到）：計時歸零
    assert!(go(&mut t, &win(2, marker, first + 9 * MIN + 30_000, 50), first + 9 * MIN + 30_000).is_empty());
    let second = first + 10 * MIN;
    assert!(go(&mut t, &dark(2, marker), second).is_empty());
    assert!(go(&mut t, &dark(2, marker), second + 9 * MIN).is_empty(), "第二段讀不到才 9 分鐘：兩段不加總");
    assert_eq!(t.last_called(S1), 0);
}

#[test]
fn _2705_讀數單元_讀到過沒有_連續讀不到多久() {
    let c = |pct, at| Some(Ctx { pct, at });
    let mut s = Seen::default();
    assert_eq!(s.read(1_000, None, 0), Gauge::Missing, "從來沒讀到過（沒外掛、舊版外掛）：直接退回");
    assert_eq!(s.read(2_000, None, 0), Gauge::Missing);
    assert_eq!(s.read(3_000, c(92, 2_500), 0), Gauge::Pct(92));
    assert_eq!(s.read(4_000, None, 0), Gauge::Stale, "讀到過、剛讀不到：先不叫");
    assert_eq!(s.read(4_000 + GAP_MS - 1, None, 0), Gauge::Stale);
    assert_eq!(s.read(4_000 + GAP_MS, None, 0), Gauge::Missing, "滿十分鐘");
    assert_eq!(s.read(4_000 + GAP_MS + 1, None, 0), Gauge::Missing, "之後讀得到之前一直是");
    assert_eq!(s.read(5_000 + GAP_MS, c(50, 5_000 + GAP_MS - 10), 0), Gauge::Pct(50), "讀得到就信，不用等什麼");
    assert_eq!(s.read(6_000 + GAP_MS, None, 0), Gauge::Stale, "再讀不到：從這一次重新算");
    assert_eq!(s.read(7_000 + GAP_MS, c(95, 15), 20), Gauge::Stale, "讀取時間比壓縮舊：不信");
    assert_eq!(s.read(8_000 + GAP_MS, c(92, 30), 20), Gauge::Pct(92), "換成壓縮之後讀的：信，不看上一個數字是多少");
}

// ---------- 交接動作帶出觸發當下的用量（請夥伴交接的文字要說現況）----------

#[test]
fn _2705_手動交接帶出可信的用量_壓縮前的舊值不說() {
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    let manual = |t: &mut Tracker, w: &Win, now| t.step(&Input { wins: std::slice::from_ref(w), enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Unknown, manual: &man, now });
    let compacted = T0 + 5 * MIN;
    // 壓縮之後重讀過的新讀數 40%：照說
    let a = manual(&mut t, &win(1, compacted, compacted + 30_000, 40), compacted + MIN);
    assert!(matches!(a.as_slice(), [Act::Handover { auto: false, ctx_pct: Some(40), count: 1, .. }]), "{a:?}");
    // 讀取時間不比壓縮新（還是壓縮前的 92）：不能當現況說
    let mut t2 = Tracker::default();
    let a = manual(&mut t2, &win(1, compacted, compacted - 1, 92), compacted + MIN);
    assert!(matches!(a.as_slice(), [Act::Handover { auto: false, ctx_pct: None, count: 1, .. }]), "{a:?}");
    // 讀不到用量：沒有百分比
    let mut t3 = Tracker::default();
    let a = manual(&mut t3, &dark(1, compacted), compacted + MIN);
    assert!(matches!(a.as_slice(), [Act::Handover { auto: false, ctx_pct: None, .. }]), "{a:?}");
}

// ---------- 從來讀不到用量：退回壓縮完才叫 ----------

#[test]
fn _2705_讀不到用量的視窗_壓縮完才叫_一輪一次() {
    let mut t = Tracker::default();
    assert!(go(&mut t, &blind(0), T0).is_empty());
    assert!(go(&mut t, &blind(1), T0 + MIN).is_empty(), "已壓縮 1 次 < N=2：不叫");
    let a = go(&mut t, &blind(2), T0 + 2 * MIN);
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 2, auto: true, pct5: Some(62), ctx_pct: None }], "已壓縮 2 次 ≥ N：叫（讀不到用量，沒有百分比可說）");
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
    assert_eq!(value.parse::<u8>().ok(), Some(CONTEXT_CALL_PCT), "兩邊的門檻要一起改：{line}");
    assert_eq!(CONTEXT_CALL_PCT, 80);
}

#[test]
fn _8809_時間往回調_讀不到用量的照樣十分鐘就改看壓縮次數() {
    let mut s = Seen::default();
    let back = T0 - 8 * 60 * MIN;
    s.read(T0, Some(Ctx { pct: 92, at: T0 }), 0);
    assert_eq!(s.read(T0, None, 0), Gauge::Stale);
    assert_eq!(s.read(back, None, 0), Gauge::Stale);
    assert_eq!(s.read(back + GAP_MS - 1, None, 0), Gauge::Stale);
    assert_eq!(s.read(back + GAP_MS, None, 0), Gauge::Missing);
}
