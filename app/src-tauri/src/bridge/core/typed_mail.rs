use super::super::mail::is_person_mail;
use super::*;
use crate::launch::term::Typed;

const BOOK_FILE: &str = "typed-mails.json";
const KEEP_MS: u64 = 30 * 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::bridge) enum Stage {
    Typing,
    Sent,
    Unsure,
    Told,
}

impl Stage {
    fn tag(self) -> &'static str {
        match self {
            Stage::Typing => "typing",
            Stage::Sent => "sent",
            Stage::Unsure => "unsure",
            Stage::Told => "told",
        }
    }

    fn from_tag(tag: &str) -> Option<Stage> {
        [Stage::Typing, Stage::Sent, Stage::Unsure, Stage::Told].into_iter().find(|s| s.tag() == tag)
    }
}

pub(in crate::bridge) type OwnerTyper = Arc<dyn Fn(&PartnerId, u32, &str, &dyn Fn() -> Result<(), String>) -> Typed + Send + Sync>;

pub(in crate::bridge) type OwnerSubmitter = Arc<dyn Fn(&PartnerId, &str, &str, &str, &dyn Fn() -> Result<(), String>) -> SubmitOutcome + Send + Sync>;

const FLIGHT_MAX_MS: u64 = 30 * 60_000;

const SUBMIT_UNSURE_TEXT: &str = "已交給它視窗裡的 ASN 外掛，但一直沒收到「已送進對話」的回報。可能排在選單或這一輪之後才會送進去，不會自動重送，也不會改由收發室代送。請到它的視窗看一下；等它這一輪做完還是沒看到這封信，再寄一次。";

struct Flight {
    mail_id: String,
    from: (String, String),
    turn_id: String,
    at: u64,
}

#[derive(Default)]
pub(in crate::bridge) struct SubmitState {
    submitter: Option<OwnerSubmitter>,
    flights: HashMap<String, Flight>,
    by_submit: HashSet<String>,
    waited: HashSet<String>,
}

impl SubmitState {
    pub(super) fn use_ops(&mut self, ops: Arc<PartnerOps>) {
        self.submitter = Some(Arc::new(move |partner: &PartnerId, sid: &str, id: &str, text: &str, mark: &dyn Fn() -> Result<(), String>| ops.submit_owner_mail(partner, sid, id, text, mark)));
    }
}

fn sender_of(m: &Mail) -> (String, String) {
    (m.from_node.clone(), m.from_agent.clone().unwrap_or_default())
}

pub(in crate::bridge) struct TypedBook {
    path: PathBuf,
    entries: Mutex<HashMap<MailId, (Stage, u64)>>,
    unreadable: Option<String>,
}

impl TypedBook {
    pub(super) fn load(work_dir: &std::path::Path, now: u64) -> TypedBook {
        let path = work_dir.join(BOOK_FILE);
        let read = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str::<serde_json::Map<String, Value>>(&text).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(e.to_string()),
        };
        let (found, unreadable) = match read {
            Ok(m) => (m, None),
            Err(e) => (Default::default(), Some(e)),
        };
        let entries = found
            .iter()
            .filter_map(|(id, v)| {
                let stage = Stage::from_tag(v.get("state")?.as_str()?)?;
                let at = v.get("at").and_then(Value::as_u64)?;
                (now.saturating_sub(at) < KEEP_MS).then(|| (MailId::from(id), (stage, at)))
            })
            .collect();
        TypedBook { path, entries: Mutex::new(entries), unreadable }
    }

    pub(super) fn unreadable(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }

    pub(super) fn stage(&self, id: &str) -> Option<Stage> {
        self.entries.lock().unwrap().get(id).map(|e| e.0)
    }

    pub(super) fn set(&self, id: &str, stage: Stage, now: u64) -> Result<(), String> {
        if let Some(why) = &self.unreadable {
            return Err(format!("{BOOK_FILE} 讀不了：{why}"));
        }
        let mut g = self.entries.lock().unwrap();
        let before = g.insert(id.into(), (stage, now));
        if let Err(e) = self.save(&g) {
            match before {
                Some(old) => g.insert(id.into(), old),
                None => g.remove(id),
            };
            return Err(e);
        }
        Ok(())
    }

    pub(super) fn forget(&self, id: &str) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let Some(old) = g.remove(id) else { return Ok(()) };
        if let Err(e) = self.save(&g) {
            g.insert(id.into(), old);
            return Err(e);
        }
        Ok(())
    }

    fn save(&self, entries: &HashMap<MailId, (Stage, u64)>) -> Result<(), String> {
        let all: serde_json::Map<String, Value> = entries.iter().map(|(k, (s, at))| (k.to_string(), json!({ "state": s.tag(), "at": at }))).collect();
        crate::settings::atomic::write(&self.path, Value::Object(all).to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }
}

