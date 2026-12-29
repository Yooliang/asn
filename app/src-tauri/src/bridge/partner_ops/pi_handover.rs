use super::engines::{pi, pi_args, pi_control, pi_fail};
use super::*;
use crate::i18n;
use crate::launch::pi_models::safe_name;
use crate::partner::id::SessionId;

const LANG: &str = "zh-Hant";

pub(super) struct PiSide<'a> {
    pub(super) ops: &'a PartnerOps,
    pub(super) op: &'a Op,
    pub(super) window: &'a roster::Window,
}

struct Carried {
    args: Vec<String>,
    model: String,
    model_basis: &'static str,
    dropped: Option<Vec<String>>,
}

fn fresh_pi_session(now_ms: u64) -> Option<SessionId> {
    let random = crate::rand_id::uuid_v4();
    let time = format!("{:012x}", now_ms & 0xffff_ffff_ffff);
    format!("{}-{}-7{}", &time[..8], &time[8..], &random[15..]).parse().ok()
}

fn without_asn_ext(args: &[String]) -> Vec<String> {
    let mut kept = Vec::new();
    let mut rest = args.iter().peekable();
    while let Some(a) = rest.next() {
        let own = |p: &&String| {
            let p = p.replace('\\', "/");
            p.ends_with("pi-extension/index.ts") || p.ends_with("plugins/pi/index.ts")
        };
        if a == "-e" && rest.next_if(own).is_some() {
            continue;
        }
        kept.push(a.clone());
    }
    kept.retain(|a| a != crate::launch::pi::PI_APPROVE_ARG);
    kept
}

impl PartnerOps {
    pub(super) fn handover_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        self.with_handover_note(op, window.pid, || self.handover_with(op, &PiSide { ops: self, op, window }))
    }
}

