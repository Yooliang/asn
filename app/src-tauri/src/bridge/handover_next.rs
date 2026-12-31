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

/// 新對話上工了沒：紀錄檔在，而且不比舊對話舊（之後又有人喚醒舊對話繼續做，就照舊對話）
fn taken_over(projects: &crate::claude_dirs::Dirs, n: &Next) -> bool {
    written_at(projects, &n.new).is_some_and(|new| written_at(projects, &n.old).is_none_or(|old| new >= old))
}

/// 接回名單套上換班紀錄：還停在舊對話、而新對話已經上工的，換成新對話；沒上工的照舊
pub(crate) fn apply(dir: &Path, projects: impl Into<crate::claude_dirs::Dirs>, mut entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    let projects: crate::claude_dirs::Dirs = projects.into();
    let all = load(dir, now);
    for e in entries.iter_mut().filter(|e| e.engine == "claude") {
        let Some(id) = e.id.as_ref().map(ToString::to_string) else { continue };
        for _ in 0..all.len() {
            let Some(rec) = all.iter().find(|rec| rec.partner_id == id && rec.old == e.facts.session && taken_over(&projects, rec)) else { break };
            e.facts.session = rec.new.clone();
        }
    }
    entries
}
