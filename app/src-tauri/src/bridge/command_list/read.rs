use super::{DIR, MAX_BYTES};
use crate::bridge::roster::valid_sid;
use crate::bridge::slash::parse_body;
use crate::key_tables::SessionIdTable;
use crate::model_id::valid_model_id;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

const VERSION: u64 = 1;
const MAX_COMMANDS: usize = 500;
const MAX_MODELS: usize = 50;
const MAX_DESC: usize = 81;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Builtin,
    Plugin,
    User,
    Mcp,
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Command {
    #[serde(rename = "name")]
    pub word: String,
    pub description: String,
    pub source: Source,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CommandList {
    pub hash: String,
    pub commands: Vec<Command>,
    pub models: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    session_id: String,
    #[serde(rename = "at")]
    _at: u64,
    #[serde(rename = "plugin")]
    _plugin: String,
    hash: String,
    commands: Vec<Command>,
    models: Vec<String>,
    #[serde(rename = "dropped")]
    _dropped: u64,
}

static TOLD: Mutex<Option<SessionIdTable<&'static str>>> = Mutex::new(None);

fn tell_once(sid: &str, why: &'static str) {
    let mut g = TOLD.lock().unwrap_or_else(|e| e.into_inner());
    if g.get_or_insert_with(Default::default).insert(sid.to_string(), why) != Some(why) {
        elog!("[command list] {why}, treated as no list; session id length {}", sid.len());
    }
}

fn good_command(c: &Command) -> bool {
    parse_body(&format!("/{}", c.word)).is_some_and(|s| s.command == c.word && s.args.is_empty()) && c.description.chars().count() <= MAX_DESC && !c.description.chars().any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}'))
}

fn good_hash(h: &str) -> bool {
    h.len() == 16 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn read(dir: &Path, sid: &str) -> Option<CommandList> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MAX_BYTES {
        tell_once(sid, "snapshot too large");
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    let version = v.get("v").and_then(serde_json::Value::as_u64)?;
    if version > VERSION {
        tell_once(sid, "snapshot format is newer than this ASN");
    }
    if version != VERSION {
        return None;
    }
    let s: Snapshot = serde_json::from_value(v).ok()?;
    let good = s.session_id == sid && good_hash(&s.hash) && (1..=MAX_COMMANDS).contains(&s.commands.len()) && s.commands.iter().all(good_command) && s.models.len() <= MAX_MODELS && s.models.iter().all(|m| valid_model_id(m));
    good.then_some(CommandList { hash: s.hash, commands: s.commands, models: s.models })
}

pub fn read_for(status_dir: &Path, sid: &str) -> Option<CommandList> {
    read(&status_dir.with_file_name(DIR), sid)
}
