//! #2705 自動交接失敗後的再試：狀態機（純邏輯）與「試過幾次」存檔。
//! 起因：兩個視窗第 2 次壓縮時開始自動交接，舊視窗當時在忙、3 小時沒寫完交接檔，失敗後「已試過」只記在記憶體、
//! 狀態機之後永遠不再試，視窗一路壓縮到十幾次沒人再叫它交接；重開橋才又觸發。
use super::*;
use serde_json::json;
use std::path::PathBuf;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 3;
const S1: &str = "sess-0001-aaaa";
const S2: &str = "sess-0002-bbbb";

fn win(sid: &str, count: u32, idle: bool) -> Win {
    Win { sid: sid.into(), name: "小悠".into(), count, custom_config: false, idle }
}
fn ok_quota() -> Quota {
    Quota::Known { five: 62.0, week: 55.0 }
}
fn go(t: &mut Tracker, wins: &[Win], now: u64) -> Vec<Act> {
    t.step(&Input { wins, enabled: true, n: N, quota: &ok_quota(), manual: &[], now })
}
fn handovers(a: &[Act]) -> usize {
    a.iter().filter(|x| matches!(x, Act::Handover { .. })).count()
}
fn kind_of(m: &Option<Act>) -> Option<&MailKind> {
    match m {
        Some(Act::Mail { kind, .. }) => Some(kind),
        _ => None,
    }
}
/// 重開 ASN：只剩硬碟上的紀錄
fn reopen(file: &PathBuf) -> Tracker {
    Tracker::with_ledger(Ledger::load(file).0)
}
fn save(t: &mut Tracker, file: &PathBuf) {
    if t.ledger_dirty() {
        t.save_ledger(file).unwrap();
    }
}

// ---------- 失敗後什麼時候再試 ----------

#[test]
fn _2705_失敗後要又多壓縮一次才再試_次數沒變就不試() {
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, true)], T0)), 1, "第 1 次照舊：到次數就試");
    t.finish(S1, false, T0 + 5 * MIN);
    // 兩小時後、視窗閒著、離上次也夠久，但還是同樣的次數：不試
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, true)], T0 + 120 * MIN)), 0);
    assert_eq!(t.view()[S1].state, "remind", "畫面維持請交接");
    // 又壓縮了一次：試
    let a = go(&mut t, &[win(S1, 4, true)], T0 + 120 * MIN);
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 4, auto: true, pct5: Some(62) }]);
    assert_eq!(t.tries(S1), 2);
}

#[test]
fn _2705_離上次開始試不到三十分鐘不試_滿了才試() {
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 3, true)], T0);
    t.finish(S1, false, T0 + MIN);
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], T0 + RETRY_GAP_MS - 1)), 0, "差 1 毫秒");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], T0 + RETRY_GAP_MS)), 1, "剛好 30 分鐘");
}

#[test]
fn _2705_視窗忙碌不試_閒置才試() {
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 3, true)], T0);
    t.finish(S1, false, T0 + MIN);
    let later = T0 + 90 * MIN;
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, false)], later)), 0, "忙著：不試（舊視窗忙就寫不出交接檔）");
    assert_eq!(t.view()[S1].state, "remind");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], later + 30_000)), 1, "閒下來才試");
}

#[test]
fn _2705_第一次不要求閒置() {
    // 第 1 次維持原狀：到次數、額度夠就交接，視窗忙不忙都一樣
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, false)], T0)), 1);
}

