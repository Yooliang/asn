use super::env::Env;
use super::{Fail, R};
use crate::bridge::directory_snapshot;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

const MAX_HOPS: usize = 40;

#[derive(Clone, Default)]
pub struct Owner {
    pub on: bool,
    pub mark: Option<String>,
    found: Arc<OnceLock<Result<Option<String>, &'static str>>>,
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

fn refuse(key: &str) -> Fail {
    Fail::new(2, crate::i18n::text("zh-Hant", key, &[]))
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
    refuse("cli.owner_key_gone")
}

pub(super) fn must_be_logged_in(env: &Env) -> R<()> {
    let Some(opener) = node_of_opener(env)? else { return Ok(()) };
    if super::caller::login_node(env).is_ok_and(|login| login != opener) {
        return Err(refuse("cli.owner_away"));
    }
    Ok(())
}

fn find(env: &Env) -> Result<Option<String>, &'static str> {
    let mark = env.owner.mark.as_deref().map(str::trim).filter(|m| crate::identity::valid_id(m)).map(str::to_string);
    let noted = noted(env);
    let live = noted.iter().find(|n| n.live).map(|n| n.node.clone());
    let nodes: Vec<String> = live.map_or_else(|| noted.into_iter().map(|n| n.node).collect(), |n| vec![n]);
    if let Some(mark) = mark {
        if nodes.is_empty() || nodes.contains(&mark) {
            return Ok(Some(mark));
        }
        elog!("window opener unclear: marked {mark}, noted by {}", nodes.join(", "));
        return Err("cli.owner_mismatch");
    }
    let login = super::caller::login_node(env).ok().filter(|login| nodes.contains(login));
    match (login, nodes.as_slice()) {
        (Some(login), _) => Ok(Some(login)),
        (None, []) => Ok(None),
        (None, [only]) => Ok(Some(only.clone())),
        (None, many) => {
            elog!("window opener unclear: noted by {}", many.join(", "));
            Err("cli.owner_mismatch")
        }
    }
}

fn noted(env: &Env) -> Vec<Noted> {
    let table = (env.procs)().unwrap_or_default();
    let parent = |pid: &u32| table.get(pid).map(|(up, _)| *up).filter(|up| *up != 0);
    let line = std::iter::successors(parent(&env.self_pid), parent).take(MAX_HOPS);
    let by_socket = super::caller::socket_session(env).map(|(pid, _)| pid);
    let homes: Vec<&Path> = std::iter::once(env.relay_home.as_path()).chain(env.relay_home_fallback.as_deref()).collect();
    let nodes: Vec<(String, PathBuf)> = homes.into_iter().flat_map(crate::identity::nodes_in).collect();
    line.chain(by_socket)
        .map(|pid| {
            let note = |(node, work): &(String, PathBuf)| {
                let e = directory_snapshot::read(work, pid)?;
                let same = e.window_started != 0 && (env.started)(pid) == Some(e.window_started);
                same.then(|| Noted { node: node.clone(), live: super::caller::matches_note(env, &e, pid) })
            };
            nodes.iter().filter_map(note).collect::<Vec<_>>()
        })
        .find(|hits| !hits.is_empty())
        .unwrap_or_default()
}
