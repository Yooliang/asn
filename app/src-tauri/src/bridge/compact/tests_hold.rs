use super::tests::handovers;
use super::tests_retry::win;
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const S1: &str = "sess-0001-aaaa";

fn step(t: &mut Tracker, count: u32, enabled: bool, q: &Quota, now: u64) -> Vec<Act> {
    t.step(&Input { wins: &[win(count, 95)], enabled, n: 2, quota: q, manual: &[], now })
}
fn holds(a: &[Act]) -> Vec<Why> {
    a.iter().filter_map(|x| if let Act::Hold { why, .. } = x { Some(why.clone()) } else { None }).collect()
}
fn mails(a: &[Act]) -> usize {
    a.iter().filter(|x| matches!(x, Act::Mail { .. })).count()
}
fn low_five() -> Quota {
    Quota::Known { five: 8.0, week: 90.0 }
}
fn low_week() -> Quota {
    Quota::Known { five: 90.0, week: 5.0 }
}
fn ok() -> Quota {
    Quota::Known { five: 62.0, week: 55.0 }
}

#[test]
fn _3820_額度不夠不自動換班_夥伴本人也收到一則_帶原因與壓縮次數() {
    let mut t = Tracker::default();
    let a = step(&mut t, 1, true, &low_five(), T0);
    assert_eq!(mails(&a), 1, "給擁有者的提醒照舊：{a:?}");
    assert!(a.contains(&Act::Hold { sid: S1.into(), name: "小悠".into(), count: 1, why: Why::Quota { which: "5 小時", pct: 8 } }), "{a:?}");
}

#[test]
fn _3820_同一個原因只告訴夥伴一次_之後每一輪壓縮都不再寄() {
    let mut t = Tracker::default();
    assert_eq!(holds(&step(&mut t, 1, true, &low_five(), T0)).len(), 1);
    assert!(holds(&step(&mut t, 1, true, &low_five(), T0 + MIN)).is_empty(), "同一輪再巡檢");
    for count in 2..9 {
        let a = step(&mut t, count, true, &low_five(), T0 + u64::from(count) * 20 * MIN);
        assert_eq!(mails(&a), 1, "擁有者的提醒每一輪照寄：{a:?}");
        assert!(holds(&a).is_empty(), "第 {} 輪：夥伴不再收到：{a:?}", count + 1);
    }
}

#[test]
fn _3820_換的是哪一個額度窗不算原因變了() {
    let mut t = Tracker::default();
    assert_eq!(holds(&step(&mut t, 1, true, &low_five(), T0)).len(), 1);
    assert!(holds(&step(&mut t, 2, true, &low_week(), T0 + 20 * MIN)).is_empty());
}

#[test]
fn _3820_原因變了再告訴一次_讀不到與額度不夠互換() {
    let mut t = Tracker::default();
    assert_eq!(holds(&step(&mut t, 1, true, &Quota::Unknown, T0)), vec![Why::Unknown]);
    assert!(holds(&step(&mut t, 2, true, &Quota::Unknown, T0 + 20 * MIN)).is_empty());
    assert_eq!(holds(&step(&mut t, 3, true, &low_five(), T0 + 40 * MIN)), vec![Why::Quota { which: "5 小時", pct: 8 }]);
    assert_eq!(holds(&step(&mut t, 4, true, &Quota::Unknown, T0 + 60 * MIN)), vec![Why::Unknown]);
}

#[test]
fn _3820_額度回來之後又不夠_再告訴一次() {
    let mut t = Tracker::default();
    assert_eq!(holds(&step(&mut t, 1, true, &low_five(), T0)).len(), 1);
    let a = step(&mut t, 2, true, &ok(), T0 + 20 * MIN);
    assert_eq!(handovers(&a), 1, "額度回來照常自動換班");
    assert!(holds(&a).is_empty());
    assert!(t.finish(S1, false, T0 + 25 * MIN).is_some());
    assert_eq!(holds(&step(&mut t, 3, true, &low_five(), T0 + 40 * MIN)).len(), 1, "額度回來過，再不夠要再說");
}

#[test]
fn _3820_自動換班或設定沒勾_夥伴不收這一則() {
    let mut t = Tracker::default();
    assert!(holds(&step(&mut t, 1, true, &ok(), T0)).is_empty());
    let mut t = Tracker::default();
    let a = step(&mut t, 1, false, &low_five(), T0);
    assert_eq!(mails(&a), 1);
    assert!(holds(&a).is_empty(), "設定沒勾不是這張單的情況：{a:?}");
}

#[test]
fn _3820_只有額度不夠與讀不到算數() {
    assert_eq!(Hold::of(&Why::Quota { which: "每週", pct: 3 }), Some(Hold::Quota));
    assert_eq!(Hold::of(&Why::Unknown), Some(Hold::Unknown));
    assert_eq!(Hold::of(&Why::Off), None);
    assert_eq!(Hold::of(&Why::Failed), None);
}
