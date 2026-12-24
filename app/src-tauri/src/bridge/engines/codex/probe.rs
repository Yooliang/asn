use super::{parse_version, run_codex, CodexBin, Inner, MIN_MINOR, TESTED_VERSION};
use crate::heartbeat::now_ms;
use std::sync::atomic::Ordering;

const RETRY_SAME_MS: u64 = 10 * 60_000;

impl Inner {
    pub(super) fn bin(&self) -> CodexBin {
        self.bin.lock().unwrap().clone()
    }

    pub(super) async fn ensure_probed(&self) {
        let mut last = self.probed.lock().await;
        if !self.home.is_dir() {
            return;
        }
        let Some(found) = (self.find)() else {
            self.usable.store(false, Ordering::SeqCst);
            *last = None;
            self.once("no-codex", "這台找不到 codex；裝好之後會自動接上，不用重開".into());
            return;
        };
        let usable = self.usable.load(Ordering::SeqCst);
        if last.as_ref().is_some_and(|(bin, at)| *bin == found && (usable || now_ms().saturating_sub(*at) < RETRY_SAME_MS)) {
            return;
        }
        let ok = self.version_ok(&found).await;
        *self.bin.lock().unwrap() = found.clone();
        self.usable.store(ok, Ordering::SeqCst);
        *last = Some((found, now_ms()));
    }

    async fn version_ok(&self, bin: &CodexBin) -> bool {
        let out = match run_codex(bin, &["--version".to_string()], &self.cenv, &self.ctx.work_dir, 15_000).await {
            Ok(out) => out,
            Err(e) => {
                self.ctx.log(format!("找不到可用的 codex（{e}）；Codex 引擎停用"));
                return false;
            }
        };
        let Some((major, minor, _, text)) = parse_version(&out) else {
            self.ctx.log(format!("codex --version 看不懂：{}", out.trim().chars().take(80).collect::<String>()));
            return false;
        };
        if major == 0 && minor < MIN_MINOR && !self.skip_version {
            self.ctx.log(format!("codex {text} 比已驗證的最低版本 0.{MIN_MINOR} 舊，Codex 引擎停用（codex update 或設 ASN_CODEX_SKIP_VERSION_CHECK=1 自負風險）"));
            return false;
        }
        if text != TESTED_VERSION {
            self.ctx.log(format!("codex {text}（已驗證版本 {TESTED_VERSION}）；名單或轉交若異常，先看 docs/archive/CODEX-ENGINE.md「版本穩定性」"));
        }
        true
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
        w.engine.i.probed.lock().await.as_mut().unwrap().1 -= RETRY_SAME_MS;
        w.engine.probe().await;
        assert_eq!(runs(&old), 2, "同一個位置可能被就地更新，隔一段時間再問一次");
        codex_at(&new, "0.154.0");
        *w.found.lock().unwrap() = Some(new);
        w.engine.probe().await;
        assert!(w.engine.usable());
    }
}
