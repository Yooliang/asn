use super::codex_manage::CODEX_ENGINE;
use super::*;
use crate::bridge::engines::codex_ops;
use crate::bridge::known::Known;
use crate::launch::auto_resume::PERM_UNREAD;
use crate::launch::logout_list::Row;

const AT_ONCE: usize = 8;
const ROUNDS: usize = 3;
const TERMINAL_ENGINE: &str = "terminal";
const BUSY_OR_NOT: Option<&str> = Some("idle");

#[derive(Clone)]
enum Kind {
    Claude(u32),
    Pi(Box<roster::Window>),
    Codex(u32),
    Worker,
    Pane(String),
    Other(String),
}

#[derive(Clone)]
pub(crate) struct OpenPartner {
    pub row: Row,
    pub by_asn: bool,
    pub busy: bool,
    kind: Kind,
    guarded: bool,
}

impl OpenPartner {
    fn pid(&self) -> Option<u32> {
        match &self.kind {
            Kind::Claude(pid) | Kind::Codex(pid) => Some(*pid),
            Kind::Pi(w) => Some(w.pid),
            Kind::Worker | Kind::Pane(_) | Kind::Other(_) => None,
        }
    }
}

#[derive(serde::Serialize, Debug, Default, PartialEq)]
pub(crate) struct OpenCount {
    pub open: usize,
    pub busy: usize,
    pub pi: usize,
    pub outside: usize,
    pub other: usize,
}

pub(crate) fn count(all: &[OpenPartner]) -> OpenCount {
    let (other, known): (Vec<&OpenPartner>, Vec<_>) = all.iter().partition(|p| matches!(p.kind, Kind::Other(_)));
    let ours: Vec<&&OpenPartner> = known.iter().filter(|p| p.by_asn).collect();
    OpenCount { open: ours.len(), busy: ours.iter().filter(|p| p.busy).count(), pi: ours.iter().filter(|p| p.row.engine == PI_ENGINE).count(), outside: known.len() - ours.len(), other: other.len() }
}

#[derive(Debug, PartialEq)]
pub(crate) enum CloseFail {
    NoList,
    NotSaved(String),
    Left(Vec<String>),
}

fn is_busy(w: &roster::Window) -> bool {
    w.status.as_deref() == Some("busy")
}

impl PartnerOps {
    fn known_id(&self, session: &str, pid: u32) -> Option<PartnerId> {
        let directory = self.directory.lock().unwrap().clone()?;
        let started = self.env.os().started_ms(pid);
        started.and_then(|at| directory.by_process(ProcRef(pid, at))).or_else(|| directory.by_session(&session.parse().ok()?))
    }

    fn row_of(&self, w: &roster::Window, engine: &str) -> Row {
        let session = w.session_id.clone().unwrap_or_default();
        let id = self.known_id(&session, w.pid);
        Row { name: w.name.clone(), id, engine: engine.into(), session, cwd: w.cwd.clone(), ..Row::default() }
    }

    fn open_claude(&self, known: &Known, table: &[Proc]) -> Option<Vec<OpenPartner>> {
        let os = self.env.os();
        let windows = roster::read_local_with(self.dirs.sessions.clone(), &self.dirs.status, |p, _| crate::launch::live_process::live_claude_pid(os, table, p), 0, "", self.env.now_ms())?;
        let facts = known.entries();
        let one = |w: roster::Window| {
            let mut row = self.row_of(&w, CLAUDE_ENGINE);
            let recorded = facts.iter().find(|e| !row.session.is_empty() && e.facts.session == row.session);
            if let Some(e) = recorded {
                row.hidden = e.facts.hidden;
                row.name = e.name.clone();
            }
            row.perm = match os.cmdline(w.pid) {
                Some(line) => crate::launch::auto_resume::perm_args_from_cmdline(&line),
                None => recorded.map(|e| e.facts.perm.clone()).unwrap_or_default(),
            };
            row.perm.retain(|a| a != PERM_UNREAD);
            OpenPartner { row, by_asn: switch::opened_by_asn(os, table, w.pid), busy: is_busy(&w), guarded: (self.protect)(&w.name, w.pid), kind: Kind::Claude(w.pid) }
        };
        Some(windows.into_iter().map(one).collect())
    }

    fn open_pi(&self, table: &[Proc]) -> Vec<OpenPartner> {
        let os = self.env.os();
        let dir = super::engines::pi::windows_dir(&self.env.pi_home());
        let windows = super::engines::pi::read_windows(&dir, self.env.now_ms(), |p| os.alive(p));
        let one = |w: roster::Window| OpenPartner { row: self.row_of(&w, PI_ENGINE), by_asn: switch::opened_by_asn(os, table, w.pid), busy: is_busy(&w), guarded: (self.protect)(&w.name, w.pid), kind: Kind::Pi(Box::new(w)) };
        windows.into_iter().map(one).collect()
    }

