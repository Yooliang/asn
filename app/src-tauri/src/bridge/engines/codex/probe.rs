use super::{parse_version, run_codex, CodexBin, Inner, MIN_MINOR, TESTED_VERSION};
use crate::heartbeat::now_ms;
use std::sync::atomic::Ordering;
use std::sync::Arc;

const RETRY_MS: u64 = 60_000;
const RECHECK_OLD_MS: u64 = 10 * 60_000;

#[derive(Default)]
pub(super) struct Probe {
    asked: Option<CodexBin>,
    settled: bool,
    too_old: bool,
    settled_at_ms: u64,
    pub(super) retry_at_ms: u64,
    failure: Option<String>,
}

impl Probe {
    fn not_yet(&self, now: u64) -> bool {
        if self.settled {
            return !self.too_old || (now >= self.settled_at_ms && now - self.settled_at_ms < RECHECK_OLD_MS);
        }
        now < self.retry_at_ms && self.retry_at_ms - now <= RETRY_MS
    }

    fn look_at(&mut self, bin: CodexBin) {
        *self = Probe { asked: Some(bin), failure: self.failure.take(), ..Probe::default() };
    }

    fn settle(&mut self, now: u64, too_old: bool) {
        (self.settled, self.too_old, self.settled_at_ms) = (true, too_old, now);
    }

    fn news(&mut self, why: &str) -> bool {
        self.failure.replace(why.to_string()).as_deref() != Some(why)
    }
}

impl Inner {
    pub(super) fn bin(&self) -> CodexBin {
        self.bin.lock().unwrap().clone()
    }

    pub(super) async fn ensure_probed(self: &Arc<Self>) {
        let mut probe = self.probe.lock().await;
        if !self.home.is_dir() {
            return;
        }
        let Some(found) = (self.find)() else {
            self.usable.store(false, Ordering::SeqCst);
            probe.asked = None;
            return self.say(&mut probe, "這台找不到 codex；裝好之後會自動接上，不用重開".into());
        };
        if probe.asked.as_ref() != Some(&found) {
            *self.bin.lock().unwrap() = found.clone();
            probe.look_at(found.clone());
        } else if probe.not_yet(now_ms()) {
            return;
        }
        let version = match run_codex(&found, &["--version".to_string()], &self.cenv, &self.ctx.work_dir, 15_000).await {
            Err(e) => Err(format!("找不到可用的 codex（{e}）；隔一分鐘再試，原因沒變就不再記")),
            Ok(out) => parse_version(&out).ok_or_else(|| format!("codex --version 看不懂：{}；隔一分鐘再試，原因沒變就不再記", out.trim().chars().take(80).collect::<String>())),
        };
        let (major, minor, _, text) = match version {
            Ok(v) => v,
            Err(why) => {
                self.usable.store(false, Ordering::SeqCst);
                probe.retry_at_ms = now_ms() + RETRY_MS;
                return self.say(&mut probe, why);
            }
        };
        let too_old = major == 0 && minor < MIN_MINOR && !self.skip_version;
        probe.settle(now_ms(), too_old);
        if too_old {
            self.usable.store(false, Ordering::SeqCst);
            return self.say(&mut probe, format!("codex {text} 比已驗證的最低版本 0.{MIN_MINOR} 舊，Codex 引擎停用（codex update 或設 ASN_CODEX_SKIP_VERSION_CHECK=1 自負風險）"));
        }
        if text != TESTED_VERSION || probe.failure.take().is_some() {
            self.ctx.log(format!("codex {text}（已驗證版本 {TESTED_VERSION}）；名單或轉交若異常，先看 docs/archive/CODEX-ENGINE.md「版本穩定性」"));
        }
        if !self.usable.load(Ordering::SeqCst) {
            self.restore_outstanding();
            self.usable.store(true, Ordering::SeqCst);
        }
    }

