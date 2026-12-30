use super::{Book, FileTokens, Target, WindowRow};
use crate::key_tables::SessionIdTable;
use std::sync::Mutex;

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub(super) struct Pending {
    main: FileTokens,
    sub: FileTokens,
}

static PENDING: Mutex<Option<SessionIdTable<Pending>>> = Mutex::new(None);
static KNOWN: Mutex<Option<SessionIdTable<()>>> = Mutex::new(None);

pub fn know(sid: &str) {
    if !sid.is_empty() && !is_counted(sid) {
        super::lock(&KNOWN).get_or_insert_with(Default::default).insert(sid.to_string(), ());
    }
}

pub fn is_counted(sid: &str) -> bool {
    super::lock(&KNOWN).as_ref().is_some_and(|k| k.contains_key(sid))
}

pub fn add(sid: &str, tokens: FileTokens, is_sub: bool) {
    if sid.is_empty() {
        return;
    }
    know(sid);
    let mut g = super::lock(&PENDING);
    let p = g.get_or_insert_with(Default::default).entry(sid.to_string()).or_default();
    let slot = if is_sub { &mut p.sub } else { &mut p.main };
    *slot = slot.plus(&tokens);
}

pub(super) fn has_pending() -> bool {
    super::lock(&PENDING).as_ref().is_some_and(|p| !p.is_empty())
}

pub(super) fn refresh(book: &mut Book, targets: &[Target], now_ms: u64, rows: &mut Vec<WindowRow>) -> Vec<(String, Pending)> {
    let pending = super::lock(&PENDING).clone().unwrap_or_default();
    let mut taken = Vec::new();
    for (who, sid, _) in targets.iter().filter(|t| is_counted(&t.1)) {
        let p = pending.get(sid).copied();
        let old = book.find(who, sid).map(|w| (w.main, w.sub));
        if p.is_none() && old.is_none() {
            continue;
        }
        let (p, (main, sub)) = (p.unwrap_or_default(), old.unwrap_or_default());
        book.put(who, sid, main.plus(&p.main), sub.plus(&p.sub), now_ms);
        rows.extend(book.row(who, sid, None, true, now_ms));
        taken.push((sid.clone(), p));
    }
    for (sid, p) in pending.iter().filter(|(s, _)| !targets.iter().any(|t| t.1 == **s)) {
        let Some((who, main, sub)) = book.windows.iter().find(|w| w.session_id == *sid).map(|w| (w.partner_id.clone(), w.main, w.sub)) else { continue };
        book.put(&who, sid, main.plus(&p.main), sub.plus(&p.sub), now_ms);
        taken.push((sid.clone(), *p));
    }
    taken
}

pub(super) fn settle(taken: &[(String, Pending)]) {
    let mut g = super::lock(&PENDING);
    let Some(all) = g.as_mut() else { return };
    for (sid, t) in taken {
        let Some(p) = all.get_mut(sid) else { continue };
        *p = Pending { main: minus(&p.main, &t.main), sub: minus(&p.sub, &t.sub) };
        if *p == Pending::default() {
            all.remove(sid);
        }
    }
}

fn minus(a: &FileTokens, b: &FileTokens) -> FileTokens {
    FileTokens { input: a.input.saturating_sub(b.input), output: a.output.saturating_sub(b.output), cache_creation: a.cache_creation.saturating_sub(b.cache_creation), cache_read: a.cache_read.saturating_sub(b.cache_read) }
}
