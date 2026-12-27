//! #2705 壓縮自動交接的觸發規則（狀態機，純邏輯）：輪數 ≥ N 而且用量 ≥ 80%（`CONTEXT_CALL_PCT`）才叫，每一輪只叫一次，叫了沒成功下一輪到門檻再叫。
//! 輪＝已壓縮次數＋1。起因：以前壓縮到 N 次「之後」才叫，視窗已經因壓縮丟了細節、交接檔更少；失敗後又要等一堆條件才再試。
//! 用量讀數是壓縮前的舊值怎麼擋見 tests_rounds.rs，存檔與重開見 tests_ledger.rs。
use super::tests::handovers;
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const S1: &str = "sess-0001-aaaa";

/// 已壓縮 `count` 次、用量 `pct`%、狀態檔剛寫的視窗（讀數永遠比最近一筆壓縮標記新：壓縮標記在 T0＋10 分鐘×次數，狀態檔寫在它之後 30 秒）
pub(super) fn win(count: u32, pct: u8) -> Win {
    let marker = if count == 0 { 0 } else { T0 + u64::from(count) * 10 * MIN };
    Win { sid: S1.into(), name: "小悠".into(), count, custom_config: false, context: Some(Ctx { pct, at: marker + 30_000 }), last_compact_ms: marker, own_quota: None }
}
fn ok_quota() -> Quota {
    Quota::Known { five: 62.0, week: 55.0 }
}
fn step(t: &mut Tracker, w: &Win, enabled: bool, q: &Quota, manual: &[String], now: u64) -> Vec<Act> {
    t.step(&Input { wins: std::slice::from_ref(w), enabled, n: N, quota_used_pct: 80, quota: q, manual, now })
}
fn go(t: &mut Tracker, w: &Win, now: u64) -> Vec<Act> {
    step(t, w, true, &ok_quota(), &[], now)
}
fn kind_of(m: &Option<Act>) -> Option<&MailKind> {
    match m {
        Some(Act::Mail { kind, .. }) => Some(kind),
        _ => None,
    }
}

// ---------- 什麼時候叫 ----------

#[test]
fn _2705_第一輪到門檻不叫_輪數還沒到設定的次數() {
    let mut t = Tracker::default();
    for pct in [CONTEXT_CALL_PCT, 95, 100] {
        assert!(go(&mut t, &win(0, pct), T0).is_empty(), "N=2：第 1 輪到 {pct}% 不叫");
    }
    assert_eq!(t.view()[S1].state, "count");
    assert_eq!(t.last_called(S1), 0);
}

#[test]
fn _2705_第二輪到門檻就叫_不用等到第三輪_也不用等第二次壓縮() {
    let mut t = Tracker::default();
    // 第 2 輪＝只壓縮過 1 次
    assert!(go(&mut t, &win(1, CONTEXT_CALL_PCT - 1), T0).is_empty(), "差一個百分點還不到");
    let a = go(&mut t, &win(1, CONTEXT_CALL_PCT), T0 + MIN);
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 1, auto: true, pct5: Some(62), ctx_pct: Some(CONTEXT_CALL_PCT) }], "剛好到門檻就叫（大於等於），帶出觸發當下的用量：{a:?}");
    assert_eq!(t.last_called(S1), 2);
    assert_eq!(t.view()[S1].state, "handing");
}

#[test]
fn _2705_設定的次數不同_輪數門檻跟著變() {
    for n in [3u32, 5, 10] {
        let mut t = Tracker::default();
        for count in 0..n - 1 {
            // 第 count+1 輪（< n）：用量再滿都不叫
            let a = t.step(&Input { wins: &[win(count, 99)], enabled: true, n, quota_used_pct: 80, quota: &ok_quota(), manual: &[], now: T0 });
            assert!(a.is_empty(), "N={n}：第 {} 輪不叫", count + 1);
        }
        let a = t.step(&Input { wins: &[win(n - 1, 95)], enabled: true, n, quota_used_pct: 80, quota: &ok_quota(), manual: &[], now: T0 });
        assert_eq!(handovers(&a), 1, "N={n}：第 {n} 輪到門檻就叫");
    }
}