impl PiSide<'_> {
    fn sid(&self) -> &str {
        self.window.session_id.as_deref().unwrap_or_default()
    }

    fn record(&self, sid: &str) -> Option<Value> {
        pi::read_record(&pi::windows_dir(&self.ops.env.pi_home()).join(format!("{sid}.json")))
    }

    fn registered_name(&self, sid: &str) -> Option<String> {
        self.record(sid)?.get("name")?.as_str().map(|n| n.trim().to_string())
    }

    fn current_name(&self) -> String {
        self.registered_name(self.sid()).unwrap_or_else(|| self.window.name.clone())
    }

    fn shares_name(&self) -> bool {
        let os = self.ops.env.os();
        let mine = self.registered_name(self.sid());
        let others = pi::read_windows(&pi::windows_dir(&self.ops.env.pi_home()), self.ops.env.now_ms(), |p| os.alive(p));
        others.iter().any(|w| w.session_id != self.window.session_id && w.session_id.as_deref().and_then(|s| self.registered_name(s)) == mine)
            || self.ops.typed_name_in_use(&self.current_name(), NameScope::Claude { except_pid: None })
            || self.ops.acp_admin().is_some_and(|a| a.name_in_use(&self.current_name()))
    }

    fn note_trouble(&self, what: &str, done: std::io::Result<()>) {
        if let Err(e) = done {
            self.ops.log.line(&format!("handover pi: {what}: {e}"));
        }
    }

    fn give_back_mail(&self, home: &Path) -> std::io::Result<()> {
        let os = self.ops.env.os();
        pi::release_inbox(home, self.sid());
        pi::settle_held(home, |sid| pi_control::live_window(home, sid, self.ops.env.now_ms(), |p| os.alive(p)).is_some()).map(|_| ())
    }

    fn plan(&self) -> Result<(LaunchConfig, String), String> {
        let env = &self.ops.env;
        let config = env.launch_config().map_err(|e| crate::bridge::launcher::setup_error(env.headless_viewable().is_some(), &e))?;
        if !config.profiles.contains_key("pi") {
            return Err(i18n::text(LANG, "pi.hand_no_profile", &[]));
        }
        let name = self.current_name();
        let mut req = LaunchReq { profile: "pi", name: &name, cwd: self.window.cwd.clone() };
        check_launch(&config, &mut req, &[], env.now_ms()).map_err(|e| i18n::text(LANG, "pi.hand_not_allowed", &[("why", &e), ("next", &env.allow_folder_hint())]))?;
        env.pi_can_join().map_err(|e| i18n::text(LANG, "pi.hand_cannot_join", &[("why", &e)]))?;
        Ok((config, req.cwd))
    }

    fn able(&self) -> Result<(Carried, LaunchConfig, String, engine_ops::ClosablePi), String> {
        if !is_compliant(&self.current_name()) {
            return Err(crate::launch::resume_name::NAME_RULE_TEXT.into());
        }
        if self.record(self.sid()).is_some_and(|v| !pi::in_a_window(&v)) {
            return Err(i18n::text(LANG, "pi.hand_not_window", &[]));
        }
        self.ops.reopen_preflight()?;
        if self.shares_name() {
            return Err(HANDOVER_SAME_NAME.into());
        }
        let (config, cwd) = self.plan()?;
        Ok((self.carried(&config)?, config, cwd, self.ops.closable_pi(self.window)?))
    }

    fn started_with(&self) -> Option<Vec<String>> {
        let os = self.ops.env.os();
        let line = os.cmdline(self.window.pid).filter(|l| !matches!(l.trim(), "" | "pi"))?;
        let exe = os.processes().into_iter().find(|p| p.pid == self.window.pid)?.name;
        Some(without_asn_ext(&super::procscan::run_args(&exe, &switch::parse_cmdline(&line))))
    }

    fn carried(&self, config: &LaunchConfig) -> Result<Carried, String> {
        let profile = &config.profiles["pi"].args;
        let started = self.started_with();
        let kept = pi_args::plan(started.as_deref().unwrap_or_default(), profile);
        if kept.dropped.iter().any(|d| d == "--api-key") {
            return Err(i18n::text(LANG, "pi.hand_key_in_args", &[]));
        }
        let now = self.record(self.sid()).unwrap_or_default();
        let field = |k: &str| now.get(k).and_then(Value::as_str).map(str::trim).filter(|v| safe_name(v)).map(String::from);
        let (args, model, model_basis) = match field("provider").zip(field("model")) {
            Some((provider, model)) => {
                let shown = format!("{provider}/{model}");
                (vec!["--provider".into(), provider, "--model".into(), model], shown, "record")
            }
            None => {
                let from = |args: &[String]| args.windows(2).rev().find(|w| w[0] == "--model").map(|w| w[1].clone());
                let model = from(profile).or_else(|| from(&kept.keep)).ok_or_else(|| i18n::text(LANG, "pi.hand_no_model", &[]))?;
                (kept.keep, model, "launch")
            }
        };
        let dropped = started.map(|_| kept.dropped.into_iter().filter(|d| !args.contains(d)).collect());
        Ok(Carried { args, model, model_basis, dropped })
    }
}

fn cannot_write(record: &Value, mail: &str) -> Option<OpResult> {
    let why = pi_fail::of_mail(record, mail)?;
    Some(if pi_fail::talk_broken(record, mail) { handover::wrote_none(&why) } else { failed(handoff_wait::fail_text(why.trim_end_matches('。'))) })
}