    fn codex_windows(&self) -> Vec<(Partner, String, u32)> {
        let directory = self.directory.lock().unwrap().clone().filter(|_| self.env.codex_manage());
        let Some(directory) = directory else { return Vec::new() };
        let desk = self.env.codex_desk();
        let talk = |p: Partner| {
            let session = directory.session_of(&p.id)?.to_string();
            let since = Some(&session).filter(|s| roster::valid_sid(s)).and_then(|s| desk.opened_ms(s))?;
            Some((since, p, session))
        };
        let mut talks: Vec<_> = directory.list().into_iter().filter(|p| p.engine.0 == CODEX_ENGINE).filter_map(talk).collect();
        talks.sort_by_key(|(since, ..)| std::cmp::Reverse(*since));
        let listed = std::cell::OnceCell::new();
        let all_open = || listed.get_or_init(|| desk.open_talks()).clone();
        let mut out: Vec<(Partner, String, u32)> = Vec::new();
        for (_, p, session) in talks {
            let Ok(found) = self.codex_target_among(&p.id, &session, &all_open) else { continue };
            if crate::bridge::own_windows::is_own(found.pid, Some(&session)) && !out.iter().any(|(.., pid)| *pid == found.pid) {
                out.push((p, session, found.pid));
            }
        }
        out
    }

    fn open_codex(&self, known: &Known, table: &[Proc]) -> Vec<OpenPartner> {
        let facts = known.entries();
        let one = |(p, session, pid): (Partner, String, u32)| {
            let by_asn = switch::opened_by_asn(self.env.os(), table, pid);
            let look = if by_asn { self.env.codex_desk().look(&session) } else { Err(String::new()) };
            let (busy, cwd) = match look {
                Ok(look) => {
                    let look = look?;
                    (!switch::is_idle(Some(look.status)), look.cwd)
                }
                Err(_) => (true, facts.iter().find(|e| e.facts.session == session).map(|e| e.facts.cwd.clone()).unwrap_or_default()),
            };
            let shown = p.display.to_string();
            let guarded = (self.protect)(&shown, pid);
            let row = Row { name: shown, id: Some(p.id), engine: CODEX_ENGINE.into(), session, cwd, ..Row::default() };
            Some(OpenPartner { row, by_asn, busy, guarded, kind: Kind::Codex(pid) })
        };
        std::thread::scope(|s| {
            let one = &one;
            let running: Vec<_> = self.codex_windows().into_iter().map(|w| s.spawn(move || one(w))).collect();
            running.into_iter().filter_map(|t| t.join().ok().flatten()).collect()
        })
    }

    fn end_codex(&self, row: &Row) -> Result<(), String> {
        let id = row.id.as_ref().ok_or("no partner id")?;
        codex_ops::close(self.env.os(), &self.env.timing(), &|| self.codex_target(id, &row.session), BUSY_OR_NOT)?;
        if !self.codex_let_go(&row.session) {
            self.log.line(&format!("logout: codex talk {} still held by the background service", row.session));
        }
        Ok(())
    }

    fn open_workers(&self) -> Vec<OpenPartner> {
        let (Some(acp), Some(directory)) = (self.acp_admin(), self.directory.lock().unwrap().clone()) else { return Vec::new() };
        let live = |p: &Partner| directory.worker_ids(&p.id, &p.engine).iter().filter_map(|w| WorkerKey::new(w)).find(|k| acp.has_worker(k));
        let one = |p: Partner| {
            let info = acp.info(&live(&p)?)?;
            let busy = info.get("status").and_then(Value::as_str) == Some("busy");
            let row = Row { name: p.display.to_string(), id: Some(p.id), engine: ACP_ENGINE.into(), ..Row::default() };
            Some(OpenPartner { row, by_asn: true, busy, guarded: false, kind: Kind::Worker })
        };
        directory.list().into_iter().filter(|p| p.engine.0 == ACP_ENGINE).filter_map(one).collect()
    }

