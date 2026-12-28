use super::*;

const ACTIVE: Result<Ctl, String> = Ok(Ctl::Active { paused: false, viewer_stale: false });

fn ended_at(f: &Fake) -> u64 {
    f.now - START_MS
}

fn tick(ms: u64) -> u64 {
    ms.div_ceil(FRAME_EVERY_MS) * FRAME_EVERY_MS
}

fn ctl_offsets(f: &Fake) -> Vec<u64> {
    f.ctl_at.iter().map(|t| t - START_MS).collect()
}

#[test]
fn _8672_看畫面門鈴響了當輪查控制狀態_後台已結束就停_不等下一次定時查詢() {
    let (a, b) = pair();
    let mut f = Fake { ctl: vec![ACTIVE, Ok(Ctl::Gone)], rings_at: vec![START_MS + 4_000], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Gone);
    assert_eq!(ctl_offsets(&f), vec![0, 4_000], "門鈴到的那一輪就查");
    assert_eq!(ended_at(&f), 4_000, "同一輪就停，不等 {CTL_EVERY_MS} 毫秒後的定時查詢");
    assert_eq!(end_code(&f, b).as_deref(), Some(END_SESSION_GONE));
    assert_eq!(End::Gone.reason(), None, "後台已經結束這筆，不再回報");
    assert!(f.calls.ends_with(&["watching=false".to_string()]), "正在被看要收掉：{:?}", f.calls);
}

#[test]
fn _8672_看畫面門鈴響了但觀看還在_只多查一次_串流照常_之後照定時查() {
    let (a, _) = pair();
    let mut f = Fake { rings_at: vec![START_MS + 4_000], stop_at_ms: Some(START_MS + 24_000), ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::TargetEnded);
    assert_eq!(ctl_offsets(&f), vec![0, 4_000, tick(4_000 + CTL_EVERY_MS)]);
    assert!(f.sent.len() >= 2, "門鈴之後照常傳畫面：{}", f.sent.len());
    assert!(f.logs.iter().all(|l| !l.contains("end gone")));
}

#[test]
fn _8672_控制狀態被後台拒絕_帳號停用_當輪停_不等查詢失敗累積到逾時() {
    let (a, b) = pair();
    let refused = "term_view_pending HTTP 401 unauthorized";
    let mut f = Fake { ctl: vec![ACTIVE, Err(refused.into())], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Gone);
    assert_eq!(ended_at(&f), tick(CTL_EVERY_MS), "查到被拒的那一輪就停，不等 {LOST_AFTER_MS} 毫秒");
    assert_eq!(end_code(&f, b).as_deref(), Some(END_SESSION_GONE));
    assert!(f.logs.iter().any(|l| l.contains("end ctl_refused")), "{:?}", f.logs);
    assert!(ctl_refused("term_view_pending HTTP 401 unauthorized:node"));
}

#[test]
fn _8672_連不上或不是後台的回應_不當成已結束_照舊等到逾時才收() {
    for e in ["term_view_pending 連線失敗", "term_view_pending HTTP 500 internal", "term_view_pending HTTP 503", "term_view_pending HTTP 401", "後台回的資料不對"] {
        assert!(!ctl_refused(e), "{e}");
        let (a, b) = pair();
        let mut f = Fake { ctl: std::iter::once(ACTIVE).chain(std::iter::repeat_with(|| Err(e.to_string())).take(20)).collect(), rings_at: vec![START_MS + 4_000], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Failed, "{e}");
        assert!(ended_at(&f) > LOST_AFTER_MS, "{e}");
        assert_eq!(end_code(&f, b).as_deref(), Some(END_CTL_LOST), "{e}");
    }
}

#[test]
fn _8672_舊後台不敲門_照定時查詢收掉() {
    let (a, b) = pair();
    let mut f = Fake { ctl: vec![ACTIVE, Ok(Ctl::Gone)], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Gone);
    assert_eq!(ctl_offsets(&f), vec![0, tick(CTL_EVERY_MS)]);
    assert_eq!(ended_at(&f), tick(CTL_EVERY_MS));
    assert_eq!(end_code(&f, b).as_deref(), Some(END_SESSION_GONE));
}
