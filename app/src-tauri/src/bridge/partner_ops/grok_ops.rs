use super::*;
use crate::i18n;

impl PartnerOps {
    pub(super) fn execute_adopt(&self, op: &Op, pid: u32) -> OpResult {
        use super::engines::grok_adopt as ga;
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        let table = os.processes();
        let Some(me) = table.iter().find(|p| p.pid == pid && switch::exe_stem(&p.name) == "grok") else {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.gone"));
        };
        let line = os.cmdline(pid).filter(|l| !l.trim().is_empty());
        let args = switch::parse_cmdline(line.as_deref().unwrap_or_default());
        if super::procscan::runs_in_background(&me.name, &args) || os.stdin_on_terminal(pid) == Some(false) {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.in_background"));
        }
        if switch::opened_by_asn(os, &table, pid) || in_mux_server(&table, pid) {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.already_here"));
        }
        let Some(home) = self.grok_home.lock().unwrap().clone() else { return failed(i18n::fixed("zh-Hant", "grok_adopt.no_home")) };
        let active = match ga::read_active(&home) {
            Ok(t) => t,
            Err(e) => return failed(e),
        };
        let started = os.started_ms(pid);
        let found = match ga::resolve(&active, pid, &|sid| ga::session_dir_exists(&home, sid), started) {
            Ok(f) => f,
            Err(e) => return failed(e),
        };
        let cfg = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)),
        };
        if let Err(why) = crate::launch::config::allowed_cwd(&cfg, &found.cwd) {
            return failed(i18n::text("zh-Hant", "grok_adopt.folder_not_allowed", &[("why", &why), ("hint", &self.env.allow_folder_hint())]));
        }
        if let Some(name) = self.acp_admin().and_then(|a| a.session_holder(&found.session_id)) {
            return failed(i18n::text("zh-Hant", "grok_adopt.in_use", &[("name", &name)]));
        }
        if let Err(why) = self.env.grok_term_ready(&cfg) {
            return failed(i18n::text("zh-Hant", "grok_adopt.untouched", &[("why", &why)]));
        }
        if started.is_none() {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.no_start_time"));
        }
        if (self.protect)(&op.name, pid) {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.guarded"));
        }
        let allowed = switch::kill_set_with(&table, pid, None, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.guarded"));
        }
        if os.started_ms(pid) != started {
            return failed(i18n::fixed("zh-Hant", "grok_adopt.just_ended"));
        }
        let carried = super::engines::grok_args::plan(&super::procscan::run_args(&me.name, &args));
        if !carried.dropped.is_empty() {
            self.log.line(&format!("adopt grok: pid={pid} launch args not carried over: {}", carried.dropped.join(" ")));
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, None, false) {
            return failed(i18n::text("zh-Hant", "grok_adopt.not_closed", &[("why", &e.to_string())]));
        }
        self.stage(op, "opening");
        let manual = ga::manual_command(&found, carried.mode.as_deref());
        let titles = [ga::worker_name(&found.cwd, ""), ga::worker_name(&found.cwd, &found.session_id)];
        let name = match self.env.resume_grok(&cfg, &found.cwd, &found.session_id, carried.mode.as_deref(), &titles) {
            Ok(n) => n,
            Err(e) => return failed(i18n::text("zh-Hant", "grok_adopt.not_opened", &[("command", &manual), ("why", &e)])),
        };
        let back = |live: u32| live != pid && os.alive(live) && os.processes().iter().any(|p| p.pid == live && switch::exe_stem(&p.name) == "grok");
        let seen = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || {
            ga::read_active(&home).is_ok_and(|t| ga::live_pids(&t, &found.session_id).into_iter().any(back))
        });
        if !seen {
            return unconfirmed(i18n::text("zh-Hant", "grok_adopt.not_seen", &[("name", &name), ("command", &manual)]));
        }
        let lost = if line.is_none() { i18n::fixed("zh-Hant", "grok_adopt.args_unread").to_string() } else { super::engines::pi_args::dropped_note(&carried.dropped) };
        ok(
            i18n::text("zh-Hant", "grok_adopt.done", &[("name", &name), ("lost", &lost)]),
            Some(json!({ "kind": "grok_term", "name": name, "old_pid": pid, "dropped_args": carried.dropped, "args_read": line.is_some() })),
        )
    }
}
