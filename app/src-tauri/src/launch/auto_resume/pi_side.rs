use super::super::pi_reopen::{open_once, NotOpened, Opened, Steps};
use super::super::config::{check_launch, LaunchConfig, LaunchReq};
use super::super::opening::{self, Opener};
use super::super::switch::Os;
use super::KnownEntry;
use crate::bridge::engines::pi_session;
use std::path::{Path, PathBuf};

const PI: &str = "pi";
pub(super) const NOT_SEEN: &str = "pi 開了，但一直沒看到它上線，可能卡在啟動，或 ASN 的 pi 擴充沒載入，請到它的視窗看一下";
const NO_FILE: &str = "找不到原本的對話紀錄，請手動喚醒";
const NO_PI: &str = "這台電腦的啟動設定裡沒有 pi";
const FOLDER_GONE: &str = "原本的工作資料夾已經不存在或不能用";

pub(super) fn is_pi(e: &KnownEntry) -> bool {
    e.engine == PI
}

pub(super) fn resumable(engine: &str) -> bool {
    engine == "claude" || engine == PI
}

pub(super) fn without_login_first(mut entries: Vec<KnownEntry>) -> Vec<KnownEntry> {
    let first = entries.len().min(super::MAX_ENTRIES);
    entries[..first].sort_by_key(|e| e.engine == "claude");
    entries
}

type Seen = Vec<(String, Option<String>)>;
type OpenFn<'a> = dyn Fn(&LaunchConfig, &str, &str, &str, bool) -> Result<u32, String> + 'a;

pub(super) struct Pi<'a> {
    pub os: &'a dyn Os,
    pub home: PathBuf,
    pub agent_dir: PathBuf,
    pub open: &'a OpenFn<'a>,
    pub parked: &'a dyn Fn() -> bool,
    pub claude: &'a dyn Fn() -> Seen,
}

impl Pi<'static> {
    pub fn real() -> Pi<'static> {
        Pi {
            os: &super::super::switch::RealOs,
            home: crate::identity::home_dir(),
            agent_dir: pi_session::agent_dir(),
            open: &super::super::local::start_pi_session,
            parked: &super::super::win_term::take_parked,
            claude: &super::super::resume_name::live_windows_real,
        }
    }
}

impl Pi<'_> {
    pub fn online(&self, e: &KnownEntry, now: u64) -> bool {
        pi_session::registered(self.os, &self.home, &e.facts.session, now).is_some()
    }

    pub fn starting(&self, e: &KnownEntry, opened: Option<u32>) -> bool {
        opened.is_some_and(|pid| self.os.alive(pid)) || pi_session::find(&self.agent_dir, &e.facts.session).is_some_and(|f| pi_session::held_by_process(self.os, &pi_session::file_arg(&f)))
    }

    pub fn live(&self, e: &KnownEntry, now: u64) -> bool {
        self.online(e, now) || self.starting(e, None)
    }

    pub fn launch(&self, config: &LaunchConfig, e: &KnownEntry, now: u64) -> Result<Option<u32>, String> {
        let sid = e.facts.session.as_str();
        let found = pi_session::find(&self.agent_dir, sid).ok_or_else(|| pi_session::no_record_reason(&self.agent_dir, sid).unwrap_or(NO_FILE).to_string())?;
        if !config.profiles.contains_key(PI) {
            return Err(NO_PI.into());
        }
        if !Path::new(&found.cwd).is_dir() {
            return Err(FOLDER_GONE.into());
        }
        let mut req = LaunchReq { profile: PI, name: &e.name, cwd: found.cwd.clone() };
        check_launch(config, &mut req, &[], now)?;
        if super::super::awaiting::real_holds_name(&e.name, false) {
            return Err(super::super::awaiting::name_taken_msg(&e.name));
        }
        let mut seen = (self.claude)();
        seen.extend(pi_session::open_windows(self.os, &self.home, now).into_iter().map(|w| (w.name, w.session_id)));
        super::super::resume_name::ensure_name_free(&seen, &e.name, sid)?;
        let file = pi_session::file_arg(&found);
        let who = || Opener::of(e.id.as_ref());
        let opened = open_once(&Steps {
            claim: &|| opening::claim(sid, who()),
            open: &|| (self.open)(config, &e.name, &req.cwd, &file, e.facts.hidden),
            parked: self.parked,
            release: &|| opening::release(sid, who()),
        });
        match opened {
            Ok(Opened::Window(pid)) => Ok(Some(pid)),
            Ok(Opened::Parked(_)) => Ok(None),
            Err(NotOpened::Busy) => Err(opening::BUSY.into()),
            Err(NotOpened::Failed(why)) => Err(why),
        }
    }
}

#[cfg(test)]
mod tests;
