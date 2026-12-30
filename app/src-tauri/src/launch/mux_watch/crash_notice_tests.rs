use super::*;

fn crash(names: &[&str], cooling: &[&str], resume: bool) -> Incident {
    let list = |names: &[&str]| names.iter().map(|s| Member::from(*s)).collect::<Vec<_>>();
    Incident { partners: list(names), cooling: list(cooling), resume, crash_only: true, ..Default::default() }
}

fn queued(dir: &tempfile::TempDir) -> (Vec<String>, Option<(usize, bool, u64)>) {
    (read_crash_names(dir.path()), read_notice(dir.path()))
}

#[test]
fn _2736_還沒寄出去的同一波合成一則_同一位只算一次() {
    let d = tempfile::tempdir().unwrap();
    queue_incident(d.path(), &crash(&["甲"], &[], true), 1_000);
    queue_incident(d.path(), &crash(&["乙", "甲"], &[], true), 31_000);
    assert_eq!(queued(&d), (vec!["甲".into(), "乙".into()], Some((2, true, 31_000))));
    queue_incident(d.path(), &crash(&["丙"], &[], false), 61_000);
    assert_eq!(queued(&d), (vec!["丙".into()], Some((1, false, 61_000))), "接不接回不同，不混在一句裡");
    queue_incident(d.path(), &crash(&["丁"], &[], false), 61_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d).0, ["丁"], "上一則早就過期，不算同一波");
}

#[test]
fn _2736_剛接回過不再接的那位_不寫在正在接回那一則() {
    let d = tempfile::tempdir().unwrap();
    queue_incident(d.path(), &crash(&["甲", "乙"], &["甲"], true), 1_000);
    assert_eq!(queued(&d), (vec!["乙".into()], Some((1, true, 1_000))));
    clear_notice(d.path());
    queue_incident(d.path(), &crash(&["甲"], &["甲"], false), 2_000);
    assert_eq!(queued(&d), (vec!["甲".into()], Some((1, false, 2_000))));
}

#[test]
fn _2736_終端服務中斷的通知還在排隊_不被夥伴當掉蓋掉() {
    let d = tempfile::tempdir().unwrap();
    let service = Incident { crash_only: false, ..crash(&["甲", "乙", "丙"], &[], true) };
    queue_incident(d.path(), &service, 1_000);
    queue_incident(d.path(), &crash(&["甲"], &[], true), 31_000);
    assert_eq!(queued(&d), (vec![], Some((3, true, 1_000))));
    queue_incident(d.path(), &crash(&["甲"], &[], true), 1_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d).0, ["甲"], "舊的那則過了十分鐘不會再寄，不能一直擋著");
    queue_incident(d.path(), &service, 2_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d), (vec![], Some((3, true, 2_000 + RESUME_GAP_MS))));
}
