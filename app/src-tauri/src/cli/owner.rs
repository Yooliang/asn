use super::env::Env;
use super::{Fail, R};
use crate::bridge::directory_snapshot;
use crate::launch::term::START_TOLERANCE_MS;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

const MAX_HOPS: usize = 40;

#[derive(Clone, Default)]
pub struct Owner {
    pub on: bool,
    pub mark: Option<String>,
    found: Arc<OnceLock<Result<Option<String>, String>>>,
}

impl Owner {
    pub fn from_process() -> Owner {
        let mark = std::env::var(crate::launch::config::OPENED_BY_ENV).ok();
        Owner { on: crate::bridge::own_windows::wanted(), mark, found: Arc::default() }
    }
}

struct Noted {
    node: String,
    live: bool,
}

fn mismatch_text() -> String {
    crate::i18n::text("zh-Hant", "cli.owner_mismatch", &[])
}

fn key_gone_text() -> String {
    crate::i18n::text("zh-Hant", "cli.owner_key_gone", &[])
}

fn away_text() -> String {
    crate::i18n::text("zh-Hant", "cli.owner_away", &[])
}

fn absent_text() -> String {
    crate::i18n::text("zh-Hant", "cli.owner_absent", &[])
}

fn refuse(text: String) -> Fail {
    Fail::new(2, text)
}

fn given_by_env(env: &Env) -> bool {
    [&env.relay_id, &env.relay_key].iter().any(|v| v.as_deref().is_some_and(|v| !v.trim().is_empty()))
}

pub(super) fn node_of_opener(env: &Env) -> R<Option<String>> {
    if !env.owner.on || given_by_env(env) {
        return Ok(None);
    }
    env.owner.found.get_or_init(|| find(env)).clone().map_err(refuse)
}

pub(super) fn key_gone(why: &str) -> Fail {
    elog!("window opener's key unusable: {why}");
    refuse(key_gone_text())
}

fn is_away(env: &Env) -> R<bool> {
    let Some(opener) = node_of_opener(env)? else { return Ok(false) };
    Ok(super::caller::login_node(env).is_ok_and(|login| login != opener))
}

pub(super) fn must_be_logged_in(env: &Env) -> R<()> {
    if is_away(env)? {
        return Err(refuse(away_text()));
    }
    Ok(())
}

pub(super) fn absent_or(env: &Env, other: Fail) -> Fail {
    match is_away(env) {
        Ok(true) => refuse(absent_text()),
        Ok(false) => other,
        Err(unclear) => unclear,
    }
}

fn find(env: &Env) -> Result<Option<String>, String> {
    let mark = env.owner.mark.as_deref().map(str::trim).filter(|m| crate::identity::valid_id(m)).map(|m| newest(env, m));
    let mut noted = noted(env);
    if noted.iter().any(|n| n.live) {
        noted.retain(|n| n.live);
    }
    let mut nodes: Vec<String> = noted.into_iter().map(|n| newest(env, &n.node)).collect();
    nodes.sort();
    nodes.dedup();
    match (mark, nodes.as_slice()) {
        (mark, []) => {
            if let Some(mark) = mark {
                elog!("window marked as opened by {mark}, but no mailroom noted it: using the login");
            }
            Ok(None)
        }
        (Some(mark), nodes) if nodes.contains(&mark) => Ok(Some(mark)),
        (None, [only]) => Ok(Some(only.clone())),
        (mark, nodes) => {
            elog!("window opener unclear: marked {mark:?}, noted by {}", nodes.join(", "));
            Err(mismatch_text())
        }
    }
}

fn newest(env: &Env, node: &str) -> String {
    crate::people::newest(&env.relay_home, node)
}

fn noted(env: &Env) -> Vec<Noted> {
    let table = (env.procs)().unwrap_or_else(|e| {
        elog!("window opener: process list unreadable: {e}");
        Default::default()
    });
    let parent = |pid: &u32| table.get(pid).map(|(up, _)| *up).filter(|up| *up != 0);
    let line = std::iter::successors(parent(&env.self_pid), parent).take(MAX_HOPS);
    let by_socket = super::caller::socket_session(env).map(|(pid, _)| pid);
    let homes: Vec<&Path> = std::iter::once(env.relay_home.as_path()).chain(env.relay_home_fallback.as_deref()).collect();
    let nodes: Vec<(String, PathBuf)> = homes.into_iter().flat_map(crate::identity::nodes_in).collect();
    line.chain(by_socket)
        .map(|pid| {
            let note = |(node, work): &(String, PathBuf)| {
                let e = directory_snapshot::read(work, pid).filter(|e| e.own_only && e.window_started != 0)?;
                let same = (env.started)(pid)?.abs_diff(e.window_started) <= START_TOLERANCE_MS;
                same.then(|| Noted { node: node.clone(), live: super::caller::matches_note(env, &e, pid) })
            };
            nodes.iter().filter_map(note).collect::<Vec<_>>()
        })
        .find(|hits| !hits.is_empty())
        .unwrap_or_default()
}