impl handover::HandoverSide for PiSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.current_name())
    }

    fn ready(&self) -> Result<(), String> {
        self.able().map(|_| ())
    }

    fn alone(&self) -> Result<(), String> {
        Ok(())
    }

    fn transcript(&self) -> Option<PathBuf> {
        crate::bridge::engines::pi_session::find(&self.ops.env.pi_agent_dir(), self.sid()).map(|f| f.path)
    }

    fn ask(&self, path: &Path) -> Result<Option<String>, OpResult> {
        let w = self.window;
        let t = switch::Target { pid: w.pid, session_id: self.sid().into(), name: w.name.clone(), cwd: w.cwd.clone(), status: w.status.clone(), args: vec![] };
        let (home, id) = (self.ops.env.pi_home(), crate::rand_id::uuid_v4());
        let told = self.ops.ask_in_window(self.op, &t, path, |text| pi::write_past_hold(&home, self.sid(), &id, &w.name, text, self.ops.env.now_ms()), &|| self.record(self.sid()).and_then(|v| cannot_write(&v, &id)));
        if told.is_err() {
            self.note_trouble("the unanswered handoff request is still in the inbox", pi::drop_mail(&home, self.sid(), &id));
        }
        told
    }

    fn hold_mail(&self, hold: bool) {
        let home = self.ops.env.pi_home();
        let done = if hold { pi::hold_inbox(&home, self.sid()).map(|_| ()) } else { self.give_back_mail(&home) };
        self.note_trouble(if hold { "mail could not be kept aside" } else { "mail could not be given back yet, will try again" }, done);
    }

    fn unchanged(&self) -> Result<(), String> {
        let os = self.ops.env.os();
        let here = pi_control::live_window(&self.ops.env.pi_home(), self.sid(), self.ops.env.now_ms(), |p| os.alive(p)).is_some_and(|w| w.pid == self.window.pid);
        if here { Ok(()) } else { Err(i18n::text(LANG, "handoff.window_changed", &[])) }
    }

    fn replace(&self, partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        let (ops, env) = (self.ops, &self.ops.env);
        if !env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let shown = self.shown();
        let (carried, config, cwd, old) = match self.able() {
            Ok(r) => r,
            Err(why) => return failed(why),
        };
        let Some(session) = fresh_pi_session(env.now_ms()) else { return failed(i18n::text(LANG, "pi.hand_no_talk", &[])) };
        if let Err(e) = ops.end_pi(self.op, &old) {
            return failed(e);
        }
        let os = env.os();
        if os.alive(old.pid) {
            return failed(i18n::text(LANG, "pi.hand_not_ended", &[]));
        }
        ops.stage(self.op, "opening");
        ops.note_handover_next(partner, self.sid(), &session);
        ops.note_inherit(session.clone(), partner);
        let sid = session.to_string();
        let home = env.pi_home();
        self.note_trouble("cannot note where unread mail goes next", pi::mail_goes_to(&home, self.sid(), Some(&sid)));
        let pid = match env.launch_pi_fresh(&pi_args::with_extra_args(&config, &carried.args), &shown, &cwd, &sid, first_words) {
            Ok(pid) => Some(pid),
            Err(e) if env.launch_parked() => {
                ops.log.line(&format!("handover pi: spawn timed out but the pane is parked for background reclaim, keep waiting for the window: {e}"));
                None
            }
            Err(e) => {
                self.note_trouble("unread mail may wait for the window that never opened", pi::mail_goes_to(&home, self.sid(), None));
                return reopen_retry::failed_after_close(i18n::text(LANG, "pi.hand_not_opened", &[("why", &e)]));
            }
        };
        let appeared = switch::wait_until(os, env.timing().appear_wait_ms, env.timing().poll_ms, || pi_control::live_window(&home, &sid, env.now_ms(), |p| os.alive(p)).is_some());
        if !appeared {
            return unconfirmed(i18n::text(LANG, "pi.hand_not_seen", &[]));
        }
        if let Some(lost) = carried.dropped.as_ref().filter(|d| !d.is_empty()) {
            ops.log.line(&format!("handover pi: launch args not carried over: {}", lost.join(" ")));
        }
        ok(
            i18n::text(LANG, "pi.hand_done", &[("note", &pi_args::dropped_note(carried.dropped.as_deref().unwrap_or_default()))]),
            Some(json!({ "engine": "pi", "pid": pid, "model": carried.model, "model_basis": carried.model_basis, "kept_terminal": old.kept_terminal, "dropped_args": carried.dropped })),
        )
    }
}