#[test]
fn _2705_沒有次數上限_第一次與第三次失敗寄信_其餘只留記錄_條件成立就一直再試() {
    let mut t = Tracker::default();
    let mut now = T0;
    // 試 8 次（遠超過第 AGAIN_NOTICE_AT 次）：每一次條件都成立，每一次都要真的再試
    for round in 1..=8u32 {
        let a = go(&mut t, &[win(S1, 2 + round, true)], now);
        assert_eq!(handovers(&a), 1, "第 {round} 次要試（沒有次數上限）：{a:?}");
        now += 180 * MIN; // 等了 3 小時還是沒寫完
        let m = t.finish(S1, false, now);
        // 第 1 次寄「會再試」、第 AGAIN_NOTICE_AT 次寄「試了幾次都沒成功、還會繼續試」，其餘（第 2 次、第 4 次起）只寫 log、不寄信
        let want = match round {
            1 => Some(&MailKind::FailedRetry),
            AGAIN_NOTICE_AT => Some(&MailKind::FailedAgain),
            _ => None,
        };
        assert_eq!(kind_of(&m), want, "第 {round} 次失敗：{m:?}");
        assert_eq!(t.tries(S1), round);
        assert_eq!(t.view()[S1].state, "remind", "失敗後畫面維持請交接");
    }
    // 沒有人管的視窗一路壓縮下去，也不重複寄信
    now += 24 * 60 * MIN;
    assert!(go(&mut t, &[win(S1, 20, false)], now).is_empty(), "忙著不試、也不寄信");
    // 本人按「交接」永遠可以
    let man = [S1.to_string()];
    let a = t.step(&Input { wins: &[win(S1, 21, true)], enabled: true, n: N, quota: &ok_quota(), manual: &man, now });
    assert_eq!(a, vec![Act::Handover { sid: S1.into(), name: "小悠".into(), count: 21, auto: false, pct5: None }]);
}

#[test]
fn _2705_試過很多次之後_又多壓縮_三十分鐘_閒置_缺一樣都不試() {
    let mut t = Tracker::default();
    let mut started = T0;
    for round in 1..=5u32 {
        started = T0 + u64::from(round) * 180 * MIN;
        assert_eq!(handovers(&go(&mut t, &[win(S1, 2 + round, true)], started)), 1);
        t.finish(S1, false, started + 5 * MIN);
    }
    assert_eq!(t.tries(S1), 5);
    let day = 24 * 60 * MIN;
    assert_eq!(handovers(&go(&mut t, &[win(S1, 7, true)], started + day)), 0, "壓縮次數沒有多：隔再久也不試");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 8, false)], started + day)), 0, "視窗忙著：不試");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 8, true)], started + RETRY_GAP_MS - 1)), 0, "離上次開始試差 1 毫秒：不試");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 8, true)], started + RETRY_GAP_MS)), 1, "三樣都成立：第 6 次照樣試");
    assert_eq!(t.tries(S1), 6);
}

#[test]
fn _2705_試的次數算到頂也不溢位_不會繞回零又寄第一封信() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let body = json!({ "version": 2, "entries": { format!("s:{S1}"): { "tries": u32::MAX, "at": T0, "count": 3, "done": false } } });
    std::fs::write(&f, body.to_string()).unwrap();
    let mut t = reopen(&f);
    assert_eq!(t.tries(S1), u32::MAX);
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], T0 + RETRY_GAP_MS)), 1);
    assert_eq!(t.tries(S1), u32::MAX, "停在最大值");
    assert_eq!(t.finish(S1, false, T0 + RETRY_GAP_MS + MIN), None, "繞回 0 的話會被當成第 1 次，又寄一封「之後會再試」");
}

#[test]
fn _2705_先寄過額度提醒_之後自動交接失敗_失敗信照寄() {
    let mut t = Tracker::default();
    let wins = [win(S1, 3, true)];
    let a = t.step(&Input { wins: &wins, enabled: true, n: N, quota: &Quota::Unknown, manual: &[], now: T0 });
    assert!(matches!(&a[..], [Act::Mail { kind: MailKind::Remind(Why::Unknown), .. }]), "{a:?}");
    // 額度恢復、自動交接、失敗
    assert_eq!(handovers(&go(&mut t, &wins, T0 + MIN)), 1);
    let m = t.finish(S1, false, T0 + 2 * MIN);
    assert_eq!(kind_of(&m), Some(&MailKind::FailedRetry), "以前因為額度提醒寄過一封，失敗就一封都不寄：{m:?}");
}

// ---------- 手動交接 ----------

