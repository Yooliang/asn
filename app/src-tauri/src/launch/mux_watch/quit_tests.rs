use super::*;
use crate::launch::mux_round::{run_round_stuck, Round, Sink, StuckGuard};
use crate::launch::mux::Disposal;
use crate::launch::mux_heartbeat::Hb;
use crate::launch::mux_watch::{ProcHandle, Tracker};
use crate::launch::watch_ledger::{write_state, Sealed};
use std::path::PathBuf;
use std::sync::Arc;

const M1: (u32, u64) = (100, 20_000_000);
const M2: (u32, u64) = (200, 30_000_000);

fn obs(live: Option<(u32, u64)>, partners: &[&str]) -> Observed {
    Observed { live, partners: partners.iter().map(|p| Member::from(*p)).collect(), ..Default::default() }
}

fn watching(rounds: &[Option<(u32, u64)>]) -> (tempfile::TempDir, PathBuf, Arc<WatchLedger>, Watch) {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let l = Arc::new(WatchLedger::new());
    let mut w = Watch::default();
    w.attach(l.clone());
    let at = crate::heartbeat::now_ms();
    for live in rounds {
        assert_eq!(w.tick(&obs(*live, &["甲"]), at), None, "前提：還沒下結論");
        write_state(&f, &mut w, at);
    }
    (d, f, l, w)
}

fn reported_next_start(f: &Path, live: Option<(u32, u64)>) -> Option<(Vec<String>, bool)> {
    let mut w = Watch::load(f, None);
    let now = crate::heartbeat::now_ms();
    let first = w.tick(&obs(live, &[]), now);
    first.or_else(|| w.tick(&obs(live, &[]), now + TICK_MS)).map(|i| (labels(&i.partners), i.resume))
}

fn kept_and_reported() -> Option<(Vec<String>, bool)> {
    Some((vec!["甲".to_string()], true))
}

#[test]
fn _1837_監看正在懷疑時按結束_紀錄留著_重開後報出來並接回() {
    let (d, f, l, _) = watching(&[Some(M1), None]);
    note_user_quit(d.path(), Some(&l), Some(None));
    assert_eq!(reported_next_start(&f, None), kept_and_reported());
}

#[test]
fn _1837_上一輪還活著_按結束那一刻已經不在_也留著() {
    let (d, f, l, _) = watching(&[Some(M1)]);
    note_user_quit(d.path(), Some(&l), Some(None));
    assert_eq!(reported_next_start(&f, None), kept_and_reported());
}

#[test]
fn _1837_舊服務中斷後已經起了新的_還是要報舊的那一次() {
    let (d, f, l, _) = watching(&[Some(M1)]);
    note_user_quit(d.path(), Some(&l), Some(Some(M2)));
    assert_eq!(reported_next_start(&f, Some(M2)), kept_and_reported());
}

#[test]
fn _1837_記著的服務還活著_照舊忘掉_就算上一輪正在懷疑() {
    for rounds in [&[Some(M1)][..], &[Some(M1), None][..]] {
        let (d, f, l, _) = watching(rounds);
        note_user_quit(d.path(), Some(&l), Some(Some(M1)));
        assert!(!f.exists());
        assert_eq!(reported_next_start(&f, None), None);
    }
}

#[test]
fn _1837_沒開終端服務模式_照舊刪掉() {
    let (d, f, l, _) = watching(&[Some(M1)]);
    note_user_quit(d.path(), Some(&l), None);
    assert!(!f.exists());
}

#[test]
fn _1837_已經報過事故的_不會因為留著紀錄再報一次() {
    let (d, f, l, mut w) = watching(&[Some(M1), None]);
    let now = crate::heartbeat::now_ms();
    assert!(w.tick(&obs(None, &[]), now).is_some(), "前提：這一輪已經報了");
    write_state(&f, &mut w, now);
    note_user_quit(d.path(), Some(&l), Some(None));
    assert!(!f.exists());
}

#[derive(Default)]
struct Late {
    resumed: std::cell::RefCell<Vec<Vec<String>>>,
    seal_after_write: Option<Arc<WatchLedger>>,
}

impl Sink for Late {
    fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
        None
    }
    fn event_text(&self, _pid: Option<u32>) -> Option<String> {
        if let Some(l) = &self.seal_after_write {
            l.seal(Sealed::KeptForNextStart);
        }
        None
    }
    fn record(&self, _line: &str) {}
    fn resume(&self, inc: &Incident) {
        self.resumed.borrow_mut().push(labels(&inc.partners));
    }
    fn dispose_stuck(&self, _expected: (u32, u64), _seq: u64) -> Disposal {
        Disposal::Done
    }
}

fn late_round(dir: &Path, w: &mut Watch, o: &Observed, crashed: &[(Member, i32)]) -> (bool, Vec<Vec<String>>) {
    round_with(dir, w, o, crashed, Late::default())
}

fn round_with(dir: &Path, w: &mut Watch, o: &Observed, crashed: &[(Member, i32)], sink: Late) -> (bool, Vec<Vec<String>>) {
    let file = dir.join(STATE_FILE);
    let ctx = Round { state_file: &file, work_dir: dir, uptime_secs: 600 };
    run_round_stuck(w, &mut Tracker::new(false), &mut StuckGuard::default(), o, &[], crashed, crate::heartbeat::now_ms(), &ctx, &sink);
    (read_notice(dir).is_some() || read_crash_notice(dir).is_some(), sink.resumed.into_inner())
}

fn stuck(live: (u32, u64)) -> Observed {
    Observed { hb: Hb::Stale { secs: 120 }, hb_at: Some((live, 50)), ..obs(Some(live), &["甲"]) }
}

#[test]
fn _1837_結束時還在跑的那一輪才下結論_留給下次開啟報_同一次中斷只報一次() {
    for late in [obs(None, &[]), stuck(M1)] {
        let (d, f, l, mut w) = watching(&[Some(M1), None]);
        note_user_quit(d.path(), Some(&l), Some(None));
        assert_eq!(late_round(d.path(), &mut w, &late, &[]), (false, vec![]), "這次不報、不接回");
        assert_eq!(reported_next_start(&f, None), kept_and_reported(), "下次開啟報");
    }
}

#[test]
fn _1837_紀錄已經忘掉_還在跑的那一輪照舊報_不會兩邊都沒報() {
    let (d, f, l, mut w) = watching(&[Some(M1)]);
    note_user_quit(d.path(), Some(&l), Some(Some(M1)));
    assert_eq!(late_round(d.path(), &mut w, &stuck(M1), &[]), (true, vec![vec!["甲".to_string()]]));
    assert!(!f.exists());
}

#[test]
fn _1837_紀錄留給下次_只有夥伴自己當掉的那一種照舊當場報() {
    let (d, _f, l, mut w) = watching(&[Some(M1)]);
    note_user_quit(d.path(), Some(&l), Some(None));
    let gone = Member::from("甲");
    assert_eq!(late_round(d.path(), &mut w, &obs(Some(M1), &[]), &[(gone, 1)]).0, true);
}

#[test]
fn _1837_這一輪的結論已經寫進檔案才封存_照舊當場報() {
    let (d, f, l, mut w) = watching(&[Some(M1), None]);
    let sink = Late { seal_after_write: Some(l), ..Late::default() };
    assert_eq!(round_with(d.path(), &mut w, &obs(None, &[]), &[], sink), (true, vec![vec!["甲".to_string()]]));
    assert_eq!(reported_next_start(&f, None), None, "檔案裡已經沒有這一次，下次不會報");
}
