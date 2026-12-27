//! #2705 「每一輪只叫一次」的存檔：重開 ASN 前後行為一致、壞檔、暫時讀不到、清舊紀錄。
//! 起因：以前「這個視窗叫過了」只記在記憶體，失敗後狀態機就不再叫，重開 ASN 才又觸發。
use super::ledger::Rec;
use super::tests::handovers;
use super::*;
use serde_json::json;
use std::path::PathBuf;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const S1: &str = "sess-0001-aaaa";
const S2: &str = "sess-0002-bbbb";

/// 已壓縮 `count` 次、用量 `pct`%、讀數比最近一筆壓縮標記新的視窗
fn win(sid: &str, count: u32, pct: u8) -> Win {
    let marker = if count == 0 { 0 } else { T0 + u64::from(count) * 10 * MIN };
    Win { sid: sid.into(), name: "小悠".into(), count, custom_config: false, context: Some(Ctx { pct, at: marker + 30_000 }), last_compact_ms: marker, own_quota: None }
}
fn go(t: &mut Tracker, wins: &[Win], now: u64) -> Vec<Act> {
    t.step(&Input { wins, enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual: &[], now })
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
fn entry(file: &PathBuf, sid: &str) -> Value {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    v["entries"][format!("s:{sid}")].clone()
}

// ---------- 重開前後行為一致 ----------

#[test]
fn _2705_叫的當下就記_重開後同一輪不再叫_下一輪到九十照叫() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut a = Tracker::default();
    assert_eq!(handovers(&go(&mut a, &[win(S1, 1, 91)], T0)), 1);
    save(&mut a, &f); // 交接做到一半，ASN 被關掉：沒有 finish
    let mut b = reopen(&f);
    assert_eq!(b.last_called(S1), 2);
    assert!(go(&mut b, &[win(S1, 1, 95)], T0 + 5 * MIN).is_empty(), "重開後同一輪不會馬上又叫（以前的毛病：重開就又觸發）");
    // 下一輪：用量掉下來再爬到 90 → 叫
    assert!(go(&mut b, &[win(S1, 2, 30)], T0 + 30 * MIN).is_empty());
    assert_eq!(handovers(&go(&mut b, &[win(S1, 2, 92)], T0 + 40 * MIN)), 1, "第 3 輪到 90%：照規則再叫");
    assert_eq!(b.last_called(S1), 3);
}

/// 一步：到某個時間點看一輪（已壓縮次數、用量），或是進行中的交接做完了（成功與否）
enum Ev {
    Step(u64, u32, u8),
    Finish(u64, bool),
}

