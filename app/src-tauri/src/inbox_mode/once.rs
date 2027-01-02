use super::{host_state::{Bad, HostState}, limit_notice, pull_once, rooms, roster_once, InboxCfg, InboxStore, MailApi};
use crate::bridge::core::{BridgeLog, InboxSelf};
use crate::heartbeat::now_ms;
use crate::file_lock::{try_exclusive, Held};
use crate::i18n::text;
use crate::relay::Relay;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAIL_ROUNDS: usize = 100;
const ROOM_ROUNDS: usize = 10;
const TURN_FILE: &str = "once.lock";
const MORE: &str = "still more to fetch";
const HELD_UP: &str = "the inbox only returns letters that are still open here";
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

    pub(super) fn lines(&self) -> Vec<String> {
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
        Bad::Other if e == HELD_UP => text(LANG, "inbox.once_why_held_up", &[]),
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
            return if store.held_up() { Err(HELD_UP.into()) } else { Ok(()) };
        }
    }
    Err(MORE.into())
}

async fn all_rooms<A: MailApi>(api: &A, store: &mut InboxStore, read: &mut rooms::Read, own: &InboxSelf, log: &(dyn Fn(&str) + Sync)) -> Result<(), String> {
    let iso = || crate::cli::iso(now_ms());
    for _ in 0..ROOM_ROUNDS {
        rooms::pull(api, store, read, &|at| own.who(at), now_ms(), &iso, log).await?;
        if !read.more && !store.more_in_book() {
            return Ok(());
        }
    }
    Err(MORE.into())
}

pub fn turn(once: bool, dir: &Path, say: &dyn Fn(&str)) -> Option<Option<Held>> {
    if !once {
        return Some(None);
    }
    match try_exclusive(&dir.join(TURN_FILE)) {
        Ok(Some(held)) => Some(Some(held)),
        Ok(None) => {
            say(&text(LANG, "inbox.once_busy", &[]));
            None
        }
        Err(e) => {
            elog!("[ASN] once.lock: {e}");
            Some(None)
        }
    }
}

pub async fn run_once<A: MailApi>(api: &A, mut store: InboxStore, cfg: &InboxCfg, log: &(dyn Fn(&str) + Sync)) -> Got {
    let mut host = HostState::begin_as(&cfg.dir, true);
    let (mut blocked, mut warned) = (None, false);
    let mut own = InboxSelf::new(&cfg.dir);
    let mut read = rooms::Read::load(&cfg.dir, log);
    store.keep_book_for_one_run(&cfg.ledger_home);
    roster_once(api, cfg, &mut blocked, &mut warned, &mut own, log).await;
    let mut mail = None;
    if !store.book_expected() {
        mail = Some(all_mail(api, &mut store, &mut host, cfg, log).await);
    }
    let rooms = all_rooms(api, &mut store, &mut read, &own, log).await;
    let mail = match mail {
        Some(mail) => mail,
        None => all_mail(api, &mut store, &mut host, cfg, log).await,
    };
    for (what, got) in [("pull", &mail), ("room pull", &rooms)] {
        if let Err(e) = got {
            log(&format!("{what} failed (once): {e}"));
        }
    }
    if mail.is_ok() && rooms.as_ref().is_err_and(|e| e != MORE) {
        host.note(&cfg.dir, now_ms(), &rooms);
    }
    limit_notice::tell(api, cfg, &mut limit_notice::Told::default(), log).await;
    Got { mail, rooms, listed: !warned }
}

pub(super) async fn say_here(relay: &Arc<Relay>, install: &crate::self_update::Install, log: &BridgeLog, work_dir: &Path) {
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
    if let Err(e) = crate::headless_acct::report_once(relay, log, &told, work_dir).await {
        elog!("[ASN] accounts not reported in this run: {e}");
    }
}

pub async fn receive(relay: Arc<Relay>, store: InboxStore, cfg: InboxCfg, log: Arc<BridgeLog>, install: crate::self_update::Install, work_dir: PathBuf, say: &(dyn Fn(&str) + Sync)) -> i32 {
    let lg = |m: &str| log.line(m);
    let (got, ()) = tokio::join!(run_once(&*relay, store, &cfg, &lg), say_here(&relay, &install, &log, &work_dir));
    got.lines().iter().for_each(|line| say(&crate::cloud_node::login_words(&work_dir, line)));
    got.code()
}
