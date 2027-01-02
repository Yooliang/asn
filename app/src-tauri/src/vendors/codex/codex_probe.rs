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
            return self.say(&mut probe, crate::i18n::text("zh-Hant", "engine.codex_not_here", &[]));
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
            if !probe.news(&text) {
                return;
            }
            return self.ctx.log(format!("codex {text} 比已驗證的最低版本 0.{MIN_MINOR} 舊，Codex 引擎停用（codex update 或設 ASN_CODEX_SKIP_VERSION_CHECK=1 自負風險）"));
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
#[path = "codex_probe_tests.rs"]
mod tests;