#[test]
fn _2705_存檔讀回重建狀態機_逐步結果與沒重開時相同() {
    use Ev::*;
    // 第 1 輪到 95% 不叫；第 2、3、4、5 輪各叫一次、各失敗一次，同輪再高也不再叫；第 6 輪叫了、成功
    let script = [
        Step(0, 0, 95), Step(10, 1, 40), Step(20, 1, 91), Finish(200, false), Step(210, 1, 99),
        Step(220, 2, 30), Step(230, 2, 92), Finish(400, false), Step(410, 2, 97),
        Step(420, 3, 20), Step(430, 3, 93), Finish(600, false), Step(610, 3, 99),
        Step(700, 4, 30), Step(710, 4, 95), Finish(800, false),
        Step(810, 5, 30), Step(820, 5, 91), Finish(1000, true),
    ];
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let (mut a, mut b) = (Tracker::default(), Tracker::default());
    let mut in_flight = false;
    for (i, ev) in script.iter().enumerate() {
        match *ev {
            Step(min, count, pct) => {
                if !in_flight {
                    b = reopen(&f); // 每一輪之前重開一次（只有交接做到一半時不重開：那一次的收尾在重開前的程序裡）
                }
                let wins = [win(S1, count, pct)];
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
    assert_eq!((a.last_called(S1), b.last_called(S1)), (6, 6), "重開前後都叫到第 6 輪");
}

#[test]
fn _2705_手動交接成功後舊視窗閃回名單也不再觸發_重開後也一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut t = Tracker::default();
    let man = [S1.to_string()];
    t.step(&Input { wins: &[win(S1, 5, 20)], enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Unknown, manual: &man, now: T0 });
    assert_eq!(t.finish(S1, true, T0 + MIN), None, "手動交接不寄信");
    save(&mut t, &f);
    let mut b = reopen(&f);
    assert!(go(&mut b, &[win(S1, 5, 99), win(S2, 0, 10)], T0 + 10 * MIN).is_empty(), "舊視窗又出現，不觸發");
    assert!(!b.view().contains_key(S1));
}

#[test]
fn _2705_視窗重新算過輪數_叫過的紀錄作廢_不用等輪數追過舊的() {
    let mut t = Tracker::default();
    // 第 4 輪叫過
    assert_eq!(handovers(&go(&mut t, &[win(S1, 3, 92)], T0)), 1);
    t.finish(S1, false, T0 + MIN);
    // 接回舊對話：舊的壓縮不算，輪數從第 1 輪重來，到第 2 輪 90% 就該再叫
    assert!(go(&mut t, &[win(S1, 0, 30)], T0 + 10 * MIN).is_empty());
    assert_eq!(t.last_called(S1), 0, "輪數倒退＝重新算過，舊紀錄作廢");
    assert!(go(&mut t, &[win(S1, 1, 40)], T0 + 20 * MIN).is_empty());
    assert_eq!(handovers(&go(&mut t, &[win(S1, 1, 91)], T0 + 30 * MIN)), 1);
}

/// 額度不夠（5 小時只剩 8%）：用量到了也只提醒、不自動交接
fn low(t: &mut Tracker, wins: &[Win], now: u64) -> Vec<Act> {
    t.step(&Input { wins, enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Known { five: 8.0, week: 90.0 }, manual: &[], now })
}
fn reminders(a: &[Act]) -> usize {
    a.iter().filter(|x| matches!(x, Act::Mail { kind: MailKind::Remind(_), .. })).count()
}

#[test]
fn _2705_提醒信同一輪只寄一封_重開與視窗暫時不在名單上也一樣_下一輪照寄() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut a = Tracker::default();
    assert_eq!(reminders(&low(&mut a, &[win(S1, 1, 95)], T0)), 1, "第 2 輪到 90%、額度不夠：寄一封");
    assert_eq!(reminders(&low(&mut a, &[win(S1, 1, 96)], T0 + MIN)), 0, "同一輪不再寄");
    // 這一輪「寄過」存進檔：不是叫過（round 還是 0），不佔該輪的叫一次
    save(&mut a, &f);
    assert_eq!(entry(&f, S1)["mailed"], json!(2));
    assert_eq!(entry(&f, S1)["round"], json!(0));
    // 重開 ASN：同一輪不再寄（以前只記在記憶體，發版重開就又寄一封）
    let mut b = reopen(&f);
    assert_eq!(reminders(&low(&mut b, &[win(S1, 1, 97)], T0 + 2 * MIN)), 0, "重開後同一輪不再寄");
    // 視窗暫時不在名單上（巡檢略過一輪）：狀態被丟掉，回來也不再寄
    assert!(low(&mut b, &[], T0 + 3 * MIN).is_empty());
    assert_eq!(reminders(&low(&mut b, &[win(S1, 1, 97)], T0 + 4 * MIN)), 0, "視窗閃一下不在名單，回來同一輪也不再寄");
    // 進了下一輪（壓縮第 2 次）到 90%：照寄
    assert_eq!(reminders(&low(&mut b, &[win(S1, 2, 40)], T0 + 20 * MIN)), 0);
    assert_eq!(reminders(&low(&mut b, &[win(S1, 2, 95)], T0 + 30 * MIN)), 1, "下一輪照寄");
    // 輪數倒退（重新算過）：寄過的紀錄作廢，之後同樣的輪數再到 90% 又會提醒
    assert!(low(&mut b, &[win(S1, 0, 30)], T0 + 40 * MIN).is_empty());
    assert_eq!(reminders(&low(&mut b, &[win(S1, 2, 95)], T0 + 50 * MIN)), 1, "重新算過之後第 3 輪到 90%：再提醒一次");
}

#[test]
fn _2705_存檔裡的提醒欄位可有可無_舊存檔讀回來不丟紀錄_欄位壞了也只當沒寄過() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let body = |extra: Value| json!({ "version": 2, "entries": { format!("s:{S1}"): { "round": 2, "at": T0, "done": false }, format!("s:{S2}"): extra } });
    // 舊版存檔：沒有 mailed
    std::fs::write(&f, body(json!({ "round": 3, "at": T0, "done": false })).to_string()).unwrap();
    let (l, note) = Ledger::load(&f);
    assert!(note.is_none(), "舊存檔不是壞檔，不說話：{note:?}");
    assert_eq!(l.len(), 2, "兩筆都讀回來");
    assert_eq!(l.get(&AlertKey::of(None, Some(S1)).unwrap()).map(|r| (r.round, r.mailed)), Some((2, 0)));
    assert_eq!(reopen(&f).last_called(S1), 2);
    // 新版存檔：寫了就讀得回來
    std::fs::write(&f, body(json!({ "round": 3, "at": T0, "done": false, "mailed": 4 })).to_string()).unwrap();
    assert_eq!(Ledger::load(&f).0.get(&AlertKey::of(None, Some(S2)).unwrap()).map(|r| r.mailed), Some(4));
    // 欄位寫壞了（不是數字、負數、太大）：只當沒寄過，那一筆叫過的紀錄照收，不整筆丟掉
    for bad in [json!("四"), json!(-1), json!(u64::MAX), json!(null)] {
        std::fs::write(&f, body(json!({ "round": 3, "at": T0, "done": false, "mailed": bad.clone() })).to_string()).unwrap();
        let (l, note) = Ledger::load(&f);
        assert!(note.is_none() && l.len() == 2, "mailed={bad}：{note:?}");
        assert_eq!(l.get(&AlertKey::of(None, Some(S2)).unwrap()).map(|r| (r.round, r.mailed)), Some((3, 0)), "mailed={bad}");
    }
}

