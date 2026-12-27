//! 換班接到一半的紀錄（asn#3070）：開新視窗**之前**記下「這位夥伴的舊對話接到哪段新對話」。
//! 接回名單（known-partners.json）只由收發橋掃名單時更新、整份從記憶體覆寫，橋沒掃到就重開機時還是舊對話，所以另存一個小檔。
//! 「新視窗上工了沒」看新對話的紀錄檔在不在（Claude 收到第一句話才寫出），不讀內文、不看名字。
//! 橋把新對話記進接回名單之後就刪；超過 7 天不認。
use crate::bridge::known::KnownEntry;
use crate::partner::id::{PartnerId, SessionId};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::SystemTime;

pub(crate) const FILE: &str = "handover-next.json";
const KEEP_MS: u64 = 7 * 24 * 3_600_000;
const MAX: usize = 100;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Next {
    pub partner_id: String,
    pub old: String,
    pub new: String,
    pub at: u64,
}

fn read(dir: &Path) -> Vec<Next> {
    std::fs::read_to_string(dir.join(FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// 改檔的唯一入口（換班執行緒與收發橋都會動它）。`change` 回 true 才存
fn update(dir: &Path, change: impl FnOnce(&mut Vec<Next>) -> bool) -> Result<(), String> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = read(dir);
    if !change(&mut all) {
        return Ok(());
    }
    let text = serde_json::to_string(&all).map_err(|e| e.to_string())?;
    crate::settings::atomic::write(&dir.join(FILE), text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
}

/// 還在期限內的紀錄
pub(crate) fn load(dir: &Path, now: u64) -> Vec<Next> {
    read(dir).into_iter().filter(|n| now.saturating_sub(n.at) < KEEP_MS).collect()
}

/// 開新視窗之前記一筆；同一位從同一段舊對話再換一次，以後面的為準
pub(crate) fn note(dir: &Path, partner: &PartnerId, old: &str, new: &SessionId, now: u64) -> Result<(), String> {
    let next = Next { partner_id: partner.to_string(), old: old.to_string(), new: new.to_string(), at: now };
    update(dir, |all| {
        all.retain(|rec| now.saturating_sub(rec.at) < KEEP_MS && !(rec.partner_id == next.partner_id && rec.old == next.old));
        all.push(next);
        let over = all.len().saturating_sub(MAX);
        all.drain(..over);
        true
    })
}

/// 接回名單已經記到新對話的：那一筆（和它前面接過來的幾筆）不用再留
pub(crate) fn settle(dir: &Path, entries: &[KnownEntry]) -> Result<(), String> {
    update(dir, |all| {
        let before = all.len();
        for e in entries {
            let Some(id) = e.id.as_ref().map(ToString::to_string) else { continue };
            let mut reached = e.facts.session.clone();
            while let Some(at) = all.iter().position(|rec| rec.partner_id == id && rec.new == reached) {
                reached = all.remove(at).old;
            }
        }
        all.len() != before
    })
}

fn written_at(projects: &crate::claude_dirs::Dirs, engine: &str, sid: &str) -> Option<SystemTime> {
    let at = |p: std::path::PathBuf| p.metadata().ok()?.modified().ok();
    match engine {
        "claude" => crate::launch::resume::transcript_files(projects, sid, None).filter_map(at).max(),
        "pi" => super::engines::pi_session::find(&super::engines::pi_session::agent_dir(), sid).and_then(|f| at(f.path)),
        _ => None,
    }
}

fn taken_over(written: &dyn Fn(&str) -> Option<SystemTime>, n: &Next) -> bool {
    written(&n.new).is_some_and(|new| written(&n.old).is_none_or(|old| new >= old))
}

pub(crate) fn apply(dir: &Path, projects: impl Into<crate::claude_dirs::Dirs>, entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    let projects: crate::claude_dirs::Dirs = projects.into();
    apply_with(dir, &|engine, sid| written_at(&projects, engine, sid), entries, now)
}

fn apply_with(dir: &Path, written: &dyn Fn(&str, &str) -> Option<SystemTime>, mut entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    let all = load(dir, now);
    for e in &mut entries {
        let Some(id) = e.id.as_ref().map(ToString::to_string) else { continue };
        for _ in 0..all.len() {
            let Some(rec) = all.iter().find(|rec| rec.partner_id == id && rec.old == e.facts.session && taken_over(&|sid| written(&e.engine, sid), rec)) else { break };
            e.facts.session = rec.new.clone();
        }
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const OLD: &str = "0198f000-1111-7222-8333-444444444444";
    const NEW: &str = "0198f000-2222-7222-8333-444444444444";

    #[test]
    fn _3070_pi_也認換班接到一半的紀錄_新對話上工了才換過去() {
        let dir = tempfile::tempdir().unwrap();
        let who = crate::bridge::alert_key::test_partner("小丙");
        note(dir.path(), &who, OLD, &NEW.parse().unwrap(), 1000).unwrap();
        let at = |secs: u64| Some(SystemTime::UNIX_EPOCH + Duration::from_secs(secs));
        let back = |engine: &str, new: Option<SystemTime>| {
            let e = KnownEntry { id: Some(who.clone()), engine: engine.into(), name: "小丙".into(), facts: crate::bridge::known::WindowFacts { session: OLD.into(), ..Default::default() }, seen: 0 };
            apply_with(dir.path(), &|asked, sid| if asked != "pi" { None } else if sid == NEW { new } else { at(5) }, vec![e], 2000)[0].facts.session.clone()
        };
        assert_eq!((back("pi", at(9)).as_str(), back("pi", None).as_str(), back("codex", at(9)).as_str()), (NEW, OLD, OLD));
    }
}
