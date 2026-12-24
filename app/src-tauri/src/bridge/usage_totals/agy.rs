use super::Book;
use crate::bridge::engines::acp_client::token_count;
use crate::key_tables::SessionIdTable;
use crate::partner::id::PartnerId;
use crate::usage::FileTokens;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reading {
    run: u64,
    first: FileTokens,
    now: FileTokens,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Seen {
    run: u64,
    total: FileTokens,
}

static READINGS: Mutex<Option<SessionIdTable<Reading>>> = Mutex::new(None);

pub fn note(sid: &str, run: u64, total: FileTokens) {
    let mut g = super::lock(&READINGS);
    let table = g.get_or_insert_with(Default::default);
    let first = table.get(sid).filter(|r| r.run == run).map_or(total, |r| r.first);
    table.insert(sid.to_string(), Reading { run, first, now: total });
}

fn totals_of_result(r: &Value) -> Option<FileTokens> {
    let usage = r.get("usage")?;
    let cache_read = if usage.get("cache_read_tokens").is_some() { token_count(usage, "cache_read_tokens")? } else { 0 };
    let t = FileTokens { input: token_count(usage, "input_tokens")?, output: token_count(usage, "output_tokens")?, cache_creation: 0, cache_read };
    (t.total() > 0 || t.cache_read > 0).then_some(t)
}

pub fn note_result(sid: &str, run: u64, result: &Value) {
    if let Some(total) = totals_of_result(result) {
        note(sid, run, total);
    }
}

pub fn reading(sid: &str) -> Option<Reading> {
    super::lock(&READINGS).as_ref().and_then(|t| t.get(sid).copied())
}

fn reaches(now: &FileTokens, old: &FileTokens) -> bool {
    now.max_with(old) == *now
}

fn grown(now: &FileTokens, old: &FileTokens) -> FileTokens {
    FileTokens {
        input: now.input.saturating_sub(old.input),
        output: now.output.saturating_sub(old.output),
        cache_creation: now.cache_creation.saturating_sub(old.cache_creation),
        cache_read: now.cache_read.saturating_sub(old.cache_read),
    }
}

fn settled(kept: Option<(FileTokens, Option<Seen>)>, r: &Reading) -> (FileTokens, Seen) {
    let seen = |total| Seen { run: r.run, total };
    match kept {
        None => (r.now, seen(r.now)),
        Some((main, None)) => (main.max_with(&r.now), seen(r.now)),
        Some((main, Some(s))) if s.run == r.run => (main.plus(&grown(&r.now, &s.total)), seen(s.total.max_with(&r.now))),
        Some((main, Some(s))) if reaches(&r.first, &s.total) => (main.plus(&grown(&r.now, &s.total)), seen(r.now)),
        Some((main, Some(_))) => (main.plus(&r.now), seen(r.now)),
    }
}

pub(super) fn apply(book: &mut Book, who: &PartnerId, sid: &str, r: &Reading, fresh: bool, now_ms: u64) -> Result<(super::UsageView, bool), String> {
    let (main, seen) = settled(book.find(who, sid).map(|w| (w.main, w.agy)), r);
    let done = super::apply(book, who, sid, Ok((main, FileTokens::default())), fresh, now_ms)?;
    if let Some(w) = book.windows.iter_mut().find(|w| w.partner_id == *who && w.session_id == sid) {
        w.agy = Some(seen);
    }
    Ok(done)
}
