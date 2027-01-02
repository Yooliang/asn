use super::*;
use crate::bridge::engines::acp_missed::{to_tell, Told, MISSED_FILE};

const PID: &str = "p_0000000000000000000a";

struct Desk {
    work: tempfile::TempDir,
    cwd: tempfile::TempDir,
    env: Arc<FakeEnv>,
}

impl Desk {
    fn new() -> Desk {
        let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let env = env_for(cwd.path());
        Desk { work, cwd, env }
    }

    async fn run(&self, fail: bool, line: Option<String>) -> AcpEngine {
        let (eng, seen) = model_engine(self.work.path(), &self.env, Arc::new(AtomicBool::new(false)), fail);
        if let Some(line) = line {
            std::fs::write(self.work.path().join(QUEUE_FILE), format!("{line}\n")).unwrap();
            eng.poll();
        }
        wait_for(|| !seen.lock().unwrap().is_empty()).await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        eng
    }

    async fn run_until(&self, fail: bool, line: Option<String>, settled: impl Fn(&Desk) -> bool) -> AcpEngine {
        let eng = self.run(fail, line).await;
        wait_for(|| settled(self)).await;
        eng
    }

    fn line(&self, model: Option<&str>, here: bool) -> String {
        let queue = self.work.path().join(QUEUE_FILE);
        crate::launch::local::enqueue_background(self.work.path(), "gemini", "小雙", &self.cwd.path().to_string_lossy(), model, here).unwrap();
        let line = std::fs::read_to_string(&queue).unwrap().trim().to_string();
        std::fs::remove_file(queue).unwrap();
        line
    }

    fn key(&self) -> String {
        newest_key(self.work.path()).unwrap().as_str().to_string()
    }

    fn told(&self) -> Vec<(String, String)> {
        let row = json!([{ "engine": "gemini", "worker_id": self.key(), "partner_id": PID }]);
        std::fs::write(self.work.path().join("partner-directory.json"), json!({ "version": 1, "partners": {}, "sessions": {}, "workers": row }).to_string()).unwrap();
        to_tell(self.work.path())
            .into_iter()
            .map(|Told { key, partner_id, wanted, used }| {
                assert_eq!((key, partner_id.to_string()), (self.key(), PID.to_string()));
                (wanted, used)
            })
            .collect()
    }

    fn noted(&self) -> bool {
        std::fs::read_to_string(self.work.path().join(MISSED_FILE)).is_ok_and(|t| t.contains("wanted"))
    }
}

fn pair(a: &str, b: &str) -> Vec<(String, String)> {
    vec![(a.into(), b.into())]
}

#[tokio::test]
async fn _9262_選的型號沒起來_當下不說_重開後用別的起來才說_只說到畫面收下為止() {
    let d = Desk::new();
    let line = d.line(Some("m-new"), true);
    d.run_until(true, Some(line), Desk::noted).await.stop();
    assert!(d.told().is_empty(), "還沒重開，不多說");
    d.run(true, None).await.stop();
    assert!(d.told().is_empty(), "重開後也沒起來，還不能說這次用什麼");
    record(d.work.path(), &d.key(), "m-old");
    d.run_until(false, None, |d| !d.told().is_empty()).await.stop();
    assert_eq!(d.told(), pair("m-new", "m-old"));
    d.run(false, None).await.stop();
    assert_eq!(d.told(), pair("m-new", "m-old"), "畫面還沒收下就再重開，不能不見");
    crate::bridge::engines::acp_missed::clear(d.work.path(), &d.key()).unwrap();
    d.run(false, None).await.stop();
    assert!(d.told().is_empty(), "說過一次就不再說");
}

#[tokio::test]
async fn _9262_重開後用的是預設型號_讀不到名字就留空() {
    let d = Desk::new();
    let line = d.line(Some("m-new"), true);
    d.run_until(true, Some(line), Desk::noted).await.stop();
    d.run_until(false, None, |d| !d.told().is_empty()).await.stop();
    assert_eq!(d.told(), pair("m-new", ""));
}

#[tokio::test]
async fn _9262_一次就起來_沒選型號_從別台開的都不說() {
    for (fail, model, here) in [(false, Some("m-new"), true), (true, None, true), (true, Some("m-new"), false)] {
        let d = Desk::new();
        let line = d.line(model, here);
        d.run(fail, Some(line)).await.stop();
        assert!(!d.noted(), "{fail} {model:?} {here}");
        record(d.work.path(), &d.key(), "m-old");
        d.run(false, None).await.stop();
        assert!(d.told().is_empty(), "{fail} {model:?} {here}");
    }
}

#[tokio::test]
async fn _9262_重開後用的就是原本選的_不說也不留記錄() {
    let d = Desk::new();
    let line = d.line(Some("m-new"), true);
    d.run_until(true, Some(line), Desk::noted).await.stop();
    record(d.work.path(), &d.key(), "m-new");
    d.run_until(false, None, |d| !d.noted()).await.stop();
    assert!(d.told().is_empty());
}

#[tokio::test]
async fn _9262_同名重開一位_舊的那位不留記錄() {
    let d = Desk::new();
    let line = d.line(Some("m-new"), true);
    let eng = d.run_until(true, Some(line), Desk::noted).await;
    let old = d.key();
    std::fs::write(d.work.path().join(QUEUE_FILE), format!("{}\n", d.line(None, true))).unwrap();
    eng.poll();
    wait_for(|| d.key() != old && !d.noted()).await;
    eng.stop();
}

#[test]
fn _9262_較新版本寫的檔不動_壞檔當沒有() {
    use crate::bridge::engines::acp_missed::note;
    let d = tempfile::tempdir().unwrap();
    let (file, key) = (d.path().join(MISSED_FILE), WorkerKey::new("k1").unwrap());
    let newer = json!({ "version": 2, "missed": [] }).to_string();
    std::fs::write(&file, &newer).unwrap();
    assert!(note(d.path(), &key, "m-new").is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), newer);
    std::fs::write(&file, "{壞").unwrap();
    note(d.path(), &key, "m-new").unwrap();
    assert!(std::fs::read_to_string(&file).unwrap().contains("m-new"));
}