#[test]
fn _2705_交接成功的舊對話被喚醒_輪數從頭算_再到九十會再叫_自動手動都一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    // 自動：第 3 輪叫了、成功；舊視窗閃回名單不觸發
    let mut t = Tracker::default();
    assert_eq!(handovers(&go(&mut t, &[win(S1, 2, 92)], T0)), 1);
    assert!(t.finish(S1, true, T0 + MIN).is_some(), "自動交接成功寄信");
    assert!(go(&mut t, &[win(S1, 2, 99)], T0 + 5 * MIN).is_empty(), "成功之後舊視窗閃回名單：不觸發");
    save(&mut t, &f);
    // 重開 ASN 後，這段對話被喚醒（新程序、壓縮次數從 0 重來）：輪數倒退，紀錄作廢，到第 2 輪 90% 照叫
    let mut b = reopen(&f);
    assert!(go(&mut b, &[win(S1, 0, 30)], T0 + 60 * MIN).is_empty());
    assert_eq!(b.last_called(S1), 0, "已交接成功的紀錄也作廢");
    assert_eq!(handovers(&go(&mut b, &[win(S1, 1, 92)], T0 + 90 * MIN)), 1, "喚醒後的第 2 輪到 90%：再叫（以前永遠不再叫）");
    save(&mut b, &f);
    assert_eq!(entry(&f, S1)["done"], json!(false));
    // 手動：沒叫過（round 是 0），按交接成功；同樣被喚醒、輪數倒退就能再叫
    let mut m = Tracker::default();
    let man = [S1.to_string()];
    m.step(&Input { wins: &[win(S1, 5, 20)], enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Unknown, manual: &man, now: T0 });
    assert_eq!(m.finish(S1, true, T0 + MIN), None);
    assert!(go(&mut m, &[win(S1, 5, 99)], T0 + 5 * MIN).is_empty(), "成功之後舊視窗閃回名單：不觸發");
    assert!(go(&mut m, &[win(S1, 0, 30)], T0 + 60 * MIN).is_empty());
    assert_eq!(handovers(&go(&mut m, &[win(S1, 1, 92)], T0 + 90 * MIN)), 1, "手動交接成功過的舊對話被喚醒：輪數倒退也能再叫");
}

#[test]
fn _2705_取快照與寫完回報_寫的期間又改過就還沒存完_遲到的回報不能把已存倒退() {
    let key = |s: &str| AlertKey::of(None, Some(s)).unwrap();
    let mut l = Ledger::default();
    assert!(l.snapshot().unwrap().is_none(), "沒改過不用存");
    l.mark_called(key(S1), 2, T0);
    let s1 = l.snapshot().unwrap().unwrap();
    l.mark_called(key(S2), 2, T0); // 放鎖後寫檔的期間，紀錄又改了
    l.saved(s1.rev);
    assert!(l.is_dirty(), "寫出去的是舊的一版，後來改的還沒存");
    let s2 = l.snapshot().unwrap().unwrap();
    assert!(s2.rev > s1.rev && s2.body.contains(S2) && !s1.body.contains(S2), "新的一版才有後來改的");
    l.saved(s2.rev);
    assert!(!l.is_dirty());
    l.saved(s1.rev); // 慢的人遲到才回報舊的一版：不能把「已存」倒退成沒存
    assert!(!l.is_dirty());
}

