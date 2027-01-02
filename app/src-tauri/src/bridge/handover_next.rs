use super::engines::pi_session;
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

pub(crate) fn settle(dir: &Path, entries: &[KnownEntry], now_id: impl Fn(&PartnerId) -> PartnerId) -> Result<(), String> {
    update(dir, |all| {
        let before = all.clone();
        for rec in all.iter_mut() {
            if let Ok(id) = rec.partner_id.parse() {
                rec.partner_id = now_id(&id).to_string();
            }
        }
        for e in entries {
            let Some(id) = e.id.as_ref().map(ToString::to_string) else { continue };
            let mut reached = e.facts.session.clone();
            while let Some(at) = all.iter().position(|rec| rec.partner_id == id && rec.new == reached) {
                reached = all.remove(at).old;
            }
        }
        *all != before
    })
}

/// 這段對話的紀錄檔最後寫入的時間；沒有檔是 None
fn written_at(projects: &crate::claude_dirs::Dirs, sid: &str) -> Option<SystemTime> {
    crate::launch::resume::transcript_files(projects, sid, None).filter_map(|p| p.metadata().ok()?.modified().ok()).max()
}

fn taken_over(written: &dyn Fn(&str) -> Option<SystemTime>, n: &Next) -> bool {
    written(&n.new).is_some_and(|new| written(&n.old).is_none_or(|old| new >= old))
}

pub(crate) fn apply(dir: &Path, projects: impl Into<crate::claude_dirs::Dirs>, entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    apply_in(dir, &projects.into(), &pi_session::agent_dir(), entries, now)
}

fn apply_in(dir: &Path, projects: &crate::claude_dirs::Dirs, pi_dir: &Path, mut entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    follow(dir, "claude", &|sid| written_at(projects, sid), &mut entries, now);
    follow(dir, "pi", &|sid| pi_session::written_at(pi_dir, sid), &mut entries, now);
    entries
}

pub(crate) fn apply_codex(dir: &Path, home: &Path, mut entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    let written = |sid: &str| crate::bridge::engines::codex_state::rollout_of(home, sid)?.metadata().ok()?.modified().ok();
    follow(dir, crate::bridge::engines::codex::ENGINE_ID, &written, &mut entries, now);
    entries
}

fn follow(dir: &Path, engine: &str, written: &dyn Fn(&str) -> Option<SystemTime>, entries: &mut [KnownEntry], now: u64) {
    let all = load(dir, now);
    for e in entries.iter_mut().filter(|e| e.engine == engine) {
        let Some(id) = e.id.as_ref().map(ToString::to_string) else { continue };
        for _ in 0..all.len() {
            let Some(rec) = all.iter().find(|rec| rec.partner_id == id && rec.old == e.facts.session && taken_over(written, rec)) else { break };
            e.facts.session = rec.new.clone();
        }
    }
}

#[cfg(test)] #[path = "../vendors/pi/pi_handover_next_1918_tests.rs"] mod pi_1918_tests;