#[test]
fn _2705_輪數夠了但用量不到門檻不叫() {
    let mut t = Tracker::default();
    for (count, pct) in [(1, 50), (1, CONTEXT_CALL_PCT - 1), (4, 10), (7, CONTEXT_CALL_PCT - 1)] {
        assert!(go(&mut t, &win(count, pct), T0).is_empty(), "第 {} 輪 {pct}%：不叫", count + 1);
    }
    assert_eq!(t.last_called(S1), 0);
}

// ---------- 每一輪只叫一次 ----------

#[test]
fn _2705_同一輪只叫一次_連續多個三十秒巡檢不重複() {
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &win(1, 91), T0)), 1);
    // 交接做著的時候：用量再高也不重複叫
    for k in 1..=3 {
        assert!(go(&mut t, &win(1, 99), T0 + k * 30_000).is_empty(), "交接中不重複叫");
    }
    // 做完（沒成功）之後同一輪也不再叫，一輪一封失敗信
    let m = t.finish(S1, false, T0 + 3 * MIN);
    assert_eq!(kind_of(&m), Some(&MailKind::FailedRetry));
    for k in 1..=5 {
        assert!(go(&mut t, &win(1, 95 + (k % 4) as u8), T0 + 4 * MIN + k * 30_000).is_empty(), "同一輪不再叫，也不再寄信");
    }
    assert_eq!(t.last_called(S1), 2);
    assert_eq!(t.view()[S1].state, "remind", "失敗後畫面維持請交接");
}

#[test]
fn _2705_叫了沒成功_同輪不再叫_進下一輪到門檻再叫_第四五六輪同理() {
    let mut t = Tracker::default();
    let mut now = T0;
    for round in 2..=6u32 {
        let count = round - 1;
        // 壓縮之後用量掉下來：低於門檻不叫
        assert!(go(&mut t, &win(count, 30), now).is_empty(), "第 {round} 輪剛開始用量低：不叫");
        now += 5 * MIN;
        // 爬到門檻：叫（這一輪的第一次）
        let a = go(&mut t, &win(count, 91), now);
        assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count, auto: true, pct5: Some(62), ctx_pct: Some(91) }], "第 {round} 輪到門檻就叫：{a:?}");
        assert_eq!(t.last_called(S1), round);
        // 沒成功（舊視窗忙、沒寫完交接檔）：每一輪寄一封失敗信
        now += 180 * MIN;
        let m = t.finish(S1, false, now);
        assert_eq!(kind_of(&m), Some(&MailKind::FailedRetry), "第 {round} 輪：叫了沒成功就寄一封：{m:?}");
        // 同一輪不再叫
        assert!(go(&mut t, &win(count, 97), now + MIN).is_empty(), "第 {round} 輪已經叫過，同輪不再叫");
        now += 10 * MIN;
    }
}

#[test]
fn _2705_叫了沒接手_視窗忙到又壓縮進下一輪_下一輪到門檻再叫一次() {
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &win(1, 92), T0)), 1);
    // 交接還在等的時候，視窗自己又壓縮了（進第 3 輪）：交接中不動它
    assert!(go(&mut t, &win(2, 30), T0 + 20 * MIN).is_empty());
    assert!(t.finish(S1, false, T0 + 180 * MIN).is_some());
    // 失敗收尾之後，第 3 輪用量還低：不叫；到門檻才叫
    assert!(go(&mut t, &win(2, 60), T0 + 181 * MIN).is_empty());
    assert_eq!(handovers(&go(&mut t, &win(2, 91), T0 + 190 * MIN)), 1);
    assert_eq!(t.last_called(S1), 3);
}