#[test]
fn _2705_手動交接失敗不耗掉自動的次數() {
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    let a = t.step(&Input { wins: &[win(S1, 2, true)], enabled: true, n: N, quota: &ok_quota(), manual: &man, now: T0 });
    assert_eq!(handovers(&a), 1);
    assert_eq!(t.finish(S1, false, T0 + MIN), None, "手動失敗不寄信");
    assert_eq!(t.tries(S1), 0, "沒有耗掉自動的次數");
    assert_eq!(t.view()[S1].state, "count", "回到按「交接」之前的樣子");
    // 之後壓縮到設定的次數：自動交接的次數從頭算，第 1 次失敗仍寄「之後會再試」、第 AGAIN_NOTICE_AT 次寄「還會繼續試」
    let mut now = T0 + 10 * MIN;
    for round in 1..=AGAIN_NOTICE_AT {
        assert_eq!(handovers(&go(&mut t, &[win(S1, 2 + round, true)], now)), 1, "第 {round} 次自動交接");
        now += 60 * MIN;
        let m = t.finish(S1, false, now);
        let want = if round == 1 { Some(&MailKind::FailedRetry) } else if round == AGAIN_NOTICE_AT { Some(&MailKind::FailedAgain) } else { None };
        assert_eq!(kind_of(&m), want, "第 {round} 次自動失敗：前面的手動失敗沒有算進來 {m:?}");
    }
    assert_eq!(t.tries(S1), AGAIN_NOTICE_AT);
}

#[test]
fn _2705_自動失敗過再手動失敗_次數不增加_畫面仍是請交接() {
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 3, true)], T0);
    t.finish(S1, false, T0 + MIN);
    let man = [S1.to_string()];
    t.step(&Input { wins: &[win(S1, 3, true)], enabled: true, n: N, quota: &ok_quota(), manual: &man, now: T0 + 2 * MIN });
    assert_eq!(t.finish(S1, false, T0 + 3 * MIN), None);
    assert_eq!(t.tries(S1), 1);
    assert_eq!(t.view()[S1].state, "remind");
}

#[test]
fn _2705_手動交接成功後舊視窗閃回名單也不再觸發_重開後也一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    t.step(&Input { wins: &[win(S1, 5, true)], enabled: true, n: N, quota: &ok_quota(), manual: &man, now: T0 });
    assert_eq!(t.finish(S1, true, T0 + MIN), None, "手動交接不寄信");
    save(&mut t, &f);
    let mut b = reopen(&f);
    assert!(go(&mut b, &[win(S1, 5, true), win(S2, 0, true)], T0 + 10 * MIN).is_empty(), "舊視窗又出現，不觸發");
    assert!(!b.view().contains_key(S1));
}

// ---------- 存檔：重開前後行為一致 ----------

#[test]
fn _2705_存檔的樣子_對話編號當鍵_帶版本_四個欄位() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 3, true)], T0);
    assert!(t.ledger_dirty());
    save(&mut t, &f);
    assert!(!t.ledger_dirty());
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(v["version"], json!(2));
    assert_eq!(v["entries"][format!("s:{S1}")], json!({ "tries": 1, "at": T0, "count": 3, "done": false }), "{v}");
    assert_eq!(v["entries"].as_object().unwrap().len(), 1, "名字不當鍵");
    t.finish(S1, true, T0 + MIN);
    save(&mut t, &f);
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(v["entries"][format!("s:{S1}")]["done"], json!(true));
}

#[test]
fn _2705_開始試的當下就記_重開時進行中的那一次算已試一次() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut a = Tracker::default();
    assert_eq!(handovers(&go(&mut a, &[win(S1, 3, true)], T0)), 1);
    save(&mut a, &f); // 交接做到一半，ASN 被關掉：沒有 finish
    let mut b = reopen(&f);
    assert_eq!(b.tries(S1), 1);
    assert_eq!(handovers(&go(&mut b, &[win(S1, 3, true)], T0 + 5 * MIN)), 0, "重開後同一個次數不會馬上又試（以前的毛病：重開就又觸發）");
    assert_eq!(handovers(&go(&mut b, &[win(S1, 4, true)], T0 + 40 * MIN)), 1, "多壓縮、隔夠久、閒置：照規則再試");
    assert_eq!(b.tries(S1), 2);
}

/// 一步：到某個時間點看一輪（現在的壓縮次數、閒不閒），或是進行中的交接做完了（成功與否）
enum Ev {
    Step(u64, u32, bool),
    Finish(u64, bool),
}

