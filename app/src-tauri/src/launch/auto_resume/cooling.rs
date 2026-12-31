use super::{archived_skips, crash_entries, Settled, Failed, ResumeWhy, WHY_CRASH};
use std::sync::LazyLock;
use crate::bridge::known::KnownEntry;
use crate::launch::mux_watch::{Incident, Member, COOLDOWN_REASON};
use crate::partner::id::PartnerId;
use std::collections::HashSet;

const PARTNER_CRASH: &str = "crash";

pub(super) fn why_of(inc: &Incident) -> ResumeWhy {
    static CAUSE: LazyLock<String> = LazyLock::new(|| crate::i18n::text("zh-Hant", "resume.partner_crashed", &[]));
    if inc.crash_only { ResumeWhy { cause: &CAUSE, notice: true, kind: PARTNER_CRASH } } else { WHY_CRASH }
}

pub(super) fn held_reason(why: &ResumeWhy) -> String {
    if why.kind == PARTNER_CRASH { crate::i18n::text("zh-Hant", "resume.partner_crashed_again", &[]) } else { COOLDOWN_REASON.to_string() }
}

pub(super) fn cooling_failures(list: &[KnownEntry], reason: &str) -> Vec<Failed> {
    list.iter().map(|e| Failed { name: e.name.clone(), reason: reason.to_string() }).collect()
}

pub(super) fn split_cooling(inc: &Incident, known: Vec<KnownEntry>, archived: &HashSet<PartnerId>) -> (Vec<KnownEntry>, Settled) {
    let skipped = archived_skips(&inc.partners, archived);
    if !inc.resume || inc.cooling.is_empty() {
        return (crash_entries(&inc.partners, known, archived), Settled { skipped, failed: Vec::new() });
    }
    let back: Vec<Member> = inc.partners.iter().filter(|m| !inc.cooling.contains(m)).cloned().collect();
    let failed = cooling_failures(&crash_entries(&inc.cooling, known.clone(), archived), &held_reason(&why_of(inc)));
    (crash_entries(&back, known, archived), Settled { skipped, failed })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::known::test_id;
    use crate::launch::auto_resume::{resume_entries, resume_entries_why};
    use crate::launch::auto_resume::tests::{entry, members, Fake};

    #[test]
    fn _2736_同一批裡剛接回過的不接_其他人照接_結果和通知都列出沒接回的是誰() {
        let known: Vec<KnownEntry> = ["甲", "乙", "丙"].iter().map(|n| entry(n)).collect();
        let archived: HashSet<PartnerId> = [test_id("丙")].into_iter().collect();
        let mut inc = Incident { partners: members(&["甲", "乙", "丙"]), resume: true, cooling: members(&["甲", "丙"]), crash_only: true, ..Default::default() };
        let (entries, settled) = split_cooling(&inc, known.clone(), &archived);
        assert_eq!(entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["乙"]);
        assert_eq!(settled.failed, [Failed { name: "甲".into(), reason: held_reason(&why_of(&inc)) }], "本人封存的不算沒接回");
        let kept_out = archived_skips(&members(&["丙"]), &archived);
        assert!(kept_out.len() == 1 && settled.skipped == kept_out, "本人封存的要列進結果");
        let d = tempfile::tempdir().unwrap();
        let mut fake = Fake::new();
        fake.pre = settled;
        let st = resume_entries(d.path(), entries, true, &fake, || (), &|_| ());
        assert_eq!((st.total, st.resumed.clone(), st.failed.iter().map(|f| f.name.as_str()).collect::<Vec<_>>()), (2, vec!["乙".to_string()], vec!["甲"]));
        assert_eq!(*fake.launched.borrow(), ["乙"]);
        let notice = crate::launch::mux_round::read_resume_notice(d.path()).map(|n| (n.0, n.1, n.2));
        assert_eq!(notice, Some((2, 1, vec!["甲".to_string()])));
        inc.cooling = members(&["甲", "乙", "丙"]);
        inc.resume = false;
        let (all, settled) = split_cooling(&inc, known, &archived);
        assert_eq!(all.len(), 2, "全部都剛接回過：整批交給只通知那條路");
        assert!(settled.skipped == kept_out && settled.failed.is_empty());
    }

    #[test]
    fn _2736_夥伴自己當掉的接回結果_原因不寫終端服務_通知帶接回和沒接回的名字() {
        let d = tempfile::tempdir().unwrap();
        let mut fake = Fake::new();
        let inc = Incident { partners: members(&["甲", "乙"]), resume: true, cooling: members(&["甲"]), crash_only: true, ..Default::default() };
        let (entries, settled) = split_cooling(&inc, vec![entry("甲"), entry("乙")], &HashSet::new());
        fake.pre = settled;
        let why = why_of(&inc);
        resume_entries_why(d.path(), entries, true, why, &fake, || (), &|_| ());
        let n = crate::launch::mux_round::read_resume_notice_full(d.path()).unwrap();
        assert_eq!((n.cause.as_str(), n.count, n.resumed_names, n.failed), ("crash", 2, vec!["乙".to_string()], vec!["甲".to_string()]));
        let held = resume_entries_why(d.path(), vec![entry("甲")], false, why, &fake, || (), &|_| ());
        let told = format!("{}{}", held.cause, held.failed[0].reason);
        assert!(!told.contains("終端服務") && told.contains("夥伴的程式意外關閉了") && told.contains("喚醒"), "{told}");
        assert_eq!(why_of(&Incident { crash_only: false, ..inc }), WHY_CRASH);
        let service = resume_entries_why(d.path(), vec![entry("甲")], false, WHY_CRASH, &fake, || (), &|_| ());
        assert_eq!((service.cause, service.failed[0].reason.as_str()), (WHY_CRASH.cause, COOLDOWN_REASON));
    }
}