#[test]
fn _2705_失敗信一輪一封_信裡帶設定的次數_不是實際壓縮的次數() {
    let mut t = Tracker::default();
    let wins = [win(15, 93)];
    let a = t.step(&Input { wins: &wins, enabled: true, n: 2, quota_used_pct: 80, quota: &ok_quota(), manual: &[], now: T0 });
    assert_eq!(handovers(&a), 1);
    let m = t.finish(S1, false, T0 + 180 * MIN);
    assert!(matches!(m, Some(Act::Mail { count: 15, n: 2, kind: MailKind::FailedRetry, .. })), "{m:?}");
    // 提醒的信與成功的信也一樣
    let mut u = Tracker::default();
    let a = u.step(&Input { wins: &wins, enabled: true, n: 2, quota_used_pct: 80, quota: &Quota::Unknown, manual: &[], now: T0 });
    assert!(matches!(&a[..], [Act::Mail { count: 15, n: 2, .. }, Act::Hold { count: 15, .. }]), "{a:?}");
    let mut v = Tracker::default();
    v.step(&Input { wins: &wins, enabled: true, n: 2, quota_used_pct: 80, quota: &ok_quota(), manual: &[], now: T0 });
    assert!(matches!(v.finish(S1, true, T0 + MIN), Some(Act::Mail { count: 15, n: 2, kind: MailKind::Auto { .. }, .. })));
}

// ---------- 額度：只提醒不消耗該輪 ----------

#[test]
fn _2705_額度不夠只提醒_不消耗該輪_額度回來同一輪還能叫() {
    let mut t = Tracker::default();
    let low = Quota::Known { five: 8.0, week: 90.0 };
    let a = step(&mut t, &win(1, 92), true, &low, &[], T0);
    assert!(matches!(&a[..], [Act::Mail { kind: MailKind::Remind(Why::Quota { which: "5 小時", pct: 8, limit: 80 }), .. }, Act::Hold { why: Why::Quota { .. }, .. }]), "{a:?}");
    assert_eq!(t.last_called(S1), 0, "只提醒不算叫過");
    assert!(step(&mut t, &win(1, 93), true, &low, &[], T0 + MIN).is_empty(), "同一個視窗不重複寄提醒");
    // 額度回來：同一輪（第 2 輪）還能叫
    let a = step(&mut t, &win(1, 94), true, &ok_quota(), &[], T0 + 2 * MIN);
    assert_eq!(handovers(&a), 1, "額度回來，同一輪照叫：{a:?}");
    assert_eq!(t.last_called(S1), 2);
}

#[test]
fn _2705_設定沒勾與額度讀不到也只提醒_不消耗該輪() {
    for (enabled, q, want) in [(false, ok_quota(), Why::Off), (true, Quota::Unknown, Why::Unknown)] {
        let mut t = Tracker::default();
        let a = step(&mut t, &win(1, 95), enabled, &q, &[], T0);
        assert!(matches!(&a[..], [Act::Mail { kind: MailKind::Remind(w), .. }, ..] if *w == want), "{a:?}");
        assert_eq!(t.last_called(S1), 0);
        assert_eq!(handovers(&step(&mut t, &win(1, 96), true, &ok_quota(), &[], T0 + MIN)), 1, "之後條件齊了照叫");
    }
}

#[test]
fn _2705_先寄過額度提醒_之後自動交接失敗_失敗信照寄() {
    let mut t = Tracker::default();
    let a = step(&mut t, &win(1, 95), true, &Quota::Unknown, &[], T0);
    assert!(matches!(&a[..], [Act::Mail { kind: MailKind::Remind(Why::Unknown), .. }, Act::Hold { why: Why::Unknown, .. }]), "{a:?}");
    assert_eq!(handovers(&go(&mut t, &win(1, 95), T0 + MIN)), 1);
    let m = t.finish(S1, false, T0 + 2 * MIN);
    assert_eq!(kind_of(&m), Some(&MailKind::FailedRetry), "以前因為額度提醒寄過一封，失敗就一封都不寄：{m:?}");
}

// ---------- 提醒跟著條件走：條件沒了就清掉，信一輪一封 ----------

