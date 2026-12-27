use super::Inner;
use crate::key_tables::ThreadIdSet;
use crate::partner::id::SessionId;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;

pub(super) const UNSPOKEN: &str = "視窗裡開了新對話；在那裡講第一句話之前，信還是送到原本那段";
static MOVED: Mutex<Vec<(SessionId, SessionId)>> = Mutex::new(vec![]);

#[derive(Default)]
pub(super) struct Followed {
    pub behind: Vec<String>,
    pub unspoken: Vec<String>,
    pub labels: Vec<(String, String)>,
}

pub(crate) fn take_moved(mine: impl Fn(&SessionId) -> bool) -> Vec<(SessionId, SessionId)> {
    let mut all = MOVED.lock().unwrap_or_else(|e| e.into_inner());
    let (take, keep) = std::mem::take(&mut *all).into_iter().partition(|(from, _)| mine(from));
    *all = keep;
    take
}

fn born_ms(id: &str) -> Option<u64> {
    let head: String = id.chars().filter(|c| *c != '-').take(13).collect();
    (head.len() == 13 && head.ends_with('7')).then(|| u64::from_str_radix(&head[..12], 16).ok()).flatten()
}

fn labels_of(home: &Path, id: &str) -> Vec<String> {
    let text = std::fs::read_to_string(home.join("session_index.jsonl")).unwrap_or_default();
    let rows = text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|j| j["id"] == id);
    rows.map(|j| j["thread_name"].as_str().unwrap_or_default().trim().to_string()).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Held {
    pub id: String,
    pub since: u64,
}

#[cfg(target_os = "linux")]
pub(super) fn talks_per_window(home: &Path, held: &ThreadIdSet) -> Vec<Vec<Held>> {
    use std::os::linux::fs::MetadataExt;
    let Ok(table) = std::fs::read_to_string("/proc/locks") else { return vec![] };
    let mut windows: Vec<(u32, Vec<Held>)> = vec![];
    for id in held {
        let Ok(meta) = std::fs::metadata(home.join("thread-writer-locks").join(format!("{id}.lock"))) else { continue };
        let end = format!(":{}", meta.st_ino());
        let on_it = |l: &&str| l.split_whitespace().nth(5).is_some_and(|at| at.ends_with(&end));
        let Some(pid) = table.lines().find(on_it).and_then(|l| l.split_whitespace().nth(4)?.parse().ok()) else { continue };
        let since = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        let talk = Held { id: id.clone(), since };
        match windows.iter_mut().find(|(p, _)| *p == pid) {
            Some((_, talks)) => talks.push(talk),
            None => windows.push((pid, vec![talk])),
        }
    }
    let serves_many = |pid: u32| std::fs::read(format!("/proc/{pid}/cmdline")).map_or(true, |c| c.split(|b| *b == 0).any(|a| a == b"app-server"));
    windows.retain(|(pid, talks)| talks.len() > 1 && !serves_many(*pid));
    windows.into_iter().map(|(_, mut talks)| { talks.sort_by_key(|t| t.since); talks }).collect()
}
#[cfg(not(target_os = "linux"))]
pub(super) fn talks_per_window(_home: &Path, _held: &ThreadIdSet) -> Vec<Vec<Held>> {
    vec![]
}

impl Inner {
    pub(super) async fn follow_new_talks(&self, held: &ThreadIdSet) -> Followed {
        let mut out = Followed::default();
        for talks in talks_per_window(&self.home, held) {
            let mut spoken: Vec<Held> = vec![];
            let mut fresh = false;
            for t in talks {
                match self.request("thread/read", json!({ "threadId": t.id, "includeTurns": false })).await {
                    Ok(v) if super::is_main_talk(&v["thread"]) => {
                        spoken.push(t);
                        fresh = false;
                    }
                    Ok(_) => {}
                    Err(_) => fresh = true,
                }
            }
            let Some(now) = spoken.pop() else { continue };
            if fresh {
                out.unspoken.push(now.id.clone());
            }
            let before = spoken.last().filter(|b| born_ms(&now.id).is_some_and(|at| at >= b.since));
            if let Some((b, label)) = before.and_then(|b| Some((b, labels_of(&self.home, &b.id).pop().filter(|l| !l.is_empty())?))) {
                if !labels_of(&self.home, &now.id).contains(&label) {
                    if let Err(e) = self.request("thread/name/set", json!({ "threadId": now.id, "name": label })).await {
                        self.once(&format!("follow-{}", now.id), format!("視窗裡換了新對話 {}，但名字移不過去，信先照舊送到 {}：{e}", now.id, b.id));
                        out.behind.push(now.id);
                        out.behind.extend(spoken.iter().rev().skip(1).map(|t| t.id.clone()));
                        continue;
                    }
                    self.ctx.log(format!("codex 視窗裡換了新對話，跟著換：{} -> {}", b.id, now.id));
                    out.labels.push((now.id.clone(), label));
                }
                let first = self.warned.lock().unwrap().insert(format!("moved-{}-{}", b.id, now.id));
                if let (true, Ok(from), Ok(to)) = (first, b.id.parse(), now.id.parse()) {
                    MOVED.lock().unwrap_or_else(|e| e.into_inner()).push((from, to));
                }
            }
            out.behind.extend(spoken.into_iter().map(|t| t.id));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _7743_對話代號前段就是建立的時間_不是這種代號就不猜() {
        assert_eq!(born_ms("01a2b61e-abc7-7821-89cb-fd4cc4e52110"), Some(0x01a2b61eabc7));
        assert_eq!(born_ms("01a2b61e-abc7-4821-89cb-fd4cc4e52110"), None);
    }
}