    fn say(&self, probe: &mut Probe, why: String) {
        if probe.news(&why) {
            self.ctx.log(why);
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::super::{CodexEngine, Engine, EngineCtx};
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    fn codex_at(at: &Path, version: &str) {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, format!("#!/bin/sh\necho x >> '{}.runs'\necho 'codex-cli {version}'\n", at.display())).unwrap();
        std::fs::set_permissions(at, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    fn runs(at: &Path) -> usize {
        std::fs::read_to_string(format!("{}.runs", at.display())).unwrap_or_default().lines().count()
    }

    struct World {
        dir: tempfile::TempDir,
        found: Arc<Mutex<Option<PathBuf>>>,
        logs: Arc<Mutex<Vec<String>>>,
        engine: CodexEngine,
    }

    fn world() -> World {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().to_path_buf();
        let found: Arc<Mutex<Option<PathBuf>>> = Arc::default();
        let logs: Arc<Mutex<Vec<String>>> = Arc::default();
        let (l, f) = (logs.clone(), found.clone());
        let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
        let ctx = EngineCtx { log: Arc::new(move |m| l.lock().unwrap().push(m)), work_dir: at.clone(), home: at.clone(), agents_file: at.join("a.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: super::super::super::PidBook::new(&at), data_dir: None, handoff_dir: None };
        let find = Box::new(move || f.lock().unwrap().clone().map(|p| CodexBin { command: p.display().to_string(), pre: vec![] }));
        World { engine: CodexEngine::finding(ctx, find), dir, found, logs }
    }

    #[tokio::test]
    async fn asn_開著時才裝好_codex_也登入了_下一次更新名單就接上_不用重開() {
        let w = world();
        w.engine.probe().await;
        w.engine.probe().await;
        assert!(!w.engine.usable() && w.logs.lock().unwrap().is_empty(), "沒裝也沒登入過：不查、不寫紀錄");
        std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
        w.engine.probe().await;
        w.engine.probe().await;
        assert!(!w.engine.usable());
        assert_eq!(w.logs.lock().unwrap().len(), 1, "找不到只寫一次：{:?}", w.logs.lock().unwrap());
        assert!(w.engine.deliver("m1", "視窗", "信").is_err(), "還沒接上時信留著，不當成送到");
        let bin = w.dir.path().join("0.154.0").join("codex");
        codex_at(&bin, "0.154.0");
        *w.found.lock().unwrap() = Some(bin.clone());
        w.engine.probe().await;
        assert!(w.engine.usable());
        assert_eq!(w.engine.i.bin().command, bin.display().to_string(), "寄信與讀名單用的是剛裝好的那一份");
        w.engine.probe().await;
        assert_eq!(runs(&bin), 1, "同一份能用就不再問版本");
    }

    #[tokio::test]
    async fn 更新到新版換了資料夾_改用新的那份_舊的被清掉也不受影響() {
        let w = world();
        std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
        let (old, new) = (w.dir.path().join("0.154.0").join("codex"), w.dir.path().join("0.167.0").join("codex"));
        codex_at(&old, "0.154.0");
        *w.found.lock().unwrap() = Some(old.clone());
        w.engine.probe().await;
        assert!(w.engine.usable());
        codex_at(&new, "0.167.0");
        *w.found.lock().unwrap() = Some(new.clone());
        std::fs::remove_dir_all(old.parent().unwrap()).unwrap();
        w.engine.probe().await;
        assert!(w.engine.usable());
        assert_eq!(w.engine.i.bin().command, new.display().to_string());
        *w.found.lock().unwrap() = None;
        w.engine.probe().await;
        assert!(!w.engine.usable(), "移除了就停用");
    }

    #[tokio::test]
    async fn 版本太舊的那一份不會每次更新名單都再問_換一份才馬上再問() {
        let w = world();
        std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
        let (old, new) = (w.dir.path().join("a").join("codex"), w.dir.path().join("b").join("codex"));
        codex_at(&old, "0.10.0");
        *w.found.lock().unwrap() = Some(old.clone());
        for _ in 0..3 {
            w.engine.probe().await;
        }
        assert_eq!((w.engine.usable(), runs(&old)), (false, 1));
        w.engine.i.probe.lock().await.settled_at_ms -= RECHECK_OLD_MS;
        w.engine.probe().await;
        assert_eq!(runs(&old), 2, "同一個位置可能被就地更新，隔一段時間再問一次");
        codex_at(&new, "0.154.0");
        *w.found.lock().unwrap() = Some(new);
        w.engine.probe().await;
        assert!(w.engine.usable());
    }
}