pub(super) fn real() -> OwnerTyper {
    Arc::new(|partner: &PartnerId, pid: u32, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        #[cfg(all(term_host, not(test)))]
        {
            let Some(service) = crate::launch::term::global() else { return Typed::Skipped("終端服務還沒起來".into()) };
            #[cfg(windows)]
            let os = crate::launch::switch::RealOs;
            #[cfg(not(windows))]
            let os = crate::launch::term::term_ident::ProcOs::new();
            service.type_owner_mail(&os, partner, pid, text, mark)
        }
        #[cfg(not(all(term_host, not(test))))]
        {
            let _ = (partner, pid, text, mark);
            Typed::Skipped(String::new())
        }
    })
}

impl Core {
    pub(super) async fn type_owner_mail(&mut self, m: &Mail, to: &PartnerId, text: &str) -> Typed {
        if !is_person_mail(m) || m.is_system_notice() || self.engine_of(Some(to)) != "claude" || self.is_respond(Some(to)) {
            return Typed::Skipped(String::new());
        }
        let Some((pid, sid)) = self.window(Some(to)).filter(|w| w.pid != 0).map(|w| (w.pid, w.session_id.clone().unwrap_or_default())) else { return Typed::Skipped("找不到這個視窗的程序".into()) };
        if let Some(send) = self.owner_submit.submitter.clone().filter(|_| roster::mod_takes_submit(&self.cfg.status_dir, &sid, self.now)) {
            return self.submit_owner_mail(send, m, to, &sid, text).await;
        }
        if !roster::mod_takes_typed_mail(&self.cfg.status_dir, &sid, self.now) {
            return Typed::Skipped("視窗在等本人回應，或 ASN 外掛沒載入、版本太舊".into());
        }
        let (typer, book, partner, id, text, now) = (self.owner_typer.clone(), self.typed_book.clone(), to.clone(), m.id.clone(), text.to_string(), self.now);
        let joined = tokio::task::spawn_blocking(move || {
            let mark = || book.set(&id, Stage::Typing, now);
            typer(&partner, pid, &text, &mark)
        })
        .await;
        match joined {
            Ok(done) => {
                if matches!(done, Typed::Skipped(_)) {
                    if let Err(e) = self.typed_book.forget(&m.id) {
                        self.log.line(&format!("id={} cannot clear typed mark: {e}", m.id));
                    }
                }
                done
            }
            Err(e) if self.typed_book.stage(&m.id).is_some() => Typed::Unsure(e.to_string()),
            Err(e) => Typed::Skipped(e.to_string()),
        }
    }