#[test]
fn _2705_存檔讀回重建狀態機_逐步結果與沒重開時相同() {
    use Ev::*;
    let script = [
        Step(0, 3, true), Finish(180, false), Step(200, 3, true), Step(210, 4, false), Step(220, 4, true), Finish(400, false),
        Step(410, 5, true), Finish(600, false), Step(700, 9, true), Finish(800, false), Step(900, 12, true), Finish(1000, false),
    ];
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let (mut a, mut b) = (Tracker::default(), Tracker::default());
    let mut in_flight = false;
    for (i, ev) in script.iter().enumerate() {
        match *ev {
            Step(min, count, idle) => {
                if !in_flight {
                    b = reopen(&f); // 每一輪之前重開一次（只有交接做到一半時不重開：那一次的收尾在重開前的程序裡）
                }
                let wins = [win(S1, count, idle)];
                let (ra, rb) = (go(&mut a, &wins, T0 + min * MIN), go(&mut b, &wins, T0 + min * MIN));
                assert_eq!(ra, rb, "第 {i} 步：重開前後的動作要一樣");
                assert_eq!(a.view()[S1].state, b.view()[S1].state, "第 {i} 步：畫面狀態要一樣");
                in_flight = handovers(&ra) == 1;
            }
            Finish(min, ok) => {
                let (ra, rb) = (a.finish(S1, ok, T0 + min * MIN), b.finish(S1, ok, T0 + min * MIN));
                assert_eq!(ra, rb, "第 {i} 步：做完之後寄的信要一樣");
                in_flight = false;
            }
        }
        save(&mut b, &f);
    }
    // 第 4、5 次（超過第 AGAIN_NOTICE_AT 次）重開前後也都照樣再試、都不寄信（上面逐步比對已經涵蓋，這裡再釘次數）
    assert_eq!((a.tries(S1), b.tries(S1)), (5, 5));
}

// ---------- 壞檔、舊紀錄 ----------

#[test]
fn _2705_壞檔當沒有_記一句_行為和全新的一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    assert!(Ledger::load(&f).1.is_none(), "沒有檔案是正常的，不說話");
    for text in ["壞", "", "[]", "null", r#"{"version":2}"#, r#"{"version":2,"entries":[]}"#] {
        std::fs::write(&f, text).unwrap();
        let (l, note) = Ledger::load(&f);
        assert_eq!(l.len(), 0, "{text}");
        assert!(note.is_some_and(|n| n.contains("當作都還沒試過")), "壞檔要留一句 log：{text}");
    }
    std::fs::write(&f, "壞").unwrap();
    let (mut fresh, mut broken) = (Tracker::default(), reopen(&f));
    let wins = [win(S1, 3, true)];
    assert_eq!(go(&mut fresh, &wins, T0), go(&mut broken, &wins, T0), "壞檔＝全新");
}

#[test]
fn _2705_有幾筆讀不懂就略過那幾筆_其餘照收() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let good = json!({ "tries": 2, "at": T0, "count": 4, "done": false });
    let body = json!({ "version": 2, "entries": {
        format!("s:{S1}"): good, "小悠": good, format!("s:{S2}"): { "tries": 1, "at": T0 }, "p:p_00000000000000000001": { "tries": "一", "at": 1, "count": 1, "done": false } } });
    std::fs::write(&f, body.to_string()).unwrap();
    let (l, note) = Ledger::load(&f);
    assert_eq!(l.len(), 1, "只有一筆讀得懂");
    assert_eq!(l.get(&AlertKey::of(None, Some(S1)).unwrap()), Some(Rec { tries: 2, at: T0, count: 4, done: false }));
    assert!(note.is_some_and(|n| n.contains("3 筆")));
    // 沒有 version（舊格式、名字當鍵的時代）整份丟掉
    std::fs::write(&f, json!({ "entries": { format!("s:{S1}"): good } }).to_string()).unwrap();
    assert_eq!(Ledger::load(&f).0.len(), 0);
}

#[test]
fn _2705_視窗重新算過壓縮次數_基準降下來_不用壓縮到舊的次數以上才再試() {
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 6, true)], T0);
    t.finish(S1, false, T0 + MIN);
    // 接回舊對話：舊的壓縮不算，次數從 0 重算，到 3 次時比上次試的 6 次還少
    let later = T0 + 120 * MIN;
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, true)], later)), 0, "剛到 3 次，還沒有『又多壓縮』");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], later + MIN)), 1, "多壓縮一次就再試");
}

