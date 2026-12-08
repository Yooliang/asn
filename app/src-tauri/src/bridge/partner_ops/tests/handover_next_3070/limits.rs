//! asn#3070 不能換錯：只換同一位、停在那段舊對話、期限內的紀錄。
//! 還原驗證：`apply` 拿掉「夥伴代號相同」→ 第一支紅；拿掉「舊對話相同」→ 第二支紅；`load` 不看期限 → 第三支紅。
use super::*;
use crate::bridge::known::test_id;

const FIRST_NEW: &str = "11111111-2222-4333-8444-555555555555";
const SECOND_NEW: &str = "66666666-7777-4888-9999-000000000000";

fn note(r: &Rig, who: &PartnerId, new: &str, at: u64) {
    handover_next::note(&data_dir(r), who, "sid-220", &new.parse().unwrap(), at).unwrap();
}

#[test]
fn _3070_兩位夥伴各有一筆_各接各的不互換() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let (a, b) = (test_id("甲"), test_id("乙"));
    note(&r, &a, FIRST_NEW, NOW);
    note(&r, &b, SECOND_NEW, NOW);
    write_transcript(&r.projects, FIRST_NEW);
    write_transcript(&r.projects, SECOND_NEW);
    assert_eq!(resumes(&r, &a), FIRST_NEW);
    assert_eq!(resumes(&r, &b), SECOND_NEW);
}

#[test]
fn _3070_名單停在第三段對話_不被紀錄換掉() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let who = test_id("甲");
    note(&r, &who, FIRST_NEW, NOW);
    write_transcript(&r.projects, FIRST_NEW);
    assert_eq!(resumes(&r, &who), FIRST_NEW, "前提：停在舊對話的會換");
    let mut known = stale_known(&who);
    known.set_facts(&who, WindowFacts { session: SECOND_NEW.into(), ..known.facts_of(&who).unwrap().clone() });
    assert_eq!(known_entries(&known, &data_dir(&r), &r.projects, NOW).remove(0).facts.session, SECOND_NEW);
}

#[test]
fn _3070_紀錄滿七天就不認() {
    const WEEK_MS: u64 = 7 * 24 * 3_600_000;
    let r = rig(Opt::default());
    write_old_transcript(&r);
    write_transcript(&r.projects, FIRST_NEW);
    let who = test_id("甲");
    note(&r, &who, FIRST_NEW, NOW - WEEK_MS + 1);
    assert_eq!(resumes(&r, &who), FIRST_NEW, "還差一毫秒");
    note(&r, &who, FIRST_NEW, NOW - WEEK_MS);
    assert_eq!(resumes(&r, &who), "sid-220", "滿七天");
}
