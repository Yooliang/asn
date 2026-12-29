use super::desk::{codex_profile, told, Place, no_profile_text, own_resume_text};
use super::server::{AppServer, Server};
use super::{add_run_config, append_resume, codex_command, seed_text, strip_own_resume};
use crate::bridge::engines::codex::{cut_off, has_mark, mark_of, queue_paused, reply_text_of, run_codex, turn_failure, turn_open, user_text_of, CodexBin};
use crate::bridge::engines::codex_state::held_since_ms;
use crate::launch::config::{build_spawn_spec, LaunchConfig, LaunchReq};
use serde_json::Value;

fn not_asked_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.not_asked")
}

fn not_made_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.not_made")
}

const QUEUE_MS: u64 = 30_000;
const LOOK_BACK: u32 = 10;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Answer {
    Waiting,
    Paused,
    Done(String),
    Broke(String),
}

pub(crate) trait Asked {
    fn answer(&mut self) -> Answer;
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seat<'a> {
    pub name: &'a str,
    pub cwd: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
}

pub(crate) fn answer_of(turns: &Value, mark: &str, who: &str, held_since: Option<u64>) -> Answer {
    let turns = turns.get("data").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let Some(t) = turns.iter().find(|t| has_mark(&user_text_of(t), mark)) else {
        return if turns.first().is_some_and(queue_paused) { Answer::Paused } else { Answer::Waiting };
    };
    let cut = cut_off(t, held_since);
    if turn_open(t) && !cut {
        return Answer::Waiting;
    }
    if cut || t.get("status").and_then(Value::as_str) != Some("completed") {
        return Answer::Broke(turn_failure(who, t));
    }
    Answer::Done(reply_text_of(t))
}

struct NotSent;

impl Asked for NotSent {
    fn answer(&mut self) -> Answer {
        Answer::Paused
    }
}

pub(super) fn queue_unless_paused(latest: Result<Value, String>, send: impl FnOnce() -> Result<String, String>) -> Result<Option<String>, String> {
    if latest?.pointer("/data/0").is_some_and(queue_paused) {
        return Ok(None);
    }
    send().map(Some)
}

struct RealAsked {
    at: Place,
    srv: AppServer,
    id: String,
    mark: String,
    who: String,
}

impl Asked for RealAsked {
    fn answer(&mut self) -> Answer {
        match self.srv.turns(&self.id, LOOK_BACK) {
            Ok(turns) => answer_of(&turns, &self.mark, &self.who, held_since_ms(&self.at.home, &self.id, self.at.exists_only)),
            Err(e) => {
                elog!("[Codex 夥伴] 讀不到對話 {} 的回覆（會再試）：{e}", self.id);
                if let Ok(again) = self.at.server() {
                    self.srv.close();
                    self.srv = again;
                }
                Answer::Waiting
            }
        }
    }
}

fn queue(at: &Place, id: &str, text: &str) -> Result<String, String> {
    let (command, pre) = codex_command(&at.env)?;
    let mark = format!("asn-{}", crate::rand_id::uuid_v4());
    let args = ["queue".to_string(), "--thread".to_string(), id.to_string(), format!("--message={text}\n\n（{}）", mark_of(&mark))];
    let env = crate::bridge::engines::codex_child_env(&at.env);
    crate::rt::block_on(run_codex(&CodexBin { command, pre }, &args, &env, &crate::identity::home_dir(), QUEUE_MS))?;
    Ok(mark)
}

pub(super) fn say_real(id: &str, text: &str) -> Result<(), String> {
    queue(&Place::here(), id, text).map(|_| ()).map_err(|e| told(not_asked_text(), id, &e))
}

pub(super) fn ask_real(id: &str, who: &str, text: &str) -> Result<Box<dyn Asked>, String> {
    let at = Place::here();
    let srv = at.server().map_err(|e| told(not_asked_text(), id, &e))?;
    match queue_unless_paused(srv.turns(id, 1), || queue(&at, id, text)).map_err(|e| told(not_asked_text(), id, &e))? {
        Some(mark) => Ok(Box::new(RealAsked { at, srv, id: id.to_string(), mark, who: who.to_string() })),
        None => Ok(Box::new(NotSent)),
    }
}

fn make(srv: &mut AppServer, seat: &Seat, words: &str) -> Result<String, String> {
    let id = srv.start_like(seat.cwd, seat.model, seat.effort)?;
    srv.set_name(&id, seat.name)?;
    srv.inject_seed(&id, &seed_text(seat.name))?;
    srv.inject_seed(&id, words)?;
    Ok(id)
}

pub(super) fn start_new_real(config: &LaunchConfig, seat: &Seat, words: &str, made: &mut dyn FnMut(&str)) -> Result<(u32, String), String> {
    let profile = codex_profile(config).ok_or(no_profile_text())?;
    let (command, args, spawn_cwd) = build_spawn_spec(config, &LaunchReq { profile: &profile, name: seat.name, cwd: seat.cwd.to_string() })?;
    let (base, own) = strip_own_resume(&args, &command, seat.name);
    if own {
        return Err(own_resume_text().into());
    }
    let at = Place::here();
    let mut srv = at.server().map_err(|e| told(not_made_text(), "(new conversation)", &e))?;
    let id = make(&mut srv, seat, words);
    srv.close();
    let id = id.map_err(|e| told(not_made_text(), "(new conversation)", &e))?;
    made(&id);
    let mut args = append_resume(&base, &command, &id);
    add_run_config(&mut args, &command, seat.cwd, &at.env);
    crate::launch::win_term::clear_native_why();
    crate::launch::local::start_window_split(seat.name, &command, &args, &spawn_cwd, false, false).map(|pid| (pid, id))
}