#[test]
fn _2705_不在名單上的舊紀錄過期清掉_開著的視窗一筆都不動() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let old = json!({ "tries": 2, "at": T0, "count": 4, "done": false });
    std::fs::write(&f, json!({ "version": 2, "entries": { format!("s:{S1}"): old, format!("s:{S2}"): old } }).to_string()).unwrap();
    let mut t = reopen(&f);
    // 40 天後：S1 還開著、S2 早就關了
    let a = go(&mut t, &[win(S1, 9, true)], T0 + 40 * 24 * 60 * MIN);
    assert_eq!(handovers(&a), 1, "還開著的視窗，隔再久紀錄也在（試過 2 次，第 3 次）");
    assert_eq!(t.tries(S1), 3);
    assert_eq!(t.tries(S2), 0, "關掉超過 30 天的清掉");
    save(&mut t, &f);
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(v["entries"].as_object().unwrap().len(), 1);
}

#[test]
fn _2705_已關窗的紀錄超過上限就清最舊的_開著的視窗再舊也不動() {
    let key = |i: usize| AlertKey::of(None, Some(format!("sess-{i:04}-cccc").as_str())).unwrap();
    let mut l = Ledger::default();
    // 250 筆已關窗的（編號越大越新，都在 30 天內，只有筆數上限會清到它們），另有 2 個還開著的視窗，其中一個比所有關窗的都舊
    for i in 0..250 {
        l.start_attempt(key(i), T0 + i as u64 * MIN, 3);
    }
    l.start_attempt(key(900), T0 - 60 * MIN, 3);
    l.start_attempt(key(901), T0, 3);
    let live: HashSet<AlertKey> = [key(900), key(901)].into_iter().collect();
    l.prune(T0 + 300 * MIN, &live);
    assert_eq!(l.len(), 200 + 2, "已關窗的留最新 200 筆，開著的 2 個照留");
    assert!(l.get(&key(0)).is_none() && l.get(&key(49)).is_none(), "最舊的 50 筆清掉");
    assert!(l.get(&key(50)).is_some() && l.get(&key(249)).is_some(), "第 51 筆起到最新的都留著");
    assert!(l.get(&key(900)).is_some() && l.get(&key(901)).is_some(), "開著的視窗一筆都不動");
}

// ---------- 存檔暫時讀不到、時鐘往回調 ----------

fn good_ledger_text() -> String {
    json!({ "version": 2, "entries": { format!("s:{S1}"): { "tries": 2, "at": T0, "count": 4, "done": false } } }).to_string()
}

#[test]
fn _2705_存檔暫時讀不到_當空的用但這個行程不寫檔_好檔原封不動_重開讀得回來() {
    use std::io::{Error, ErrorKind};
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let good = good_ledger_text();
    std::fs::write(&f, &good).unwrap();
    for kind in [ErrorKind::PermissionDenied, ErrorKind::Other, ErrorKind::TimedOut] {
        let busy = move |_: &Path| -> std::io::Result<String> { Err(Error::from(kind)) };
        let (l, note) = Ledger::load_with(&f, &busy);
        assert_eq!(l.len(), 0, "{kind:?}：讀不到就是空的，頂多多試幾次");
        assert!(note.as_deref().is_some_and(|n| n.contains("暫時讀不到") && n.contains("不覆蓋")), "{kind:?}：要記一句 log：{note:?}");
        let mut t = Tracker::with_ledger(l);
        // 記憶體裡照常運作：到次數就自動交接、記下試過一次
        assert_eq!(handovers(&go(&mut t, &[win(S1, 3, true)], T0)), 1, "{kind:?}");
        assert_eq!(t.tries(S1), 1);
        assert!(t.ledger_dirty());
        // 但不寫檔：存檔回錯誤（呼叫端記 log），原本的好檔一個字都沒變，成功收尾也一樣
        assert!(t.save_ledger(&f).is_err(), "{kind:?}");
        t.finish(S1, true, T0 + MIN);
        assert!(t.save_ledger(&f).is_err(), "{kind:?}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), good, "{kind:?}：好檔不能被蓋掉");
    }
    // 下次重啟讀得到：試過 2 次的紀錄還在
    assert_eq!(reopen(&f).tries(S1), 2);
}

#[test]
fn _2705_檔案不存在與內容壞掉不算暫時讀不到_照舊當沒有並可以重寫() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    // 沒有檔案：正常，不說話，之後可以存
    let (mut l, note) = Ledger::load(&f);
    assert!(note.is_none());
    l.start_attempt(AlertKey::of(None, Some(S1)).unwrap(), T0, 3);
    l.save(&f).expect("沒有檔案時照常存");
    // 內容不是合法文字（壞檔）：當沒有、記一句，之後可以重寫一份好的
    std::fs::write(&f, [0xffu8, 0xfe, 0x00, 0x9f]).unwrap();
    let (mut l, note) = Ledger::load(&f);
    assert!(note.is_some_and(|n| n.contains("壞了") && n.contains("當作都還沒試過")));
    l.start_attempt(AlertKey::of(None, Some(S1)).unwrap(), T0, 3);
    l.save(&f).expect("壞檔要能重寫成好的");
    assert_eq!(reopen(&f).tries(S1), 1);
}