    async fn submit_owner_mail(&mut self, send: OwnerSubmitter, m: &Mail, to: &PartnerId, sid: &str, text: &str) -> Typed {
        let turn_before = roster::mod_turn_state(&self.cfg.status_dir, sid).map(|s| s.0).unwrap_or_default();
        let (book, partner, id, body, sid_owned, now) = (self.typed_book.clone(), to.clone(), m.id.to_string(), text.to_string(), sid.to_string(), self.now);
        let joined = tokio::task::spawn_blocking(move || {
            let mark = || book.set(&id, Stage::Typing, now);
            send(&partner, &sid_owned, &id, &body, &mark)
        })
        .await;
        let outcome = match joined {
            Ok(o) => o,
            Err(e) if self.typed_book.stage(&m.id).is_some() => SubmitOutcome::Unsure(e.to_string()),
            Err(e) => SubmitOutcome::Skipped(e.to_string()),
        };
        match outcome {
            SubmitOutcome::Resolved => Typed::Sent,
            SubmitOutcome::Refused(why) | SubmitOutcome::Skipped(why) => {
                self.log.line(&format!("id={} owner mail not submitted by the plugin: {why}", m.id));
                if let Err(e) = self.typed_book.forget(&m.id) {
                    self.log.line(&format!("id={} cannot clear typed mark: {e}", m.id));
                }
                Typed::Skipped(String::new())
            }
            SubmitOutcome::Unsure(why) => {
                self.owner_submit.by_submit.insert(m.id.to_string());
                self.owner_submit.flights.insert(sid.to_string(), Flight { mail_id: m.id.to_string(), from: sender_of(m), turn_id: turn_before, at: self.now });
                Typed::Unsure(why)
            }
        }
    }

    pub(super) fn submit_must_wait(&mut self, m: &Mail, to: &PartnerId) -> bool {
        if self.owner_submit.flights.is_empty() || !is_person_mail(m) || m.is_system_notice() {
            return false;
        }
        let Some(sid) = self.window(Some(to)).and_then(|w| w.session_id.clone()) else { return false };
        let Some(flight) = self.owner_submit.flights.get(&sid) else { return false };
        let (done, same) = (self.flight_done(&sid, flight), flight.from == sender_of(m));
        if done {
            self.owner_submit.flights.remove(&sid);
            return false;
        }
        let wait = !same && wants_reply(m.expects_reply, &m.body);
        if wait && self.owner_submit.waited.insert(m.id.to_string()) {
            self.log.line(&format!("id={} waits: an earlier owner mail from another sender is still being submitted to the same window", m.id));
        }
        wait
    }

    fn flight_done(&self, sid: &str, f: &Flight) -> bool {
        if self.now.saturating_sub(f.at) > FLIGHT_MAX_MS {
            return true;
        }
        match roster::mod_turn_state(&self.cfg.status_dir, sid) {
            None => true,
            Some((turn, control)) => control.as_deref() == Some(f.mail_id.as_str()) || (!f.turn_id.is_empty() && !turn.is_empty() && turn != f.turn_id),
        }
    }

    pub(super) fn record_typed(&mut self, id: &str, stage: Stage) {
        if let Err(e) = self.typed_book.set(id, stage, self.now) {
            self.log.line(&format!("id={id} cannot record typed state {}: {e}", stage.tag()));
        }
    }

    pub(super) async fn settle_typed(&mut self, m: &Mail, stage: Stage) -> Option<String> {
        match stage {
            Stage::Sent | Stage::Told => {
                self.ack_ids(&[m.id.clone()]).await;
                None
            }
            Stage::Typing | Stage::Unsure => {
                let origin = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent: m.from_agent.clone().unwrap_or_default() };
                let to = m.to_agent.clone().unwrap_or_default();
                if self.tell_typing_unsure(&origin, &to).await { None } else { Some(to) }
            }
        }
    }

    pub(super) async fn tell_typing_unsure(&mut self, origin: &Origin, to: &str) -> bool {
        let text = if self.owner_submit.by_submit.contains(&origin.id.to_string()) {
            format!("你寄給「{to}」的信{SUBMIT_UNSURE_TEXT}")
        } else {
            format!("你寄給「{to}」的信打進它的輸入框時，沒辦法確認有沒有送出。不會自動重打，也不會改由收發室代送。請到它的視窗看一下：字還停在輸入框就按 Enter；它沒收到就再寄一次。")
        };
        if !self.send_back(origin, &text, None, Some(false)).await {
            return false;
        }
        self.owner_submit.by_submit.remove(&origin.id.to_string());
        self.record_typed(&origin.id, Stage::Told);
        self.ack_ids(&[origin.id.clone()]).await;
        true
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_owner_submitter(&mut self, f: OwnerSubmitter) {
        self.owner_submit.submitter = Some(f);
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_owner_typer(&mut self, f: OwnerTyper) {
        self.owner_typer = f;
    }
}
