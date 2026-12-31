use crate::bridge::known::{same_boot, Known, KnownEntry, WindowFacts, KNOWN_FILE};
use crate::launch::auto_resume::codex;
use crate::partner::id::PartnerId;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Mutex;

pub const LIST_FILE: &str = "logout-partners.json";
const VERSION: u32 = 1;
const RETRY_MS: u64 = 10 * 60_000;
const READ_TRIES: u32 = 3;
const READ_WAIT_MS: u64 = 100;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Open,
    Closing,
    Closed,
    Failed,
    Restoring,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Row {
    #[serde(default)]
    pub id: Option<PartnerId>,
    pub name: String,
    pub engine: String,
    #[serde(default)]
    pub session: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub perm: Vec<String>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub ended: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct List {
    pub version: u32,
    pub state: State,
    pub at: u64,
    #[serde(default)]
    pub boot_ms: Option<u64>,
    pub partners: Vec<Row>,
}

static WRITING: Mutex<()> = Mutex::new(());

fn same_partner(a: &Row, b: &Row) -> bool {
    (a.id.is_some() && a.id == b.id) || (!a.session.is_empty() && a.session == b.session)
}

fn read_text(file: &Path) -> Result<Option<String>, std::io::Error> {
    let mut last = None;
    for i in 0..READ_TRIES {
        if i > 0 {
            std::thread::sleep(std::time::Duration::from_millis(READ_WAIT_MS));
        }
        match std::fs::read_to_string(file) {
            Ok(t) => return Ok(Some(t)),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| ErrorKind::Other.into()))
}

pub fn load(work_dir: &Path) -> Option<List> {
    if work_dir.as_os_str().is_empty() {
        return None;
    }
    let text = match read_text(&work_dir.join(LIST_FILE)) {
        Ok(t) => t?,
        Err(e) => {
            elog!("[logout] list unreadable: {e}");
            return None;
        }
    };
    match serde_json::from_str::<List>(&text) {
        Ok(l) if l.version == VERSION => Some(l),
        Ok(l) => {
            elog!("[logout] list version {} not used", l.version);
            None
        }
        Err(e) => {
            elog!("[logout] list broken: {e}");
            None
        }
    }
}

fn save(work_dir: &Path, list: &List) -> Result<(), String> {
    let text = serde_json::to_string(list).map_err(|e| e.to_string())?;
    atomic::write(&work_dir.join(LIST_FILE), text.as_bytes(), atomic::SETTINGS).map_err(|e| e.to_string())
}

pub fn stopped(work_dir: &Path) -> bool {
    load(work_dir).is_some_and(|l| matches!(l.state, State::Closing | State::Closed))
}

fn merged(now_open: &[Row], before: Option<List>, now: u64) -> Vec<Row> {
    let mut out = now_open.to_vec();
    let Some(old) = before else { return out };
    let keep = match old.state {
        State::Closing | State::Restoring => true,
        State::Failed => now.saturating_sub(old.at) < RETRY_MS,
        State::Open | State::Closed => false,
    };
    if keep {
        for r in old.partners {
            if !out.iter().any(|x| same_partner(x, &r)) {
                out.push(Row { ended: true, ..r });
            }
        }
    }
    out
}

pub fn note(work_dir: &Path, state: State, now_open: &[Row], boot: Option<u64>, now: u64) -> Result<(), String> {
    if work_dir.as_os_str().is_empty() {
        return Err("no work dir".into());
    }
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let partners = merged(now_open, load(work_dir), now);
    save(work_dir, &List { version: VERSION, state, at: now, boot_ms: boot, partners })
}

pub fn mark(work_dir: &Path, state: State, now: u64) -> Result<(), String> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut list) = load(work_dir) else { return Err("list gone".into()) };
    list.state = state;
    list.at = now;
    save(work_dir, &list)
}

pub fn clear(work_dir: &Path) {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = std::fs::remove_file(work_dir.join(LIST_FILE)) {
        if e.kind() != ErrorKind::NotFound {
            elog!("[logout] list not removed: {e}");
        }
    }
}

pub fn clear_if(work_dir: &Path, state: State) {
    if load(work_dir).is_some_and(|l| l.state == state) {
        clear(work_dir);
    }
}

fn entries(list: &List, now: u64) -> Vec<KnownEntry> {
    let ours = |e: &KnownEntry| e.engine == "claude" || e.engine == "pi" || codex::back(e);
    let entry = |r: &Row| KnownEntry {
        id: r.id.clone(),
        name: r.name.clone(),
        engine: r.engine.clone(),
        facts: WindowFacts { session: r.session.clone(), cwd: r.cwd.clone(), asn_opened: true, perm: r.perm.clone(), hidden: r.hidden },
        seen: now,
    };
    list.partners.iter().map(entry).filter(ours).collect()
}

pub fn to_reopen(list: &List, boot: Option<u64>, after_boot_off: bool, now: u64) -> Vec<KnownEntry> {
    let rebooted = matches!((list.boot_ms, boot), (Some(a), Some(b)) if !same_boot(a, b));
    match list.state {
        State::Closing | State::Closed | State::Restoring => entries(list, now),
        State::Open => {
            let gone = |r: &Row| r.ended || (rebooted && !after_boot_off);
            entries(&List { partners: list.partners.iter().filter(|r| gone(r)).cloned().collect(), ..list.clone() }, now)
        }
        State::Failed => Vec::new(),
    }
}

pub fn know_again(work_dir: &Path, back: &[KnownEntry], now: u64) {
    let file = work_dir.join(KNOWN_FILE);
    let mut known = Known::load(&file, now);
    for e in back {
        let Some(id) = &e.id else { continue };
        known.touch(id, &e.name, &e.engine, now);
        if e.engine == "claude" || codex::back(e) {
            known.set_facts(id, e.facts.clone());
        }
    }
    if let Err(e) = known.save_if_dirty(&file, now) {
        elog!("[logout] known partners not saved: {e}");
    }
}

pub fn signed_in(work_dir: &Path, boot: Option<u64>, after_boot_off: bool, now: u64) -> Vec<KnownEntry> {
    let Some(list) = load(work_dir) else { return Vec::new() };
    if list.state == State::Failed {
        return Vec::new();
    }
    let back = to_reopen(&list, boot, after_boot_off, now);
    if back.is_empty() {
        clear(work_dir);
        return back;
    }
    know_again(work_dir, &back, now);
    if let Err(e) = mark(work_dir, State::Restoring, now) {
        elog!("[logout] list not updated, reopening once: {e}");
        clear(work_dir);
    }
    back
}

#[cfg(test)]
#[path = "logout_list_tests.rs"]
mod tests;