    fn open_panes(&self, seen: &[OpenPartner]) -> Vec<OpenPartner> {
        let one = |p: crate::launch::stuck_resume::PartnerRef| {
            let id = p.session_id.parse().ok().and_then(|s| self.directory.lock().unwrap().clone()?.by_session(&s));
            let row = Row { name: p.name, id, engine: CLAUDE_ENGINE.into(), session: p.session_id, cwd: p.cwd, ..Row::default() };
            OpenPartner { row, by_asn: true, busy: false, guarded: false, kind: Kind::Pane(p.id) }
        };
        let other = |p: crate::launch::stuck_resume::PartnerRef| {
            let row = Row { name: p.name, engine: TERMINAL_ENGINE.into(), cwd: p.cwd, ..Row::default() };
            OpenPartner { row, by_asn: true, busy: false, guarded: false, kind: Kind::Other(p.id) }
        };
        let used: Vec<String> = seen.iter().filter_map(OpenPartner::pid).filter_map(|pid| self.env.os().mux_session_of(pid)).collect();
        let free = |p: &crate::launch::stuck_resume::PartnerRef| !used.contains(&p.id) && !(self.protect)(&p.name, 0);
        self.env.partner_panes().into_iter().filter(free).map(one).chain(self.env.other_panes().into_iter().filter(free).map(other)).collect()
    }

    pub(crate) fn open_now(&self, known: &Known) -> Option<Vec<OpenPartner>> {
        let table = self.env.os().processes();
        let mut all = self.open_claude(known, &table)?;
        all.extend(self.open_pi(&table));
        all.extend(self.open_codex(known, &table));
        all.extend(self.open_panes(&all));
        all.extend(self.open_workers());
        all.retain(|p| !p.guarded);
        Some(all)
    }

    fn end(&self, p: &OpenPartner) -> Result<(), String> {
        let done = |r: OpResult| if r.status == "ok" { Ok(()) } else { Err(r.detail) };
        match &p.kind {
            Kind::Worker => Ok(()),
            Kind::Pane(id) => self.env.stop_pane(id).or_else(|why| if self.env.partner_panes().iter().any(|p| p.id == *id) { Err(why) } else { Ok(()) }),
            Kind::Other(id) => self.env.stop_other_pane(id).or_else(|why| if self.env.other_panes().iter().any(|p| p.id == *id) { Err(why) } else { Ok(()) }),
            Kind::Codex(_) => self.end_codex(&p.row),
            Kind::Pi(w) => done(self.end_pi(w, &|| {})),
            Kind::Claude(pid) => done(self.close_here(&switch::resolve(self.env.os(), &self.dirs.sessions, *pid, None)?)),
        }
    }

    fn end_in_turn(&self, p: &OpenPartner) -> Result<(), String> {
        let key: Vec<String> = p.row.id.iter().map(|id| lock_key(&id.to_string())).collect();
        if !self.claim(&key) {
            return Err("another operation is running".into());
        }
        let r = self.end(p);
        self.release(&key);
        r
    }

    pub(crate) fn close_all(&self, known: &Known, save: &dyn Fn(&[Row]) -> Result<(), String>) -> Result<(), CloseFail> {
        for round in 0..=ROUNDS {
            let ours: Vec<OpenPartner> = self.open_now(known).ok_or(CloseFail::NoList)?.into_iter().filter(|p| p.by_asn).collect();
            let (workers, windows): (Vec<_>, Vec<_>) = ours.iter().cloned().partition(|p| matches!(p.kind, Kind::Worker));
            if round > 0 && windows.is_empty() {
                return Ok(());
            }
            if round == ROUNDS {
                return Err(CloseFail::Left(windows.into_iter().map(|p| p.row.name).collect()));
            }
            save(&ours.iter().map(|p| p.row.clone()).collect::<Vec<_>>()).map_err(|e| {
                if round == 0 {
                    return CloseFail::NotSaved(e);
                }
                self.log.line(&format!("logout: list not saved again: {e}"));
                CloseFail::Left(windows.iter().map(|p| p.row.name.clone()).collect())
            })?;
            self.log.line(&format!("logout: closing {} partner window(s), {} background worker(s) stop with the bridge", windows.len(), workers.len()));
            let mut left = Vec::new();
            for some in windows.chunks(AT_ONCE) {
                let results: Vec<Result<(), String>> = std::thread::scope(|s| {
                    let running: Vec<_> = some.iter().map(|p| s.spawn(move || self.end_in_turn(p))).collect();
                    running.into_iter().map(|t| t.join().unwrap_or_else(|_| Err("closing stopped halfway".into()))).collect()
                });
                for (p, r) in some.iter().zip(results) {
                    if let Err(why) = r {
                        self.log.line(&format!("logout: {} not closed: {why}", clean(&p.row.name, PARTNER_NAME_MAX)));
                        left.push(p.row.name.clone());
                    }
                }
            }
            if !left.is_empty() {
                return Err(CloseFail::Left(left));
            }
        }
        Ok(())
    }
}