/// 真的被別的程式鎖住（防毒掃描就是這樣）：Windows 上開檔時不讓別人讀，讀的那一邊會拿到「共用違規」，也要當成暫時讀不到
#[cfg(windows)]
#[test]
fn _2705_檔案真的被鎖住_也算暫時讀不到_鎖放開後好檔還在() {
    use std::os::windows::fs::OpenOptionsExt;
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let good = good_ledger_text();
    std::fs::write(&f, &good).unwrap();
    let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(&f).unwrap();
    let (mut l, note) = Ledger::load(&f);
    drop(lock);
    assert!(note.is_some_and(|n| n.contains("暫時讀不到")));
    l.start_attempt(AlertKey::of(None, Some(S1)).unwrap(), T0, 3);
    assert!(l.save(&f).is_err(), "鎖放開之後也不寫：這個行程已經不知道檔裡寫什麼了");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), good);
}

#[test]
fn _2705_時鐘往回調_上次試的時間在未來_從現在起算三十分鐘就再試_不用等時鐘走回去() {
    let mut t = Tracker::default();
    // 時鐘走在前面（比之後校正的時間快 4 小時）時試了第 1 次，失敗
    let fast = T0 + 300 * MIN;
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, true)], fast)), 1);
    t.finish(S1, false, fast + MIN);
    // 校時往回調：現在比存的時間早 4 小時；視窗又多壓縮了一次、閒著
    let now = T0 + 60 * MIN;
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], now)), 0, "剛發現時間倒退：從現在起算 30 分鐘");
    // 拉回來的時間也存得進去（重開後不會又變回未來）
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    save(&mut t, &f);
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(v["entries"][format!("s:{S1}")]["at"], json!(now), "{v}");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], now + RETRY_GAP_MS - 1)), 0, "差 1 毫秒");
    assert_eq!(handovers(&go(&mut t, &[win(S1, 4, true)], now + RETRY_GAP_MS)), 1, "30 分鐘後就再試，不用等時鐘走回 5 小時以後");
}

// ---------- 通知帶設定的次數 ----------

#[test]
fn _2705_信裡帶設定的次數_不是實際壓縮的次數() {
    let mut t = Tracker::default();
    let wins = [win(S1, 16, true)];
    fn mk<'a>(wins: &'a [Win], quota: &'a Quota, now: u64) -> Input<'a> {
        Input { wins, enabled: true, n: 2, quota, manual: &[], now }
    }
    let a = t.step(&mk(&wins, &ok_quota(), T0));
    assert_eq!(handovers(&a), 1);
    let m = t.finish(S1, false, T0 + 180 * MIN);
    assert!(matches!(m, Some(Act::Mail { count: 16, n: 2, kind: MailKind::FailedRetry, .. })), "{m:?}");
    // 提醒的信也一樣
    let mut u = Tracker::default();
    let a = u.step(&mk(&wins, &Quota::Unknown, T0));
    assert!(matches!(&a[..], [Act::Mail { count: 16, n: 2, .. }]), "{a:?}");
    // 交接成功的信
    let mut v = Tracker::default();
    v.step(&mk(&wins, &ok_quota(), T0));
    assert!(matches!(v.finish(S1, true, T0 + MIN), Some(Act::Mail { count: 16, n: 2, kind: MailKind::Auto { .. }, .. })));
}
