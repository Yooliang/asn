use super::server::{AppServer, Server};
use super::slash::{self, Order};
use super::stop::{self, Stopped};
use super::succeed::{self, Asked, Seat};
use super::{add_run_config, daemon, append_resume, open_env, real_launch, strip_own_resume};
use crate::bridge::engines::codex::{codex_home, turn_status};
use crate::bridge::engines::codex_state::{held_since_ms, locked_thread_ids, read_name_index, rollout_of};
use crate::launch::config::{build_spawn_spec, LaunchConfig, LaunchReq};
use crate::launch::profiles::LaunchMode;
use crate::launch::switch::Os;
use crate::bridge::engines::codex_ops::OpenTalk;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn unread_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.unread")
}

fn not_renamed_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.not_renamed")
}

pub(super) fn own_resume_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.own_resume")
}

pub(crate) fn no_profile_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.no_profile")
}

#[cfg(test)]
thread_local!(pub(crate) static TEST_MANAGE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) });

pub(crate) fn manage_on() -> bool {
    #[cfg(test)]
    if let Some(on) = TEST_MANAGE.get() {
        return on;
    }
    crate::flags::on_exact_1("ASN_CODEX_MANAGE")
}

pub(crate) fn opens_remotely(engine: &str) -> bool {
    engine == crate::bridge::engines::codex::ENGINE_ID && manage_on()
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Look {
    pub cwd: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub started_ms: Option<u64>,
    pub status: &'static str,
    pub rollout: Option<PathBuf>,
}

pub(crate) trait Desk: Send + Sync {
    fn recorded(&self, id: &str) -> bool;
    fn is_open(&self, id: &str) -> bool {
        self.opened_ms(id).is_some()
    }
    fn opened_ms(&self, id: &str) -> Option<u64>;
    fn open_labels(&self, except: &str) -> Vec<String>;
    fn label_taken(&self, asked: &str, except: &str) -> bool {
        crate::bridge::partner_ops::PartnerOps::any_called(&self.open_labels(except), asked)
    }
    fn look(&self, id: &str) -> Result<Option<Look>, String>;
    fn rollout(&self, id: &str) -> Option<PathBuf> {
        self.look(id).ok().flatten()?.rollout
    }
    fn rename(&self, id: &str, label: &str) -> Result<(), String>;
    fn resume(&self, config: &LaunchConfig, label: &str, cwd: &str, id: &str) -> Result<u32, String>;
    fn say(&self, id: &str, text: &str) -> Result<(), String>;
    fn ask(&self, id: &str, who: &str, text: &str) -> Result<Box<dyn Asked>, String>;
    fn start_new(&self, config: &LaunchConfig, seat: &Seat, words: &str, made: &mut dyn FnMut(&str)) -> Result<(u32, String), String>;
    fn stop_turn(&self, os: &dyn Os, pid: Option<u32>, id: &str) -> Result<Stopped, String>;
    fn run_slash(&self, os: &dyn Os, pid: Option<u32>, id: &str, order: &Order, idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String>;
    fn hold_mail(&self, id: &str, hold: bool);
    fn open_talks(&self) -> Vec<OpenTalk>;
    fn release(&self, id: &str);
}

pub(crate) fn codex_profile(config: &LaunchConfig) -> Option<String> {
    let mut ids: Vec<&String> = config.profiles.iter().filter(|(_, p)| p.engine == "codex" && p.mode == LaunchMode::Window && !p.disabled).map(|(id, _)| id).collect();
    ids.sort_by(|a, b| (a.as_str() != "codex").cmp(&(b.as_str() != "codex")).then(a.cmp(b)));
    ids.first().map(|id| id.to_string())
}

pub(crate) fn look_of(thread: &Value, turns: &Result<Value, String>, held_since: Option<u64>) -> Look {
    let text = |k: &str| thread.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Look {
        cwd: text("cwd").unwrap_or_default(),
        model: text("model"),
        effort: text("reasoningEffort"),
        started_ms: thread.get("createdAt").and_then(Value::as_f64).filter(|s| *s > 0.0).map(|s| (s * 1000.0) as u64),
        status: turn_status(turns, held_since),
        rollout: text("path").map(PathBuf::from),
    }
}

pub(crate) fn resume_args(base: &[String], command: &str, label: &str, id: &str) -> Result<Vec<String>, String> {
    let (args, own) = strip_own_resume(base, command, label);
    if own {
        return Err(own_resume_text().into());
    }
    Ok(append_resume(&args, command, id))
}

#[cfg(target_os = "linux")]
pub(crate) fn window_here(id: &str) -> Option<u32> {
    crate::bridge::engines::codex::holder::window_holding(&Place::here().home, id)
}

pub(crate) fn codex_home_here() -> PathBuf {
    Place::here().home
}

pub(crate) struct RealDesk;

pub(super) struct Place {
    pub env: Vec<(String, String)>,
    pub home: PathBuf,
    pub exists_only: bool,
}

impl Place {
    pub(super) fn here() -> Place {
        let env = open_env();
        let home = codex_home(&env, &crate::identity::home_dir());
        let exists_only = crate::bridge::engines::env_get(&env, "ASN_CODEX_LOCK_MODE").as_deref() == Some("exists");
        Place { env, home, exists_only }
    }

    pub(super) fn server(&self) -> Result<AppServer, String> {
        AppServer::open(real_launch(&self.env, &crate::identity::home_dir().to_string_lossy())?)
    }
}

pub(super) fn told(shown: &str, id: &str, why: &str) -> String {
    elog!("[Codex 夥伴] 對話 {id}：{why}");
    shown.to_string()
}

pub(super) fn labels_open_at(home: &Path, exists_only: bool, except: &str) -> Vec<String> {
    let (by_id, _) = read_name_index(home);
    let open = locked_thread_ids(home, exists_only);
    by_id.into_iter().filter(|(id, _)| id != except && open.contains(id)).map(|(_, shown)| shown).collect()
}

impl Desk for RealDesk {
    fn recorded(&self, id: &str) -> bool {
        read_name_index(&Place::here().home).0.contains_key(id)
    }

    fn opened_ms(&self, id: &str) -> Option<u64> {
        let at = Place::here();
        held_since_ms(&at.home, id, at.exists_only)
    }

    fn open_labels(&self, except: &str) -> Vec<String> {
        let at = Place::here();
        labels_open_at(&at.home, at.exists_only, except)
    }

    fn look(&self, id: &str) -> Result<Option<Look>, String> {
        let at = Place::here();
        let mut srv = at.server().map_err(|e| told(unread_text(), id, &e))?;
        let read = srv.read_thread(id);
        srv.close();
        let found = read.map_err(|e| told(unread_text(), id, &e))?;
        Ok(found.map(|(thread, turns)| look_of(&thread, &turns, held_since_ms(&at.home, id, at.exists_only))))
    }

    fn rollout(&self, id: &str) -> Option<PathBuf> {
        rollout_of(&Place::here().home, id)
    }

    fn rename(&self, id: &str, label: &str) -> Result<(), String> {
        let at = Place::here();
        let mut srv = at.server().map_err(|e| told(not_renamed_text(), id, &e))?;
        let set = srv.set_name(id, label);
        srv.close();
        set.map_err(|e| told(not_renamed_text(), id, &e))?;
        match read_name_index(&at.home).0.get(id) {
            Some(now) if now == label => Ok(()),
            _ => Err(told(not_renamed_text(), id, "rename was accepted but the name index still has the old name")),
        }
    }

    fn resume(&self, config: &LaunchConfig, label: &str, cwd: &str, id: &str) -> Result<u32, String> {
        let profile = codex_profile(config).ok_or(no_profile_text())?;
        let (command, args, spawn_cwd) = build_spawn_spec(config, &LaunchReq { profile: &profile, name: label, cwd: cwd.to_string() })?;
        let mut args = resume_args(&args, &command, label, id)?;
        add_run_config(&mut args, &command, cwd, &open_env());
        crate::launch::win_term::clear_native_why();
        crate::launch::local::start_window_split(label, &command, &args, &spawn_cwd, false, false)
    }

    fn say(&self, id: &str, text: &str) -> Result<(), String> {
        succeed::say_real(id, text)
    }

    fn ask(&self, id: &str, who: &str, text: &str) -> Result<Box<dyn Asked>, String> {
        succeed::ask_real(id, who, text)
    }

    fn start_new(&self, config: &LaunchConfig, seat: &Seat, words: &str, made: &mut dyn FnMut(&str)) -> Result<(u32, String), String> {
        succeed::start_new_real(config, seat, words, made)
    }

    fn stop_turn(&self, os: &dyn Os, pid: Option<u32>, id: &str) -> Result<Stopped, String> {
        stop::stop_real(os, pid, id)
    }

    fn run_slash(&self, os: &dyn Os, pid: Option<u32>, id: &str, order: &Order, idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String> {
        slash::run_real(os, pid, id, order, idle_ms, sent)
    }

    fn hold_mail(&self, id: &str, hold: bool) {
        crate::bridge::engines::codex::mail_hold::set(id, hold);
    }

    fn open_talks(&self) -> Vec<OpenTalk> {
        let at = Place::here();
        let mut srv = match at.server() {
            Ok(srv) => srv,
            Err(e) => {
                elog!("[Codex 夥伴] 列不出開著的對話：{e}");
                return vec![];
            }
        };
        let written = |p: &std::path::Path| std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        let found = locked_thread_ids(&at.home, at.exists_only)
            .into_iter()
            .map(|id| {
                let look = srv.read_thread(&id).ok().flatten().map(|(thread, turns)| look_of(&thread, &turns, None));
                let locked = written(&at.home.join("thread-writer-locks").join(format!("{id}.lock")));
                let touched_ms = look.as_ref().and_then(|l| l.rollout.as_deref()).map_or(0, written).max(locked);
                OpenTalk { cwd: look.map(|l| l.cwd).unwrap_or_default(), id, touched_ms }
            })
            .collect();
        srv.close();
        found
    }

    fn release(&self, id: &str) {
        let env = open_env();
        if !daemon::holds(&env, id) {
            return;
        }
        let steps = [
            daemon::Step { method: "thread/resume", params: json!({ "threadId": id, "excludeTurns": true, "config": { "thread_unload_delay_secs": 0 } }) },
            daemon::Step { method: "thread/unsubscribe", params: json!({ "threadId": id }) },
        ];
        if let Err(e) = daemon::ask(&env, &steps) {
            elog!("[Codex 夥伴] 對話 {id}：請背景服務放開時失敗：{e}");
        }
    }
}
