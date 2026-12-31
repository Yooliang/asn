use super::*;

const ACTIVE: Result<Ctl, String> = Ok(Ctl::Active { paused: false, viewer_stale: false });
const PAUSED: Result<Ctl, String> = Ok(Ctl::Active { paused: true, viewer_stale: false });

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
    for refused in ["term_view_pending HTTP 401 unauthorized", "term_view_pending HTTP 401 tenant_inactive"] {
        let (a, b) = pair();
        let mut f = Fake { ctl: vec![ACTIVE, Err(refused.into())], ..fake() };
        assert_eq!(run_t(&session(), a, &mut f), End::Gone, "{refused}");
        assert_eq!(ended_at(&f), tick(CTL_EVERY_MS), "查到被拒的那一輪就停，不等 {LOST_AFTER_MS} 毫秒");
        assert_eq!(end_code(&f, b).as_deref(), Some(END_SESSION_GONE));
        assert!(f.logs.iter().any(|l| l.contains("end ctl_refused")), "{:?}", f.logs);
    }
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

#[test]
fn _8672_輪詢交給串流的port_門鈴每響一聲當輪查一次_其餘照原本的port() {
    let (a, b) = pair();
    let bell = CtlBell::default();
    bell.ring();
    let mut p = BellPort { port: Fake { ctl: vec![ACTIVE, ACTIVE, Ok(Ctl::Gone)], rings_at: vec![START_MS + 8_000], ..fake() }, ear: bell.ear() };
    assert!(!p.ctl_rang(), "起觀看之前響的不算");
    bell.ring();
    bell.ring();
    assert!(p.ctl_rang(), "響了要查");
    assert!(!p.ctl_rang(), "連響兩聲也只多查一次");
    bell.ring();
    assert_eq!(run_t(&session(), a, &mut p), End::Gone);
    assert_eq!(ctl_offsets(&p.port), vec![0, 8_000, tick(8_000 + CTL_EVERY_MS)], "輪詢的門鈴併進第一次查，原本 port 自己的也算");
    assert_eq!(end_code(&p.port, b).as_deref(), Some(END_SESSION_GONE), "結束訊號照原本的 port 送");
    assert!(!p.port.sent.is_empty() && p.port.calls.contains(&"watching=true".to_string()) && p.port.logs.iter().any(|l| l.contains("end gone")));
}

#[test]
fn _8672_輪詢交給串流的port_打字照原本的port收() {
    struct Typing(Fake);
    impl TPort for Typing {
        fn window_ok(&mut self) -> bool {
            self.0.window_ok()
        }
        fn window_gone(&mut self) -> bool {
            false
        }
        fn notify(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn set_watching(&mut self, on: bool) {
            self.0.set_watching(on)
        }
        fn frame(&mut self) -> Result<Frame, String> {
            self.0.frame()
        }
        fn ctl(&mut self) -> Result<Ctl, String> {
            self.0.ctl()
        }
        fn send(&mut self, wire: &str) -> Result<(), String> {
            self.0.send(wire)
        }
        fn stop_requested(&mut self) -> bool {
            false
        }
        fn allowed(&mut self) -> bool {
            true
        }
        fn now_ms(&mut self) -> u64 {
            self.0.now
        }
        fn sleep_ms(&mut self, ms: u64) {
            self.0.now += ms;
        }
        fn log(&mut self, line: &str) {
            self.0.log(line)
        }
        fn input(&mut self, now_ms: u64) -> Result<Option<u64>, End> {
            if now_ms >= START_MS + 4_000 {
                Err(End::InputIdle)
            } else {
                Ok(Some(3))
            }
        }
    }
    let (a, _) = pair();
    let mut p = BellPort { port: Typing(fake()), ear: CtlBell::default().ear() };
    assert_eq!(run_t(&session(), a, &mut p), End::InputIdle);
}

#[test]
fn _8672_門鈴和原本port同一輪都響_這輪查一次_兩邊都算聽過_下一輪不再多查() {
    let bell = CtlBell::default();
    let mut p = BellPort { port: Fake { rings_at: vec![START_MS], ..fake() }, ear: bell.ear() };
    bell.ring();
    assert!(p.ctl_rang(), "同一輪兩邊都響，這輪查");
    assert!(!p.ctl_rang(), "兩邊都聽過了，下一輪不再多查");
    let (a, _) = pair();
    let bell = CtlBell::default();
    let mut p = BellPort { port: Fake { rings_at: vec![START_MS], stop_at_ms: Some(START_MS + 20_000), ..fake() }, ear: bell.ear() };
    bell.ring();
    assert_eq!(run_t(&session(), a, &mut p), End::TargetEnded);
    assert_eq!(ctl_offsets(&p.port), vec![0, tick(CTL_EVERY_MS)], "一聲門鈴只讓串流多查一次，之後照定時查");
}

#[test]
fn _8672_同時有兩筆觀看_一聲門鈴兩條串流各查一次() {
    let bell = CtlBell::default();
    let (mut one, mut two) = (bell.ear(), bell.ear());
    bell.ring();
    assert!(one.take(), "第一條聽到");
    assert!(two.take(), "第二條也聽到，不會被第一條吃掉");
    assert!(!one.take() && !two.take(), "各自只算一次");
    let mut late = bell.ear();
    bell.ring();
    assert!(late.take() && one.take() && two.take(), "後來才開的那條也聽得到之後的門鈴");
}

#[test]
fn _8726_門鈴響了當輪查到暫停就停送_再響查到繼續就恢復_不等定時查詢() {
    let (a, _) = pair();
    let mut f = Fake { ctl: vec![ACTIVE, PAUSED, ACTIVE], rings_at: vec![START_MS + 4_000, START_MS + 10_000], stop_at_ms: Some(START_MS + 14_000), ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::TargetEnded);
    assert_eq!(ctl_offsets(&f), vec![0, 4_000, 10_000], "兩聲門鈴各當輪查一次");
    let per = |ms: u64| (ms / FRAME_EVERY_MS) as u32;
    assert_eq!(f.reads, per(4_000) + per(14_000 - 10_000), "暫停那段（4 到 10 秒）不讀畫面，繼續的那一輪起照常讀");
    let mut old = Fake { ctl: vec![ACTIVE, PAUSED, ACTIVE], stop_at_ms: Some(START_MS + 14_000), ..fake() };
    let (a, _) = pair();
    assert_eq!(run_t(&session(), a, &mut old), End::TargetEnded);
    assert_eq!((ctl_offsets(&old), old.reads), (vec![0], per(14_000)), "沒有門鈴：照定時查詢，期間照常送");
}
