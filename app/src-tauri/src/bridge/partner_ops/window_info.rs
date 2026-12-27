use super::*;

pub(super) struct WindowPlace {
    pub opened_by: &'static str,
    pub shell_chain: Vec<String>,
    pub term_state: Option<Value>,
}

impl PartnerOps {
    pub(super) fn window_place(&self, pid: u32, program: &str) -> WindowPlace {
        let os = self.env.os();
        let table = os.processes();
        #[cfg(desktop)]
        let term = crate::launch::term::partner_term_state_of(os, pid);
        #[cfg(desktop)]
        let live = term.as_ref().and_then(|s| match s.state {
            crate::launch::term::TermState::Off => None,
            crate::launch::term::TermState::Gone => Some(false),
            _ => Some(true),
        });
        #[cfg(not(desktop))]
        let live: Option<bool> = None;
        let (by_asn, show_term) = info_open_view(live, || in_mux_server(&table, pid), || switch::opened_by_asn(os, &table, pid));
        #[cfg(desktop)]
        let term_state = term.filter(|s| show_term && s.state != crate::launch::term::TermState::Off).map(|s| json!(s.state));
        #[cfg(not(desktop))]
        let term_state = None::<Value>.filter(|_| show_term);
        let named = |p: u32| table.iter().find(|x| x.pid == p).map(|x| clean(&x.name, 60));
        let mut shell_chain: Vec<String> = switch::ancestors(&table, pid).into_iter().rev().filter_map(named).collect();
        shell_chain.push(named(pid).unwrap_or_else(|| program.into()));
        let extra = shell_chain.len().saturating_sub(CHAIN_MAX);
        shell_chain.drain(..extra);
        WindowPlace { opened_by: if by_asn { "asn" } else { "user" }, shell_chain, term_state }
    }

    pub(super) fn info_pi(&self, w: &roster::Window) -> OpResult {
        let started = self.env.os().started_ms(w.pid);
        if started.is_some_and(|at| at > w.updated_at) {
            return failed(PI_WINDOW_GONE);
        }
        let place = self.window_place(w.pid, "pi");
        let mut r = json!({
            "pid": w.pid,
            "engine": "pi",
            "cwd": clean(&w.cwd, 300),
            "status": w.status,
            "opened_by": place.opened_by,
            "shell_chain": place.shell_chain,
            "mod_installed": w.mod_loaded,
        });
        let context = w.context_used.zip(w.context_limit).map(|(used, limit)| json!({ "used": used, "limit": limit, "percent": w.context_pct }));
        for (key, value) in [
            ("model", w.model.as_ref().map(|m| json!(m))),
            ("started_at", started.map(|at| json!(at))),
            ("term_state", place.term_state),
            ("context", context),
        ] {
            if let Some(value) = value {
                r[key] = value;
            }
        }
        if r.to_string().len() > RESULT_MAX_BYTES {
            r["shell_chain"] = json!([]);
        }
        ok("", Some(r))
    }
}
