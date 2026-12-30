use super::*;

fn who(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn queued(dir: &tempfile::TempDir) -> Option<(Vec<String>, bool, u64)> {
    read_crash_notice(dir.path()).map(|n| (n.names, n.resumed, n.at))
}

#[test]
fn _2736_還沒寄出去的同一波合成一則_同一位只算一次() {
    let d = tempfile::tempdir().unwrap();
    queue_crash_notice(d.path(), who(&["甲"]), false, 1_000);
    queue_crash_notice(d.path(), who(&["乙", "甲"]), false, 31_000);
    assert_eq!(queued(&d), Some((who(&["甲", "乙"]), false, 31_000)));
    queue_crash_notice(d.path(), who(&["丁"]), false, 31_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d), Some((who(&["丁"]), false, 31_000 + RESUME_GAP_MS)), "上一則早就過期，不算同一波");
    queue_crash_notice(d.path(), (0..120).map(|n| n.to_string()).collect(), false, 1_000);
    assert_eq!(queued(&d).unwrap().0.len(), NOTICE_MAX_COUNT, "後台一次最多收一百位");
}

#[test]
fn _2736_沒有自動接回那則還沒寄_不被正在接回那則蓋掉() {
    let d = tempfile::tempdir().unwrap();
    queue_crash_notice(d.path(), who(&["甲"]), false, 1_000);
    queue_crash_notice(d.path(), who(&["乙"]), true, 31_000);
    assert_eq!(queued(&d), Some((who(&["甲"]), false, 1_000)), "乙之後有接回結果，甲只有這一則");
    queue_crash_notice(d.path(), who(&["乙"]), true, 1_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d), Some((who(&["乙"]), true, 1_000 + RESUME_GAP_MS)), "舊的過了十分鐘不會再寄，不能一直擋著");
    queue_crash_notice(d.path(), who(&["甲"]), false, 2_000 + RESUME_GAP_MS);
    assert_eq!(queued(&d), Some((who(&["甲"]), false, 2_000 + RESUME_GAP_MS)));
}

#[test]
fn _2736_終端服務中斷和夥伴意外關閉各排各的_互不蓋掉() {
    let d = tempfile::tempdir().unwrap();
    let list = |names: &[&str]| names.iter().map(|s| Member::from(*s)).collect::<Vec<_>>();
    let service = Incident { partners: list(&["乙", "丙"]), resume: true, ..Default::default() };
    let crash = Incident { partners: list(&["甲"]), resume: false, crash_only: true, ..Default::default() };
    for order in [[&service, &crash], [&crash, &service]] {
        for inc in order {
            queue_incident_notice(d.path(), inc, 1_000);
        }
        assert_eq!(read_notice(d.path()), Some((2, true, 1_000)));
        assert_eq!(queued(&d), Some((who(&["甲"]), false, 1_000)));
        clear_notice(d.path());
        clear_crash_notice(d.path(), &read_crash_notice(d.path()).unwrap());
        assert_eq!((read_notice(d.path()), queued(&d)), (None, None));
    }
}

#[test]
fn _2736_寄的時候又排進新的一則_清掉舊的不會連新的一起清() {
    let d = tempfile::tempdir().unwrap();
    queue_crash_notice(d.path(), who(&["甲"]), true, 1_000);
    let sent = read_crash_notice(d.path()).unwrap();
    queue_crash_notice(d.path(), who(&["甲"]), false, 2_000);
    clear_crash_notice(d.path(), &sent);
    assert_eq!(queued(&d), Some((who(&["甲"]), false, 2_000)));
    queue_crash_notice(Path::new(""), who(&["甲"]), true, 3_000);
    assert!(!Path::new(CRASH_NOTICE_FILE).exists());
}