#[test]
fn _2705_回報存好的版本不會超過現在的版本_換掉紀錄後才到的舊回報不能害後來的改動被當成已存() {
    let key = AlertKey::of(None, Some(S1)).unwrap();
    // 紀錄已經換成全新的一份（版本 0）之後，舊的一份的存檔才寫完，遲到回報「第 3 版存好了」
    let mut l = Ledger::default();
    l.saved(3);
    assert!(!l.is_dirty(), "沒有任何改動，不算沒存");
    for _ in 0..3 {
        l.mark_called(key.clone(), 2, T0); // 新的一份改到第 3 版：版本追上遲到回報的數字
    }
    assert!(l.is_dirty(), "版本追上來的那一刻，不能被誤判成已存（少存一次）");
    assert!(l.snapshot().unwrap().is_some());
}

// ---------- 存檔的樣子、壞檔、讀不懂 ----------

#[test]
fn _2705_存檔的樣子_對話編號當鍵_帶版本_三個欄位() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let mut t = Tracker::default();
    go(&mut t, &[win(S1, 1, 91)], T0);
    assert!(t.ledger_dirty());
    save(&mut t, &f);
    assert!(!t.ledger_dirty());
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(v["version"], json!(2));
    assert_eq!(entry(&f, S1), json!({ "round": 2, "at": T0, "done": false }), "{v}");
    assert_eq!(v["entries"].as_object().unwrap().len(), 1, "名字不當鍵");
    t.finish(S1, true, T0 + MIN);
    save(&mut t, &f);
    assert_eq!(entry(&f, S1)["done"], json!(true));
}

#[test]
fn _2705_壞檔當沒有_記一句_行為和全新的一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    assert!(Ledger::load(&f).1.is_none(), "沒有檔案是正常的，不說話");
    for text in ["壞", "", "[]", "null", r#"{"version":2}"#, r#"{"version":2,"entries":[]}"#] {
        std::fs::write(&f, text).unwrap();
        let (l, note) = Ledger::load(&f);
        assert_eq!(l.len(), 0, "{text}");
        assert!(note.is_some_and(|n| n.contains("當作都還沒叫過")), "壞檔要留一句 log：{text}");
    }
    std::fs::write(&f, "壞").unwrap();
    let (mut fresh, mut broken) = (Tracker::default(), reopen(&f));
    let wins = [win(S1, 1, 91)];
    assert_eq!(go(&mut fresh, &wins, T0), go(&mut broken, &wins, T0), "壞檔＝全新");
}

#[test]
fn _2705_有幾筆讀不懂就略過那幾筆_其餘照收_舊格式的欄位不認() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let good = json!({ "round": 3, "at": T0, "done": false });
    let body = json!({ "version": 2, "entries": {
        format!("s:{S1}"): good, "小悠": good, format!("s:{S2}"): { "round": 1 }, "p:p_00000000000000000001": { "round": "一", "at": 1, "done": false },
        "s:sess-0003-cccc": { "tries": 2, "at": T0, "count": 4, "done": false } } });
    std::fs::write(&f, body.to_string()).unwrap();
    let (l, note) = Ledger::load(&f);
    assert_eq!(l.len(), 1, "只有一筆讀得懂");
    assert_eq!(l.get(&AlertKey::of(None, Some(S1)).unwrap()), Some(Rec { round: 3, at: T0, done: false, mailed: 0 }), "舊格式的存檔沒有 mailed 這一欄：讀回來當 0，不丟掉整筆");
    assert!(note.is_some_and(|n| n.contains("4 筆")));
    // 沒有 version（舊格式、名字當鍵的時代）整份丟掉
    std::fs::write(&f, json!({ "entries": { format!("s:{S1}"): good } }).to_string()).unwrap();
    assert_eq!(Ledger::load(&f).0.len(), 0);
}

