use super::caller::{identity, matches_note, Caller};
use super::env::{Env, ProcTable};
use crate::bridge::directory_snapshot::{self, Entry};

const HOPS: usize = 40;

pub(super) fn term_caller(env: &Env, table: &ProcTable, pid: u32) -> Option<Result<Caller, &'static str>> {
    let work_dir = identity(env, false).ok()?.work_dir;
    let e = directory_snapshot::read(&work_dir, pid)?;
    let name = e.term_sender.clone()?;
    if (env.started)(pid).is_some_and(|started| started != e.window_started) {
        return None;
    }
    Some(check(env, table, &e, pid).map(|()| Caller { pid, name, partner_id: Some(e.partner_id), is_background: true }))
}

fn check(env: &Env, table: &ProcTable, e: &Entry, pid: u32) -> Result<(), &'static str> {
    if !env.started_confirm || !matches_note(env, e, pid) {
        return Err(crate::i18n::fixed("zh-Hant", "cli.term_window_mismatch"));
    }
    let mut child = table.get(&env.self_pid).map(|row| row.0).unwrap_or(0);
    for _ in 0..HOPS {
        if child == pid {
            return Ok(());
        }
        let Some((parent, name)) = table.get(&child) else { break };
        if !crate::gemini_quota::is_shell(name) {
            return Err(crate::i18n::fixed("zh-Hant", "cli.term_window_between"));
        }
        if !matches!(((env.started)(child), (env.started)(*parent)), (Some(later), Some(earlier)) if later >= earlier) {
            return Err(crate::i18n::fixed("zh-Hant", "cli.term_window_order"));
        }
        child = *parent;
    }
    Err(crate::i18n::fixed("zh-Hant", "cli.term_window_chain"))
}
