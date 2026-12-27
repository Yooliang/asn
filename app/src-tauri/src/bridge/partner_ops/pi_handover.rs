use super::engines::{pi, pi_args, pi_control};
use super::*;
use crate::launch::pi_models::safe_name;
use crate::partner::id::SessionId;

struct PiSide<'a> {
    ops: &'a PartnerOps,
    op: &'a Op,
    window: &'a roster::Window,
}

struct Carried {
    args: Vec<String>,
    model: Option<String>,
    model_basis: &'static str,
    dropped: Vec<String>,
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

    fn shares_name(&self) -> bool {
        let os = self.ops.env.os();
        let mine = self.registered_name(self.sid());
        let others = pi::read_windows(&pi::windows_dir(&self.ops.env.pi_home()), self.ops.env.now_ms(), |p| os.alive(p));
        others.iter().any(|w| w.session_id != self.window.session_id && w.session_id.as_deref().and_then(|s| self.registered_name(s)) == mine)
            || self.ops.typed_name_in_use(&self.window.name, NameScope::Claude { except_pid: None })
            || self.ops.acp_admin().is_some_and(|a| a.name_in_use(&self.window.name))
    }

    fn plan(&self) -> Result<(LaunchConfig, String), String> {
        let env = &self.ops.env;
        let config = env.launch_config().map_err(|e| crate::bridge::launcher::setup_error(env.headless_viewable().is_some(), &e))?;
        if !config.profiles.contains_key("pi") {
            return Err("這台電腦的啟動設定裡沒有 pi，沒辦法開新的，所以沒有換班".into());
        }
        let mut req = LaunchReq { profile: "pi", name: &self.window.name, cwd: self.window.cwd.clone() };
        check_launch(&config, &mut req, &[], env.now_ms()).map_err(|e| format!("{e}，所以沒有換班；{}", env.allow_folder_hint()))?;
        env.pi_can_join().map_err(|e| format!("{e}。這次沒有換班"))?;
        Ok((config, req.cwd))
    }

    fn carried(&self, config: &LaunchConfig) -> Carried {
        let os = self.ops.env.os();
        let started = os.processes().iter().find(|p| p.pid == self.window.pid).map(|p| super::procscan::run_args(&p.name, &switch::parse_cmdline(&os.cmdline(self.window.pid).unwrap_or_default()))).unwrap_or_default();
        let kept = pi_args::plan(&without_asn_ext(&started), &config.profiles["pi"].args);
        let now = self.record(self.sid()).unwrap_or_default();
        let field = |k: &str| now.get(k).and_then(Value::as_str).map(str::trim).filter(|v| safe_name(v)).map(String::from);
        match field("provider").zip(field("model")) {
            Some((provider, model)) => Carried {
                model: Some(format!("{provider}/{model}")),
                model_basis: "record",
                args: ["--provider".into(), provider, "--model".into(), model].into(),
                dropped: kept.dropped.into_iter().filter(|d| d != "--provider" && d != "--model").collect(),
            },
            None => Carried {
                model: kept.keep.chunks(2).find(|c| c[0] == "--model").map(|c| c[1].clone()),
                model_basis: "launch",
                args: kept.keep,
                dropped: kept.dropped,
            },
        }
    }
}

impl handover::HandoverSide for PiSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.window.name)
    }

    fn ready(&self) -> Result<(), String> {
        if !is_compliant(&self.window.name) {
            return Err(crate::launch::resume_name::NAME_RULE_TEXT.into());
        }
        self.ops.reopen_preflight()?;
        if self.shares_name() {
            return Err(HANDOVER_SAME_NAME.into());
        }
        self.plan()?;
        self.ops.closable_pi(self.window).map(|_| ())
    }

    fn alone(&self) -> Result<(), String> {
        Ok(())
    }

    fn transcript(&self) -> Option<PathBuf> {
        self.ops.find_pi_session(self.sid()).map(|f| f.path)
    }

    fn ask(&self, path: &Path) -> Result<Option<String>, OpResult> {
        let w = self.window;
        let t = switch::Target { pid: w.pid, session_id: self.sid().into(), name: w.name.clone(), cwd: w.cwd.clone(), status: w.status.clone(), args: vec![] };
        self.ops.ask_in_window(self.op, &t, path)
    }

    fn unchanged(&self) -> Result<(), String> {
        let os = self.ops.env.os();
        let same = pi_control::live_window(&self.ops.env.pi_home(), self.sid(), self.ops.env.now_ms(), |p| os.alive(p)).is_some_and(|w| w.pid == self.window.pid && w.name == self.window.name);
        if same { Ok(()) } else { Err("這個視窗在等待交接期間換了，請重新操作".into()) }
    }

    fn replace(&self, partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        let (ops, env, name) = (self.ops, &self.ops.env, self.window.name.as_str());
        if !env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let ready = self.plan().and_then(|plan| Ok((plan, ops.closable_pi(self.window)?)));
        let ((config, cwd), old) = match ready {
            Ok(r) => r,
            Err(why) => return failed(why),
        };
        let Some(session) = fresh_pi_session(env.now_ms()) else { return failed("新對話的編號產生不出來，沒有換班") };
        let carried = self.carried(&config);
        if let Err(e) = ops.end_pi(self.op, &old) {
            return failed(e);
        }
        let os = env.os();
        if os.alive(old.pid) {
            return failed("原本的 pi 還沒結束，所以沒有開新的");
        }
        ops.stage(self.op, "opening");
        ops.note_handover_next(partner, self.sid(), &session);
        ops.note_inherit(session.clone(), partner);
        let sid = session.to_string();
        let pid = match env.launch_pi_fresh(&pi_args::with_extra_args(&config, &carried.args), name, &cwd, &sid, first_words) {
            Ok(pid) => Some(pid),
            Err(e) if env.launch_parked() => {
                ops.log.line(&format!("handover pi: spawn timed out but the pane is parked for background reclaim, keep waiting for the window: {e}"));
                None
            }
            Err(e) => return reopen_retry::failed_after_close(format!("原本的 pi 已關閉，新的沒開起來（{e}）。原本的對話還在，可以按「喚醒」接回")),
        };
        let home = env.pi_home();
        let appeared = switch::wait_until(os, env.timing().appear_wait_ms, env.timing().poll_ms, || pi_control::live_window(&home, &sid, env.now_ms(), |p| os.alive(p)).is_some());
        if !appeared {
            return unconfirmed("原本的 pi 已關閉，新的開了但還沒出現在名單上（可能卡在啟動，或 ASN 的 pi 擴充沒載入）");
        }
        match pi::carry_inbox(&home, self.sid(), &sid) {
            Ok(0) => {}
            Ok(n) => ops.log.line(&format!("handover pi: moved {n} unread mail to the new session")),
            Err(e) => ops.log.line(&format!("handover pi: unread mail left in the old inbox: {e}")),
        }
        if !carried.dropped.is_empty() {
            ops.log.line(&format!("handover pi: launch args not carried over: {}", carried.dropped.join(" ")));
        }
        ok(
            format!("已換班，新的 pi 接手了{}", pi_args::dropped_note(&carried.dropped)),
            Some(json!({ "engine": "pi", "pid": pid, "model": carried.model, "model_basis": carried.model_basis, "kept_terminal": old.kept_terminal, "dropped_args": carried.dropped })),
        )
    }
}