#[test]
fn _2705_不在名單上的舊紀錄過期清掉_開著的視窗一筆都不動() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let old = json!({ "round": 3, "at": T0, "done": false });
    std::fs::write(&f, json!({ "version": 2, "entries": { format!("s:{S1}"): old, format!("s:{S2}"): old } }).to_string()).unwrap();
    let mut t = reopen(&f);
    // 40 天後：S1 還開著（還在第 3 輪）、S2 早就關了
    let a = go(&mut t, &[win(S1, 4, 91)], T0 + 40 * 24 * 60 * MIN);
    assert_eq!(handovers(&a), 1, "還開著的視窗，隔再久紀錄也在（叫過第 3 輪，現在第 5 輪）");
    assert_eq!(t.last_called(S1), 5);
    assert_eq!(t.last_called(S2), 0, "關掉超過 30 天的清掉");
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
        l.mark_called(key(i), 2, T0 + i as u64 * MIN);
    }
    l.mark_called(key(900), 2, T0 - 60 * MIN);
    l.mark_called(key(901), 2, T0);
    let live: HashSet<AlertKey> = [key(900), key(901)].into_iter().collect();
    l.prune(T0 + 300 * MIN, &live);
    assert_eq!(l.len(), 200 + 2, "已關窗的留最新 200 筆，開著的 2 個照留");
    assert!(l.get(&key(0)).is_none() && l.get(&key(49)).is_none(), "最舊的 50 筆清掉");
    assert!(l.get(&key(50)).is_some() && l.get(&key(249)).is_some(), "第 51 筆起到最新的都留著");
    assert!(l.get(&key(900)).is_some() && l.get(&key(901)).is_some(), "開著的視窗一筆都不動");
}

// ---------- 存檔暫時讀不到 ----------

fn good_ledger_text() -> String {
    json!({ "version": 2, "entries": { format!("s:{S1}"): { "round": 2, "at": T0, "done": false } } }).to_string()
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
        assert_eq!(l.len(), 0, "{kind:?}：讀不到就是空的，頂多多叫一次");
        assert!(note.as_deref().is_some_and(|n| n.contains("暫時讀不到") && n.contains("不覆蓋")), "{kind:?}：要記一句 log：{note:?}");
        let mut t = Tracker::with_ledger(l);
        // 記憶體裡照常運作：到第 2 輪 90% 就自動交接、記下叫過
        assert_eq!(handovers(&go(&mut t, &[win(S1, 1, 91)], T0)), 1, "{kind:?}");
        assert_eq!(t.last_called(S1), 2);
        assert!(t.ledger_dirty());
        // 但不寫檔：存檔回錯誤（呼叫端記 log），原本的好檔一個字都沒變，成功收尾也一樣
        assert!(t.save_ledger(&f).is_err(), "{kind:?}");
        t.finish(S1, true, T0 + MIN);
        assert!(t.save_ledger(&f).is_err(), "{kind:?}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), good, "{kind:?}：好檔不能被蓋掉");
    }
    // 下次重啟讀得到：叫過第 2 輪的紀錄還在
    assert_eq!(reopen(&f).last_called(S1), 2);
}

#[test]
fn _2705_檔案不存在與內容壞掉不算暫時讀不到_照舊當沒有並可以重寫() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(LEDGER_FILE);
    let key = AlertKey::of(None, Some(S1)).unwrap();
    // 沒有檔案：正常，不說話，之後可以存
    let (mut l, note) = Ledger::load(&f);
    assert!(note.is_none());
    l.mark_called(key.clone(), 2, T0);
    l.save(&f).expect("沒有檔案時照常存");
    // 內容不是合法文字（壞檔）：當沒有、記一句，之後可以重寫一份好的
    std::fs::write(&f, [0xffu8, 0xfe, 0x00, 0x9f]).unwrap();
    let (mut l, note) = Ledger::load(&f);
    assert!(note.is_some_and(|n| n.contains("壞了") && n.contains("當作都還沒叫過")));
    l.mark_called(key, 2, T0);
    l.save(&f).expect("壞檔要能重寫成好的");
    assert_eq!(reopen(&f).last_called(S1), 2);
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
    l.mark_called(AlertKey::of(None, Some(S1)).unwrap(), 2, T0);
    assert!(l.save(&f).is_err(), "鎖放開之後也不寫：這個行程已經不知道檔裡寫什麼了");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), good);
}