fn low_quota() -> Quota {
    Quota::Known { five: 8.0, week: 90.0 }
}
fn phase_of(t: &Tracker) -> Phase {
    t.sess.get(S1).expect("視窗在名單上").phase.clone()
}
pub(super) fn mails(a: &[Act]) -> usize {
    a.iter().filter(|x| matches!(x, Act::Mail { .. })).count()
}

#[test]
fn _2705_額度提醒跟著條件走_用量掉下來或進了下一輪就清掉_不會一直停在請交接() {
    let mut t = Tracker::default();
    let a = step(&mut t, &win(1, 92), true, &low_quota(), &[], T0);
    assert_eq!(mails(&a), 1, "第 2 輪到門檻、額度不夠：提醒一封");
    assert_eq!(phase_of(&t), Phase::Remind(Why::Quota { which: "5 小時", pct: 8, limit: 80 }));
    assert_eq!(t.view()[S1].state, "remind");
    // 視窗壓縮進第 3 輪、用量掉到 30%：沒有什麼要交接的了，畫面上的「請交接」要消失（以前會一直停著）
    assert!(step(&mut t, &win(2, 30), true, &low_quota(), &[], T0 + 20 * MIN).is_empty());
    assert_eq!(phase_of(&t), Phase::Counting);
    assert_eq!(t.view()[S1].state, "count", "條件沒了，提醒跟著清掉");
    assert_eq!(t.last_called(S1), 0, "提醒從頭到尾沒有消耗任何一輪");
}

#[test]
fn _2705_讀不到額度與設定沒勾的提醒_一樣跟著條件清掉() {
    for (enabled, q, want) in [(false, ok_quota(), Why::Off), (true, Quota::Unknown, Why::Unknown)] {
        let mut t = Tracker::default();
        assert_eq!(mails(&step(&mut t, &win(1, 95), enabled, &q, &[], T0)), 1);
        assert_eq!(phase_of(&t), Phase::Remind(want.clone()));
        // 同一輪用量掉到門檻以下（例如換了新讀數）：不用提醒了
        step(&mut t, &win(1, 60), enabled, &q, &[], T0 + MIN);
        assert_eq!(phase_of(&t), Phase::Counting, "{want:?}：條件沒了就清掉");
    }
}

#[test]
fn _2705_提醒的原因跟著現況換_設定改了或額度回來_不用等到下一輪() {
    let mut t = Tracker::default();
    assert_eq!(mails(&step(&mut t, &win(1, 95), false, &ok_quota(), &[], T0)), 1);
    assert_eq!(phase_of(&t), Phase::Remind(Why::Off));
    // 設定改成勾選、額度不夠：原因換成額度（同一輪，不再寄第二封）
    let a = step(&mut t, &win(1, 95), true, &low_quota(), &[], T0 + MIN);
    assert_eq!(mails(&a), 0, "同一輪不再寄：{a:?}");
    assert_eq!(phase_of(&t), Phase::Remind(Why::Quota { which: "5 小時", pct: 8, limit: 80 }));
    // 額度回來：照叫，提醒變成交接中
    assert_eq!(handovers(&go(&mut t, &win(1, 95), T0 + 2 * MIN)), 1);
    assert_eq!(phase_of(&t), Phase::Handing);
}

