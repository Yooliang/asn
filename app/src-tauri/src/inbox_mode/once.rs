use super::{host_state::{Bad, HostState}, pull_once, rooms, roster_once, InboxCfg, InboxStore, MailApi};
use crate::bridge::core::{BridgeLog, InboxSelf};
use crate::heartbeat::now_ms;
use crate::i18n::text;
use crate::relay::Relay;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAIL_ROUNDS: usize = 100;
const MORE: &str = "still more mail in the box";
const LANG: &str = "zh-Hant";

#[derive(Debug, PartialEq)]
pub struct Got {
    pub mail: Result<(), String>,
    pub rooms: Result<(), String>,
    pub listed: bool,
}

impl Got {
    fn code(&self) -> i32 {
        i32::from(self.mail.is_err() || self.rooms.is_err())
    }

    fn lines(&self) -> Vec<String> {
        let mut whys: Vec<String> = [&self.mail, &self.rooms].into_iter().filter_map(|got| got.as_ref().err()).map(|e| reason(e)).collect();
        whys.dedup();
        let mut out: Vec<String> = whys.iter().map(|why| text(LANG, "inbox.once_failed", &[("why", why)])).collect();
        if !out.is_empty() {
            out.push(text(LANG, "inbox.once_retry", &[]));
            return out;
        }
        out.push(text(LANG, "inbox.once_done", &[]));
        if !self.listed {
            out.push(text(LANG, "inbox.once_roster_failed", &[]));
        }
        out
    }
}

fn reason(e: &str) -> String {
    match Bad::of(e) {
        Bad::Paused => crate::relay::TENANT_INACTIVE_TEXT.into(),
        Bad::Login => text(LANG, "inbox.once_why_login", &[]),
        Bad::Write => text(LANG, "inbox.once_why_write", &[]),
        Bad::Other if e == MORE => text(LANG, "inbox.once_why_more", &[]),
        Bad::Other => text(LANG, "inbox.once_why_offline", &[]),
    }
}

async fn all_mail<A: MailApi>(api: &A, store: &mut InboxStore, host: &mut HostState, cfg: &InboxCfg, log: &(dyn Fn(&str) + Sync)) -> Result<(), String> {
    let iso = || crate::cli::iso(now_ms());
    for _ in 0..MAIL_ROUNDS {
        let got = pull_once(api, store, &iso, log).await;
        host.note(&cfg.dir, now_ms(), &got);
        store.wipe_book_if_removed(&got, log).await;
        if got? == 0 {
            return Ok(());
        }
    }
    Err(MORE.into())
}

pub async fn run_once<A: MailApi>(api: &A, mut store: InboxStore, cfg: &InboxCfg, log: &(dyn Fn(&str) + Sync)) -> Got {
    let iso = || crate::cli::iso(now_ms());
    let mut host = HostState::begin_as(&cfg.dir, true);
    let (mut blocked, mut warned) = (None, false);
    let mut own = InboxSelf::new(&cfg.dir);
    let mut read = rooms::Read::load(&cfg.dir, log);
    store.keep_book(&cfg.ledger_home);
    roster_once(api, cfg, &mut blocked, &mut warned, &mut own, log).await;
    let mut mail = None;
    if !store.book_expected() {
        mail = Some(all_mail(api, &mut store, &mut host, cfg, log).await);
    }
    let rooms = rooms::pull(api, &mut store, &mut read, &|at| own.who(at), now_ms(), &iso, log).await.map(|_| ());
    let mail = match mail {
        Some(mail) => mail,
        None => all_mail(api, &mut store, &mut host, cfg, log).await,
    };
    for (what, got) in [("pull", &mail), ("room pull", &rooms)] {
        if let Err(e) = got {
            log(&format!("{what} failed (once): {e}"));
        }
    }
    Got { mail, rooms, listed: !warned }
}

pub(super) async fn say_here(relay: &Arc<Relay>, install: &crate::self_update::Install, log: &BridgeLog, work_dir: &std::path::Path) {
    relay.report_presence(env!("CARGO_PKG_VERSION"), Duration::from_secs(10)).await;
    if relay.presence_reported() {
        install.after_report(relay).await;
        if relay.take_update_request() {
            relay.report_update_result(false, &text(LANG, "inbox.once_no_remote_update", &[])).await;
        }
        relay.report_unsure_update().await;
        crate::relay::refuse_remote_requests(relay).await;
    }
    let told = Mutex::new(crate::acct_remote::ReportLog::new());
    let _ = crate::headless_acct::report_once(relay, log, &told, work_dir).await;
}

pub async fn receive(relay: Arc<Relay>, store: InboxStore, cfg: InboxCfg, log: Arc<BridgeLog>, install: crate::self_update::Install, work_dir: PathBuf, say: &(dyn Fn(&str) + Sync)) -> i32 {
    let lg = |m: &str| log.line(m);
    let (got, ()) = tokio::join!(run_once(&*relay, store, &cfg, &lg), say_here(&relay, &install, &log, &work_dir));
    got.lines().iter().for_each(|line| say(line));
    got.code()
}
