use super::*;

pub(super) struct Adopting {
    pub app: &'static str,
    pub engine: &'static str,
    pub pid: u32,
    pub program: String,
    pub line: Option<String>,
    pub args: Vec<String>,
    started: Option<u64>,
}

impl Adopting {
    fn running(&self, os: &dyn switch::Os, table: &[switch::Proc]) -> bool {
        self.started.is_some() && os.started_ms(self.pid) == self.started && table.iter().any(|p| p.pid == self.pid && engine_at(os, p) == Some(self.engine))
    }
}

pub(super) fn engine_at(os: &dyn switch::Os, p: &switch::Proc) -> Option<&'static str> {
    super::procscan::engine_of_process(&p.name, &switch::parse_cmdline(os.cmdline(p.pid).as_deref().unwrap_or_default()))
}

impl PartnerOps {
    pub(super) fn adopting(&self, pid: u32, engine: &'static str, app: &'static str) -> Result<Adopting, OpResult> {
        if !self.env.allow_remote() {
            return Err(failed(CONSENT_OFF));
        }
        let os = self.env.os();
        let table = os.processes();
        let Some(me) = table.iter().find(|p| p.pid == pid && engine_at(os, p) == Some(engine) && crate::bridge::own_windows::is_own(pid, None)) else {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_gone", &[("app", app)])));
        };
        let line = os.cmdline(pid).filter(|l| !l.trim().is_empty());
        let args = switch::parse_cmdline(line.as_deref().unwrap_or_default());
        let mine = Adopting { app, engine, pid, program: me.name.clone(), started: os.started_ms(pid), line, args };
        if super::procscan::runs_in_background(&mine.program, &mine.args) || os.stdin_on_terminal(pid) == Some(false) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_background", &[("app", mine.app)])));
        }
        if switch::opened_by_asn(os, &table, pid) || in_mux_server(&table, pid) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_in_asn", &[("app", mine.app)])));
        }
        Ok(mine)
    }

    pub(super) fn close_adopted(&self, op: &Op, mine: &Adopting, busy: &dyn Fn() -> Option<OpResult>) -> Result<bool, OpResult> {
        let (os, pid) = (self.env.os(), mine.pid);
        let table = os.processes();
        if (self.protect)(&op.name, pid) || !mine.running(os, &table) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[])));
        }
        let host = switch::asn_host_of(os, &table, pid);
        let allowed = switch::kill_set_with(&table, pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[])));
        }
        if let Some(why) = busy() {
            return Err(why);
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, host, host.is_some()) {
            return Err(failed(if os.alive(pid) {
                crate::i18n::text("zh-Hant", "partner.adopt_close_failed", &[("app", mine.app), ("why", &e)])
            } else {
                crate::i18n::text("zh-Hant", "partner.adopt_close_tail_failed", &[("app", mine.app), ("why", &e)])
            }));
        }
        if os.alive(pid) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_still_running", &[("app", mine.app)])));
        }
        Ok(host.is_none())
    }
}