#[test]
fn _2705_提醒信一輪一封_進了下一輪再到門檻還不夠額度_再提醒一次() {
    let mut t = Tracker::default();
    let mut sent = 0;
    // 第 2 輪：連續好幾次巡檢都到門檻、額度都不夠：只寄一封
    for k in 0..4 {
        sent += mails(&step(&mut t, &win(1, 92 + (k % 3) as u8), true, &low_quota(), &[], T0 + k * 30_000));
    }
    assert_eq!(sent, 1, "同一輪只寄一封");
    // 壓縮進第 3 輪：用量先掉下來，不寄
    assert!(step(&mut t, &win(2, 30), true, &low_quota(), &[], T0 + 30 * MIN).is_empty());
    // 第 3 輪又到門檻、額度還是不夠：這一輪再提醒一次（以前整個視窗只寄過一次，之後都靜默）
    let a = step(&mut t, &win(2, 93), true, &low_quota(), &[], T0 + 40 * MIN);
    assert_eq!(mails(&a), 1, "新的一輪、新的提醒：{a:?}");
    assert!(matches!(&a[..], [Act::Mail { kind: MailKind::Remind(Why::Quota { .. }), count: 2, n: 2, .. }]), "{a:?}");
    for k in 1..4 {
        assert!(step(&mut t, &win(2, 94), true, &low_quota(), &[], T0 + 40 * MIN + k * 30_000).is_empty(), "第 3 輪不再寄");
    }
    assert_eq!(t.last_called(S1), 0, "提醒不耗掉任何一輪");
}

#[test]
fn _2705_以前叫過沒成功_提醒清掉之後仍是請交接() {
    let mut t = Tracker::default();
    go(&mut t, &win(1, 91), T0);
    assert!(t.finish(S1, false, T0 + 3 * MIN).is_some(), "第 2 輪叫了沒成功");
    // 第 3 輪到門檻但額度不夠：換成額度提醒
    assert_eq!(mails(&step(&mut t, &win(2, 93), true, &low_quota(), &[], T0 + 30 * MIN)), 1);
    assert_eq!(phase_of(&t), Phase::Remind(Why::Quota { which: "5 小時", pct: 8, limit: 80 }));
    // 用量掉下來：額度提醒清掉，但第 2 輪那次沒成功的交接還沒人處理，畫面維持請交接
    step(&mut t, &win(2, 40), true, &low_quota(), &[], T0 + 31 * MIN);
    assert_eq!(phase_of(&t), Phase::Remind(Why::Failed));
}

// ---------- 手動交接 ----------

#[test]
fn _2705_手動交接失敗不耗掉該輪的叫一次() {
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    // 第 2 輪、用量才 50%，人按了「交接」：不查額度、不管用量
    let a = step(&mut t, &win(1, 50), true, &ok_quota(), &man, T0);
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 1, auto: false, pct5: None, ctx_pct: Some(50) }]);
    assert_eq!(t.finish(S1, false, T0 + MIN), None, "手動失敗不寄信");
    assert_eq!(t.last_called(S1), 0, "沒有耗掉這一輪的叫一次");
    assert_eq!(t.view()[S1].state, "count", "回到按「交接」之前的樣子");
    // 用量爬到門檻：自動照叫，而且是這一輪的第一次
    assert_eq!(handovers(&go(&mut t, &win(1, 91), T0 + 5 * MIN)), 1);
    assert_eq!(t.last_called(S1), 2);
}

#[test]
fn _2705_自動失敗過再手動失敗_該輪仍算叫過_畫面仍是請交接() {
    let mut t = Tracker::default();
    go(&mut t, &win(1, 91), T0);
    t.finish(S1, false, T0 + MIN);
    let man = [S1.to_string()];
    step(&mut t, &win(1, 91), true, &ok_quota(), &man, T0 + 2 * MIN);
    assert_eq!(t.finish(S1, false, T0 + 3 * MIN), None);
    assert_eq!(t.last_called(S1), 2, "手動不動自動的紀錄");
    assert_eq!(t.view()[S1].state, "remind");
    assert!(go(&mut t, &win(1, 99), T0 + 4 * MIN).is_empty(), "同一輪不因為手動失敗就再叫");
}

#[test]
fn _2705_手動交接成功後舊視窗閃回名單也不再觸發() {
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    step(&mut t, &win(3, 20), true, &ok_quota(), &man, T0);
    assert_eq!(t.finish(S1, true, T0 + MIN), None, "手動交接不寄信");
    assert!(go(&mut t, &win(3, 99), T0 + 10 * MIN).is_empty(), "舊視窗又出現，不觸發");
    assert!(!t.view().contains_key(S1));
}
