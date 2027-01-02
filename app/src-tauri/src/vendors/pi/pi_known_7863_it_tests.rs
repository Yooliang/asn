use super::*;
use crate::bridge::engines::{self, EngineCtx, PidBook};
use crate::bridge::known::{Known, KNOWN_FILE};
use crate::launch::auto_resume::pick;

const SID: &str = "01a19067-d6cf-72d2-8995-c9e714ffa73b";
const CLAUDE_FLAG: &str = "--permission-mode";

async fn known_after_round(asn_opened: bool) -> (tempfile::TempDir, u64) {
    let fr = FakeRelay::start();
    let (work, home, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let now = crate::heartbeat::now_ms();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
        work_dir: work.path().to_path_buf(),
        home: home.path().to_path_buf(),
        agents_file: work.path().join("agents.json"),
        env: Arc::new(vec![]),
        events: tokio::sync::mpsc::unbounded_channel().0,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work.path()),
        data_dir: None,
        handoff_dir: None,
    };
    let set = engines::build(&ctx, Some("pi")).expect("有載入 pi 引擎");
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), now);
    core.window_probe = Some(Arc::new(move |_| (asn_opened, vec![CLAUDE_FLAG.into(), "auto".into()])));
    core.set_engines(set.clone());
    let dir = home.path().join(".asn").join("pi-windows");
    std::fs::create_dir_all(&dir).unwrap();
    let rec = json!({ "v": 1, "engine": "pi", "ext": 5, "sessionId": SID, "name": "pi-demo", "pid": std::process::id(), "cwd": "D:/g/demo", "state": "idle", "at": now });
    std::fs::write(dir.join(format!("{SID}.json")), rec.to_string()).unwrap();
    set.refresh_all().await;
    core.refresh_roster(now).await;
    set.stop();
    (work, now)
}

fn picked(work: &std::path::Path, now: u64) -> Vec<String> {
    let k = Known::load(&work.join(KNOWN_FILE), now);
    pick(k.entries(), Some(1), Some(100_000_000_000), true, false, &k.archived_ids()).into_iter().map(|e| e.name).collect()
}

#[tokio::test]
async fn _7863_名單上的_pi_記下對話編號與資料夾_重開機後挑得到() {
    let (work, now) = known_after_round(true).await;
    let k = Known::load(&work.path().join(KNOWN_FILE), now);
    let e = k.entries().into_iter().find(|e| e.facts.session == SID).expect("記進認得的夥伴");
    assert_eq!((e.engine.as_str(), e.facts.session.as_str(), e.facts.cwd.as_str(), e.facts.asn_opened), ("pi", SID, "D:/g/demo", true));
    assert!(e.facts.perm.is_empty(), "Claude 的權限旗標不記到 pi 身上");
    assert_eq!(k.mode_of(SID), None);
    assert_eq!(k.home_of(SID, e.id.as_ref().unwrap()), None, "記了會讓喚醒走成開 Claude");
    assert_eq!(picked(work.path(), now), ["pi-demo"]);
}

#[tokio::test]
async fn _7863_本人自己在終端機開的_pi_不接回() {
    let (work, now) = known_after_round(false).await;
    assert!(picked(work.path(), now).is_empty());
}
