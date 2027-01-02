use crate::bridge::engines::codex_state::{read_total_usage, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};
use crate::usage::FileTokens;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_DEPTH: usize = 16;
const HEAD_MAX_BYTES: u64 = 4 << 20;

struct Head {
    id: String,
    parent: Option<String>,
}

#[derive(Default)]
struct Seen {
    heads: BTreeMap<PathBuf, Head>,
    counted: BTreeMap<PathBuf, (u64, FileTokens)>,
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

fn subdirs(dir: &Path, digits: usize) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.flatten().map(|e| e.path()).filter(|p| numbered(p, digits) && p.is_dir()).collect()
}

fn numbered(p: &Path, digits: usize) -> bool {
    p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.len() == digits && n.bytes().all(|b| b.is_ascii_digit()))
}

fn days_since(rollout: &Path) -> Vec<PathBuf> {
    let Some(first) = rollout.parent().filter(|p| numbered(p, 2)) else { return vec![] };
    let Some(month) = first.parent().filter(|p| numbered(p, 2)) else { return vec![] };
    let Some(year) = month.parent().filter(|p| numbered(p, 4)) else { return vec![] };
    let Some(root) = year.parent() else { return vec![] };
    let years = subdirs(root, 4).into_iter().filter(|y| y.as_path() >= year);
    let months = years.flat_map(|y| subdirs(&y, 2)).filter(|m| m.as_path() >= month);
    months.flat_map(|m| subdirs(&m, 2)).filter(|d| d.as_path() >= first).collect()
}

fn rollouts_in(day: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(day) else { return vec![] };
    rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect()
}

fn head_of(rollout: &Path) -> Option<Head> {
    let mut line = vec![];
    BufReader::new(std::fs::File::open(rollout).ok()?.take(HEAD_MAX_BYTES)).read_until(b'\n', &mut line).ok()?;
    let j: serde_json::Value = serde_json::from_slice(&line).ok()?;
    let text = |k: &str| j.get("payload")?.get(k)?.as_str().filter(|s| !s.is_empty()).map(String::from);
    (j.get("type")?.as_str()? == "session_meta").then_some(())?;
    Some(Head { id: text("id")?, parent: text("parent_thread_id") })
}

fn is_under(head: &Head, top: &str, heads: &[&Head]) -> bool {
    let mut at = head;
    for _ in 0..MAX_DEPTH {
        let Some(up) = at.parent.as_deref() else { return false };
        if up == top {
            return head.id != top;
        }
        let Some(next) = heads.iter().find(|h| h.id == up) else { return false };
        at = next;
    }
    false
}

fn tokens_of(rollout: &Path, counted: &mut BTreeMap<PathBuf, (u64, FileTokens)>) -> FileTokens {
    let before = counted.get(rollout).copied();
    let size = std::fs::metadata(rollout).map_or(0, |m| m.len());
    if let Some((_, t)) = before.filter(|(s, _)| *s == size) {
        return t;
    }
    let now = match read_total_usage(rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES) {
        Ok(Some((input, cache_read, output))) => FileTokens { input, output, cache_creation: 0, cache_read },
        Ok(None) => before.map_or_else(FileTokens::default, |(_, t)| t),
        Err(e) => {
            elog!("[用量合計] 讀不了 Codex 子代理的對話檔：{e}");
            before.map_or_else(FileTokens::default, |(_, t)| t)
        }
    };
    counted.insert(rollout.to_path_buf(), (size, now));
    now
}

pub(super) fn total_under(rollout: &Path, top: &str) -> FileTokens {
    let mut guard = super::lock(&SEEN);
    let seen = guard.get_or_insert_with(Seen::default);
    let files: Vec<PathBuf> = days_since(rollout).iter().flat_map(|d| rollouts_in(d)).collect();
    for f in &files {
        if !seen.heads.contains_key(f) {
            if let Some(h) = head_of(f) {
                seen.heads.insert(f.clone(), h);
            }
        }
    }
    let here: Vec<(&PathBuf, &Head)> = files.iter().filter_map(|f| seen.heads.get_key_value(f)).collect();
    let heads: Vec<&Head> = here.iter().map(|(_, h)| *h).filter(|h| h.parent.is_some()).collect();
    let subs: Vec<&PathBuf> = here.iter().filter(|(_, h)| is_under(h, top, &heads)).map(|(f, _)| *f).collect();
    subs.into_iter().fold(FileTokens::default(), |sum, f| sum.plus(&tokens_of(f, &mut seen.counted)))
}

#[cfg(test)]
#[path = "codex_usage_subs_tests.rs"]
mod tests;
