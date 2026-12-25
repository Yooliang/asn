use super::*;

const OLD: (u32, u64) = (100, 20_000_000);
const NEW: (u32, u64) = (200, 30_000_000);

fn obs(live: Option<(u32, u64)>, names: &[&str]) -> Observed {
    Observed { live, partners: names.iter().map(|s| Member::from(*s)).collect(), ..Default::default() }
}

fn down_with(w: &mut Watch, names: &[&str]) -> Incident {
    assert!(w.tick(&obs(Some(OLD), names), 1_000).is_none());
    assert!(w.tick(&obs(None, names), 31_000).is_none(), "只掉一輪不算");
    w.tick(&obs(None, names), 61_000).expect("連續兩輪看不到：算一次事故")
}

#[test]
fn _7855_終端服務還沒回來時_對照表的舊列不算夥伴回來了_信照樣先留著() {
    let mut w = Watch::default();
    let inc = down_with(&mut w, &["小皮", "小丁"]);
    assert_eq!(inc.partners, ["小皮", "小丁"]);
    for at in [91_000, 121_000, 600_000] {
        assert!(w.tick(&obs(None, &["小皮", "小丁"]), at).is_none());
        assert_eq!(labels(&w.lost), ["小皮", "小丁"], "服務還沒回來，舊列還在對照表上，不算回來了");
    }
    assert!(w.tick(&obs(Some(NEW), &["小皮"]), 630_000).is_none());
    assert_eq!(labels(&w.lost), ["小丁"], "新服務裡看到的才算回來了");
}

#[test]
fn _7855_十分鐘內第二次中斷只通知不接回_服務還沒回來時信照樣先留著() {
    let mut w = Watch::default();
    let first = down_with(&mut w, &["甲"]);
    assert!(first.resume);
    assert!(w.tick(&obs(Some(NEW), &["甲"]), 91_000).is_none());
    assert!(w.lost.is_empty(), "接回來了");
    assert!(w.tick(&obs(None, &["甲"]), 121_000).is_none());
    let second = w.tick(&obs(None, &["甲"]), 151_000).expect("第二次中斷");
    assert!(!second.resume, "十分鐘內第二次：只通知");
    assert!(w.tick(&obs(None, &["甲"]), 181_000).is_none());
    assert_eq!(labels(&w.lost), ["甲"], "還沒喚醒，信照樣先留著");
}

#[test]
fn _7855_自己先結束的_pi_服務停了也不列進事故名單() {
    let mut w = Watch::default();
    assert!(w.tick(&obs(Some(OLD), &["小皮", "小丁"]), 1_000).is_none());
    w.note_exited(&[Member::from("小丁")], 20_000);
    assert!(w.tick(&obs(Some(OLD), &["小皮"]), 31_000).is_none());
    assert!(w.tick(&obs(None, &["小皮"]), 61_000).is_none());
    let inc = w.tick(&obs(None, &["小皮"]), 91_000).expect("服務停了");
    assert_eq!(inc.partners, ["小皮"]);
    assert_eq!(labels(&w.lost), ["小皮"]);
}
