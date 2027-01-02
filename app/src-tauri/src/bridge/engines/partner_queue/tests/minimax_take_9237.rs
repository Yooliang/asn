use super::*;
use crate::bridge::engines::acp_admin::{AcpAdmin, Take, Taken};
use crate::bridge::engines::acp_worker::SESSIONS_FILE;

const SID: &str = "mvs_4e52aa9c24e94a0dac05feab4a003243";

struct McodeEnv {
    allowed: PathBuf,
    vars: PathBuf,
}

impl QueueEnv for McodeEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let p = Profile { label: "MiniMax Code".into(), command: "node".into(), args: vec![format!("--env-file={}", self.vars.display()), fake_worker()], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        Ok(LaunchConfig { profiles: HashMap::from([("mcode".to_string(), p)]), cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.allowed.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

struct Rig {
    work: tempfile::TempDir,
    cwd: tempfile::TempDir,
    talks: tempfile::TempDir,
}

impl Rig {
    fn new() -> Rig {
        let t = || tempfile::tempdir().unwrap();
        Rig { work: t(), cwd: t(), talks: t() }
    }

    fn start(&self) -> AcpEngine {
        self.start_when(true)
    }

    fn start_when(&self, archive_read: bool) -> AcpEngine {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        std::mem::forget(rx);
        let vars = self.talks.path().join("vars");
        std::fs::write(&vars, format!("FAKE_ACP_LOAD=1\nFAKE_ACP_STATE='{}'\n", self.talks.path().display())).unwrap();
        let work = self.work.path();
        let ctx = EngineCtx {
            log: Arc::new(|_| {}),
            work_dir: work.to_path_buf(),
            home: work.to_path_buf(),
            agents_file: work.join("agents.json"),
            env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
            events: tx,
            notify: Arc::new(|_| {}),
            pids: PidBook::new(work),
            data_dir: None,
            handoff_dir: None,
        };
        let eng = AcpEngine::new(ctx, None);
        eng.set_queue_env(Arc::new(McodeEnv { allowed: self.cwd.path().to_path_buf(), vars }));
        eng.set_archive_checked(archive_read);
        eng.start();
        eng
    }

    async fn take(&self, eng: &AcpEngine, shown: &str) -> Result<Taken, String> {
        let (admin, shown, cwd) = (eng.acp_admin().unwrap(), shown.to_string(), self.cwd.path().display().to_string());
        tokio::task::spawn_blocking(move || admin.take(&Take { profile: "mcode", name: &shown, cwd: &cwd, session_id: SID })).await.unwrap()
    }

    fn partners(&self) -> Vec<(String, String)> {
        read_partners(&self.work.path().join(PARTNERS_FILE)).into_iter().map(|(name, profile, ..)| (name, profile)).collect()
    }

    fn book(&self) -> String {
        std::fs::read_to_string(self.work.path().join(SESSIONS_FILE)).unwrap_or_default()
    }

    fn has_talk(&self) {
        std::fs::write(self.talks.path().join(format!("{SID}.json")), r#"{"turns":2}"#).unwrap();
    }
}

#[tokio::test]
async fn _9237_接手後是一般的背景夥伴_接著同一段對話_重開_asn_還在() {
    let r = Rig::new();
    r.has_talk();
    let eng = r.start();
    assert_eq!(r.take(&eng, "MiniMax-專案").await, Ok(Taken { remembered: true }));
    let holder = |e: &AcpEngine| e.acp_admin().unwrap().session_holder(SID);
    assert_eq!(holder(&eng).as_deref(), Some("MiniMax-專案"));
    assert!(r.book().contains(SID));
    assert_eq!(r.partners(), [("MiniMax-專案".to_string(), "mcode".to_string())]);
    let same_name = Take { profile: "mcode", name: "minimax-專案", cwd: &r.cwd.path().display().to_string(), session_id: "mvs_f51bf52759d7468b80476be24a103e8b" };
    assert!(eng.acp_admin().unwrap().take(&same_name).unwrap_err().contains("已經有別的夥伴"), "撞名不把原本那位換掉");
    assert_eq!(holder(&eng).as_deref(), Some("MiniMax-專案"));
    eng.stop();
    let again = r.start();
    assert_eq!(holder(&again).as_deref(), Some("MiniMax-專案"));
    again.stop();
}

#[tokio::test]
async fn _9237_那段對話載入不了就撤掉_不偷偷開一段新的_也不留在名單和記錄裡() {
    let r = Rig::new();
    let eng = r.start();
    let why = r.take(&eng, "MiniMax-專案").await.unwrap_err();
    assert!(why.contains("載入那段對話失敗"), "{why}");
    assert!(!eng.acp_admin().unwrap().name_in_use("MiniMax-專案"));
    assert!(r.partners().is_empty());
    assert!(!r.book().contains(SID) && !r.book().contains("sess-"), "{}", r.book());
    eng.stop();
}

#[tokio::test]
async fn _9237_載入後程式自己結束_不用等一分鐘就說原因_也不留下來() {
    let r = Rig::new();
    std::fs::write(r.talks.path().join(format!("{SID}.json")), r#"{"turns":2,"quit":true}"#).unwrap();
    let eng = r.start();
    let from = std::time::Instant::now();
    assert!(r.take(&eng, "MiniMax-專案").await.is_err());
    assert!(from.elapsed() < std::time::Duration::from_secs(30), "{:?}", from.elapsed());
    assert!(!eng.acp_admin().unwrap().name_in_use("MiniMax-專案") && r.partners().is_empty() && !r.book().contains(SID));
    eng.stop();
}

#[tokio::test]
async fn _9237_名冊上有_還沒開著的夥伴_名字和對話都算它的_還在讀封存名單就先不接() {
    let r = Rig::new();
    r.has_talk();
    let eng = r.start();
    r.take(&eng, "MiniMax-專案").await.unwrap();
    eng.stop();
    let cwd = r.cwd.path().display().to_string();
    let other = Take { profile: "mcode", name: "另一位", cwd: &cwd, session_id: SID };
    let early = r.start_when(false);
    let told = early.acp_admin().unwrap().can_take(&other).unwrap_err();
    assert!(told.contains("稍後再試"), "{told}");
    early.stop();
    let roster = r.work.path().join(PARTNERS_FILE);
    std::fs::write(&roster, std::fs::read_to_string(&roster).unwrap().replace("\"mcode\"", "\"舊的那家\"")).unwrap();
    let late = r.start();
    let admin = late.acp_admin().unwrap();
    assert!(!admin.name_in_use("MiniMax-專案"), "這一位沒開起來");
    assert_eq!(admin.name_recorded("minimax-專案"), Ok(true));
    assert_eq!(admin.name_recorded("另一位"), Ok(false));
    let told = admin.can_take(&other).unwrap_err();
    assert!(told.contains("夥伴「MiniMax-專案」的"), "{told}");
    std::fs::write(&roster, "壞掉").unwrap();
    assert!(admin.name_recorded("另一位").is_err() && admin.can_take(&other).is_err(), "名冊讀不懂就不接");
    late.stop();
}

#[test]
fn _9237_同時記好幾位_一位都不會被蓋掉() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join(PARTNERS_FILE);
    std::thread::scope(|s| {
        for n in 0..16 {
            let file = &file;
            s.spawn(move || remember(file, &format!("第{n}位"), "mcode", "/p", &format!("acp-{n:032x}"), None).unwrap());
        }
    });
    assert_eq!(read_partners(&file).len(), 16);
}

#[tokio::test]
async fn _9237_先問能不能開_不行就照實說_什麼都還沒開() {
    let r = Rig::new();
    let eng = r.start();
    let admin = eng.acp_admin().unwrap();
    let cwd = r.cwd.path().display().to_string();
    let ask = |profile, cwd: &str| admin.can_take(&Take { profile, name: "MiniMax-專案", cwd, session_id: SID });
    assert_eq!(ask("mcode", &cwd), Ok(()));
    assert!(ask("沒有這個", &cwd).is_err());
    assert!(ask("mcode", &r.talks.path().display().to_string()).is_err(), "沒開放的資料夾");
    assert!(!admin.name_in_use("MiniMax-專案"));
    eng.stop();
}
