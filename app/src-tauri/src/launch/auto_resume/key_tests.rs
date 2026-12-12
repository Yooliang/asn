//! 接回流程「照對話編號與夥伴代號認人、不用名字當鍵」的測試（名字根治 S3）。
//! 假的 `Deps`、測試夥伴等共用的東西在 `tests.rs`；這裡只放不需要假外部世界的那幾條，
//! 並且避免讓 `tests.rs`（老檔，只准縮不准長）再變長。
use super::tests::{entry, twin};
use super::*;

const SID_2493: &str = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

/// 等上線以對話編號為準（接回後編號不變），不要求名字相同；編號不同、名字相同的不算。改回要求名字相同就會紅
#[test]
fn _2493_開機接回_等上線以對話編號為準_不要求名字相同() {
    // `live`＝活著的視窗的對話編號。對話自己的名字不合規則（含空格）時程序記錄回報的名字也不同，所以只認編號
    let sids = |v: &[&str]| -> Vec<String> { v.iter().map(|s| s.to_string()).collect() };
    assert!(appeared_in(&sids(&[SID_2493]), SID_2493), "編號相同就算上線，名字是什麼沒關係");
    assert!(!appeared_in(&sids(&["別段對話"]), SID_2493), "編號不同（就算名字相同）不算上線");
    assert!(!appeared_in(&[], SID_2493));
    assert!(!appeared_in(&sids(&[""]), ""), "沒有對話編號不比");
}

/// 記下開出來的視窗：照對話編號記實際用的名字與程序編號；同名的兩位互不覆蓋；沒記過就是存檔名
#[test]
fn _2493_開機接回_記下實際用的名字_照對話編號() {
    let l = Launched::default();
    let (a, b) = (twin("丙一", "同名"), twin("丙二", "同名"));
    assert_eq!((l.shown_as(&a), l.pid_of(&a)), ("同名".to_string(), None), "沒記過就是存檔名");
    l.record(&a.facts.session, "新名", 11);
    l.record(&b.facts.session, "另一個新名", 22);
    assert_eq!((l.shown_as(&a), l.pid_of(&a)), ("新名".to_string(), Some(11)));
    assert_eq!((l.shown_as(&b), l.pid_of(&b)), ("另一個新名".to_string(), Some(22)), "同名的另一位沒被蓋掉");
}

/// 沒上線解除「正在開」登記：登記用夥伴代號，解除也用同一個，名字換了也解得掉；
/// 用別的方式解除會留著登記、本人之後手動喚醒被擋
#[test]
fn _2493_開機接回_解除正在開登記照代號() {
    use crate::launch::opening::{claim, release, Opener};
    let sid = "dddddddd-4444-4444-8444-dddddddddddd";
    let mut e = entry("舊名");
    e.facts.session = sid.into();
    let who = Opener::of(e.id.as_ref());
    assert!(claim(sid, who.clone()), "開窗時用代號登記");
    assert!(!claim(sid, who.clone()), "登記中再登記要被擋");
    release_for(&e);
    assert!(claim(sid, who.clone()), "解除後再登記得到");
    release(sid, who);
    // 舊存檔的列沒有代號：只靠對話編號登記與解除
    let mut old = entry("沒代號");
    old.id = None;
    old.facts.session = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee".into();
    assert!(claim(&old.facts.session, Opener::of(old.id.as_ref())));
    release_for(&old);
    assert!(claim(&old.facts.session, Opener::of(old.id.as_ref())), "沒有代號也解得掉");
    release(&old.facts.session, Opener::SessionOnly);
}

/// 「正在開」登記照代號：同名的兩位各自登記不互擋；解除一位也不動另一位（舊寫法用名字當鍵，後一位會被前一位擋掉）
#[test]
fn 同名的兩位夥伴_正在開登記照代號_互不影響() {
    use crate::launch::opening::{claim, release, Opener};
    let (a, b) = (twin("乙一", "同名登記"), twin("乙二", "同名登記"));
    let (wa, wb) = (Opener::of(a.id.as_ref()), Opener::of(b.id.as_ref()));
    assert!(claim(&a.facts.session, wa.clone()));
    assert!(claim(&b.facts.session, wb.clone()), "同名但不同一位：不被擋");
    release_for(&a);
    assert!(claim(&a.facts.session, wa.clone()), "解除的是 a 自己那一把");
    assert!(!claim(&b.facts.session, wb.clone()), "b 的登記沒被 a 的解除動到");
    release(&a.facts.session, wa);
    release(&b.facts.session, wb);
}

/// 接線守門（名字根治 S3）：接回流程的「已經開著」與「等上線」都只認對話編號，不再有用名字比的函式；
/// 同名撞名交給 `start_resumed_window` 開窗前的撞名檢查（經 live_seen_as 換算 ASN 用的名字，開關問 name_gate 的出口）
#[test]
fn 守門_接回的已經開著與等上線只認對話編號() {
    let auto = crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs")).replace("\r\n", "\n");
    assert!(!auto.contains("fn name_live_in(") && !auto.contains("fn live_name(") && !auto.contains("name_gate::same"), "接回流程不准再用名字判斷已經開著");
    let rd = auto.split("impl Deps for RealDeps").nth(1).unwrap();
    let seg = |sig: &str| rd.split(sig).nth(1).unwrap_or_else(|| panic!("找不到 {sig}")).split("\n    fn ").next().unwrap().to_string();
    assert!(seg("fn live(").contains("already_live_for(") && seg("fn live(").contains("&e.facts.session"), "已經開著只看對話編號");
    assert!(seg("fn appeared(").contains("appeared_in(&live, &e.facts.session)"), "等上線只比對話編號");
    let f = auto.split("pub(crate) fn already_live(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(!f.contains("name"), "already_live 不看名字：{f}");
    // 撞名檢查仍在開窗前：start_resumed_window 內先問開關、換算，才查撞名
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs")).replace("\r\n", "\n");
    let start = local.split("pub fn start_resumed_window(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(start.contains("display_effective()") && start.contains("live_seen_via(") && start.contains("ensure_name_free("), "{start}");
}
