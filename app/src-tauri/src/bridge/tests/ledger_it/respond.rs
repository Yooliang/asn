use super::*;

const ME: &str = "T-linux";
const SEAT: &str = "n:T/T-linux";

async fn respond_paired() -> H {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    core.cfg.respond = Some(ME.into());
    core.cfg.default_agent = String::new();
    core.refresh_roster(T0).await;
    let mut h = H { core, fr, sink, work, sessions };
    h.fr.pair(&[(SEAT, ME)]);
    h.core.pull("startup", T0).await;
    h
}

async fn asked(h: &mut H, n: u32, at: u64) {
    h.fr.say_to(SEAT, u64::from(n), letter(n, json!({ "to_agent": ME })));
    h.core.pull("poll", at).await;
}

fn told_sender(h: &H, n: u32) -> bool {
    h.fr.sent().iter().any(|m| m["reply_to"] == json!(uid(n)))
}

#[tokio::test]
async fn _5162_自動回信_這一輪沒寫出回答_只有帳本記了回過_不說沒回答() {
    for replied in [false, true] {
        let mut h = respond_paired().await;
        asked(&mut h, 1, T0 + 1).await;
        assert_eq!(h.said().len(), 1, "交給自動回信視窗了");
        if replied {
            h.answered_in_ledger(SEAT, 1, T0 + 2);
        }
        h.core.on_worker_line(res("好的"), T0 + 1_000).await;
        for at in [2_000, 70_000, 140_000] {
            h.core.tick(T0 + at).await;
        }
        assert_eq!(told_sender(&h, 1), !replied, "{replied}：{:?}", h.fr.sent());
    }
}

#[tokio::test]
async fn _5162_自動回信_程式中途結束_只有帳本記了回過的不再交() {
    let mut h = respond_paired().await;
    for n in [1, 2] {
        asked(&mut h, n, T0 + u64::from(n)).await;
    }
    h.answered_in_ledger(SEAT, 2, T0 + 5);
    let before = h.said().len();
    h.core.on_worker_line(WorkerLine::Exited(Some(1)), T0 + 20).await;
    h.core.tick(T0 + 30).await;
    h.core.on_worker_line(WorkerLine::Started(2), T0 + 100).await;
    let again = h.said()[before..].to_vec();
    assert!(again.iter().any(|t| t.contains(&uid(1))) && !again.iter().any(|t| t.contains(&uid(2))), "{again:?}");
    assert!(!told_sender(&h, 2), "{:?}", h.fr.sent());
}
