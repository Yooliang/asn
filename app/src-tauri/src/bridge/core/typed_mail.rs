use super::super::mail::{from_address, is_person_mail};
use super::super::partner_ops::{MailFrom, SUBMIT_NO_RESEND, SUBMIT_REMOVED, TORN_READ_GRACE_MS};
use super::typed_turn::Turn;
use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Typed {
    Skipped(String),
    Sent,
    Unsure(String),
}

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

pub(in crate::bridge) type OwnerSubmitter = Arc<dyn Fn(&PartnerId, &str, &str, MailFrom<'_>, &str, &dyn Fn() -> Result<(), String>) -> SubmitOutcome + Send + Sync>;

const SUBMIT_IDLE_PATIENCE_MS: u64 = 5 * 60_000;

const SUBMIT_HARD_MAX_MS: u64 = 30 * 60_000;

const WAITED_MAX: usize = 1000;

const SUBMIT_MISSED_TEXT: &str = "沒有送進它的視窗：視窗裡的 ASN 外掛把這封信擋下了。這封信已經收下，不會自動代送，請再寄一次。";

const SUBMIT_UNSURE_TEXT: &str = "已交給它視窗裡的 ASN 外掛，但一直沒收到「已送進對話」的回報。可能排在選單或這一輪之後才會送進去，不會自動重送，也不會改由收發室代送。請到它的視窗看一下；等它這一輪做完還是沒看到這封信，再寄一次。";

#[derive(Clone)]
struct Flight {
    ask: String,
    mail_id: String,
    from: (String, String),
    name: String,
    sid: String,
    at: u64,
    told: bool,
    torn_since: Option<u64>,
}

enum Verdict {
    Wait,
    Sent,
    Unsure,
    Missed(String),
    Torn,
}

#[derive(Default)]
pub(in crate::bridge) struct SubmitState {
    submitter: Option<OwnerSubmitter>,
    flights: crate::key_tables::SessionIdTable<Vec<Flight>>,
    by_submit: crate::key_tables::MailIdSet,
    waited: crate::key_tables::MailIdSet,
    by_worker: crate::key_tables::MailIdSet,
}

impl SubmitState {
    pub(super) fn clock_back(&mut self, now: u64) {
        for f in self.flights.values_mut().flatten() {
            f.at = f.at.min(now);
            f.torn_since = f.torn_since.map(|t| t.min(now));
        }
    }

    pub(super) fn use_ops(&mut self, ops: Arc<PartnerOps>) {
        self.submitter = Some(Arc::new(move |partner: &PartnerId, sid: &str, id: &str, mail_from: MailFrom<'_>, text: &str, mark: &dyn Fn() -> Result<(), String>| ops.submit_owner_mail(partner, sid, id, mail_from, text, mark)));
    }
}

fn sender_of(m: &Mail) -> (String, String) {
    (m.from_node.clone(), m.from_agent.clone().unwrap_or_default())
}

#[derive(Clone)]
struct Entry {
    stage: Stage,
    at: u64,
    flight: Option<Flight>,
    turn: Option<Turn>,
}

impl Entry {
    fn to_json(&self) -> Value {
        let mut v = json!({ "state": self.stage.tag(), "at": self.at });
        if let Some(f) = &self.flight {
            v["waiting"] = json!({ "sid": f.sid, "name": f.name, "from_node": f.from.0, "from_agent": f.from.1, "at": f.at });
        }
        if let Some(turn) = &self.turn {
            v["turn"] = turn.save();
        }
        v
    }

    fn from_json(id: &str, v: &Value) -> Option<Entry> {
        let text = |w: &Value, k: &str| w[k].as_str().map(str::to_string);
        let flight = v.get("waiting").and_then(|w| {
            Some(Flight { ask: id.to_string(), mail_id: id.to_string(), from: (text(w, "from_node")?, text(w, "from_agent")?), name: text(w, "name")?, sid: text(w, "sid")?, at: w["at"].as_u64()?, told: false, torn_since: None })
        });
        Some(Entry { stage: Stage::from_tag(v.get("state")?.as_str()?)?, at: v.get("at")?.as_u64()?, flight, turn: v.get("turn").and_then(Turn::read) })
    }
}

pub(in crate::bridge) struct TypedBook {
    path: PathBuf,
    entries: Mutex<HashMap<MailId, Entry>>,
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
            .filter_map(|(id, v)| Entry::from_json(id, v).filter(|e| now.saturating_sub(e.at) < KEEP_MS).map(|e| (MailId::from(id), e)))
            .collect();
        TypedBook { path, entries: Mutex::new(entries), unreadable }
    }

    pub(super) fn unreadable(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }

    pub(super) fn stage(&self, id: &str) -> Option<Stage> {
        self.entries.lock().unwrap().get(id).map(|e| e.stage)
    }

    pub(super) fn turn(&self, id: &str) -> Option<Turn> {
        self.entries.lock().unwrap().get(id).and_then(|e| e.turn.clone())
    }

    pub(super) fn open_sids(&self) -> Vec<String> {
        self.entries.lock().unwrap().values().filter_map(|e| e.turn.as_ref().map(|t| t.sid.clone())).collect()
    }

    pub(super) fn since(&self, id: &str) -> Option<u64> {
        self.entries.lock().unwrap().get(id).map(|e| e.at)
    }

    pub(super) fn follow(&self, id: &str, turn: Turn) -> Result<(), String> {
        let Some(old) = self.entries.lock().unwrap().get(id).cloned() else { return Err("no typed mark to follow".into()) };
        self.put(id, |_| Entry { turn: Some(turn), ..old })
    }

    pub(super) fn unfollow(&self, id: &str) -> Result<(), String> {
        let old = self.entries.lock().unwrap().get(id).filter(|e| e.turn.is_some()).cloned();
        old.map_or(Ok(()), |old| self.put(id, |_| Entry { turn: None, ..old }))
    }

    pub(super) fn set(&self, id: &str, stage: Stage, now: u64) -> Result<(), String> {
        if let Some(why) = &self.unreadable {
            return Err(format!("{BOOK_FILE} 讀不了：{why}"));
        }
        self.put(id, |old| Entry { stage, at: now, flight: old.and_then(|e| e.flight.clone()).filter(|_| stage != Stage::Told), turn: old.and_then(|e| e.turn.clone()).filter(|_| stage == Stage::Sent) })
    }

    fn watch(&self, id: &str, flight: Option<Flight>) -> Result<(), String> {
        let Some(old) = self.entries.lock().unwrap().get(id).cloned().filter(|e| e.flight.is_some() || flight.is_some()) else { return Ok(()) };
        let stage = if flight.is_some() { Stage::Sent } else { old.stage };
        self.put(id, |_| Entry { flight, stage, ..old })
    }

    fn unsettled(&self) -> Vec<Flight> {
        self.entries.lock().unwrap().values().filter(|e| e.stage == Stage::Sent).filter_map(|e| e.flight.clone()).collect()
    }

    fn put(&self, id: &str, new: impl FnOnce(Option<&Entry>) -> Entry) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let entry = new(g.get(id));
        let before = g.insert(id.into(), entry);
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

    fn save(&self, entries: &HashMap<MailId, Entry>) -> Result<(), String> {
        let all: serde_json::Map<String, Value> = entries.iter().map(|(k, e)| (k.to_string(), e.to_json())).collect();
        crate::settings::atomic::write(&self.path, Value::Object(all).to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }
}

impl Core {
    pub(super) fn window_has_plugin(&self, to: Option<&PartnerId>) -> bool {
        if self.engine_of(to) != "claude" {
            return true;
        }
        let Some(sid) = self.window(to).and_then(|w| w.session_id.clone()) else { return true };
        roster::mod_status_loaded(&self.cfg.status_dir, &sid, self.now)
    }

    pub(super) async fn owner_mail_into_window(&mut self, m: &Mail, to: &PartnerId, body: &str) -> Typed {
        if !is_person_mail(m) || m.is_system_notice() || self.engine_of(Some(to)) != "claude" || self.is_respond(Some(to)) {
            return Typed::Skipped(String::new());
        }
        if self.owner_submit.by_worker.contains(&m.id) {
            return Typed::Skipped(crate::i18n::text("zh-Hant", "mail.typed_by_worker", &[]));
        }
        if body.trim_start().starts_with(['/', '!']) {
            return Typed::Skipped("內文開頭是 / 或 !，不直接送進視窗".into());
        }
        let Some(sid) = self.window(Some(to)).filter(|w| w.pid != 0).map(|w| w.session_id.clone().unwrap_or_default()) else { return Typed::Skipped("找不到這個視窗的程序".into()) };
        let Some(send) = self.owner_submit.submitter.clone().filter(|_| roster::mod_takes_submit(&self.cfg.status_dir, &sid, self.now)) else {
            return Typed::Skipped(roster::mod_submit_reason(&self.cfg.status_dir, &sid, self.now));
        };
        self.submit_owner_mail(send, m, to, &sid, body).await
    }

    async fn submit_owner_mail(&mut self, send: OwnerSubmitter, m: &Mail, to: &PartnerId, sid: &str, text: &str) -> Typed {
        let (from, reply) = (from_address(m), m.expects_reply == Some(true));
        let before = self.turn_before(m, to, sid);
        let track = before.is_some();
        let (book, partner, id, body, sid_owned, now) = (self.typed_book.clone(), to.clone(), m.id.to_string(), text.to_string(), sid.to_string(), self.now);
        let ask = before.as_ref().map_or_else(|| id.clone(), |t| t.ask(&id));
        let asked = ask.clone();
        let joined = tokio::task::spawn_blocking(move || {
            let mark = || book.set(&id, Stage::Typing, now);
            send(&partner, &sid_owned, &asked, MailFrom { from: &from, reply, track }, &body, &mark)
        })
        .await;
        let outcome = match joined {
            Ok(o) => o,
            Err(e) if self.typed_book.stage(&m.id).is_some() => SubmitOutcome::Unsure(e.to_string()),
            Err(e) => SubmitOutcome::Skipped(e.to_string()),
        };
        match outcome {
            SubmitOutcome::Resolved => {
                if self.follow_turn(&m.id, before) {
                    self.turn_landed(&m.id).await;
                }
                Typed::Sent
            }
            SubmitOutcome::Refused(why) | SubmitOutcome::Skipped(why) => {
                self.log.line(&format!("id={} owner mail not submitted by the plugin: {why}", m.id));
                if let Err(e) = self.typed_book.forget(&m.id) {
                    self.log.line(&format!("id={} cannot clear typed mark: {e}", m.id));
                }
                Typed::Skipped(String::new())
            }
            SubmitOutcome::Unsure(why) => {
                self.owner_submit.by_submit.insert(m.id.clone());
                self.note_flight(sid, m, to, &ask, true);
                Typed::Unsure(why)
            }
            SubmitOutcome::Pending(why) => {
                self.log.line(&format!("id={} owner mail handed to the plugin, result not back yet: {why}", m.id));
                self.follow_turn(&m.id, before);
                self.note_flight(sid, m, to, &ask, false);
                Typed::Sent
            }
        }
    }

    pub(super) fn follow_turn(&mut self, id: &str, turn: Option<Turn>) -> bool {
        let Some(turn) = turn else { return false };
        if let Err(e) = self.typed_book.follow(id, turn) {
            self.log.line(&format!("id={id} cannot note which turn it went into, done as soon as it is sent: {e}"));
            return false;
        }
        true
    }

    pub(super) fn skip_typing(&mut self, id: &str) {
        self.owner_submit.by_worker.insert(id.to_string());
    }

    pub(super) fn resume_flight(&mut self, id: &str) {
        let Some(turn) = self.typed_book.turn(id).filter(|t| t.landed.is_none() && !t.receipt) else { return };
        let list = self.owner_submit.flights.entry(turn.sid.clone()).or_default();
        if !list.iter().any(|f| f.mail_id == *id) {
            list.push(Flight { ask: turn.ask(id), mail_id: id.into(), from: turn.from, name: turn.name, sid: turn.sid, at: self.typed_book.since(id).unwrap_or(self.now), told: false, torn_since: None });
        }
    }

    fn note_flight(&mut self, sid: &str, m: &Mail, to: &PartnerId, ask: &str, told: bool) {
        let (node, agent) = sender_of(m);
        let name = self.window(Some(to)).map(|w| w.name.clone()).unwrap_or_default();
        let f = Flight { ask: ask.to_string(), mail_id: m.id.clone(), from: (node, agent), name, sid: sid.to_string(), at: self.now, told, torn_since: None };
        if !told && ask == m.id {
            self.watch_flight(&m.id, Some(f.clone()));
        }
        self.owner_submit.flights.entry(sid.to_string()).or_default().push(f);
    }

    fn watch_flight(&self, id: &str, flight: Option<Flight>) {
        if let Err(e) = self.typed_book.watch(id, flight) {
            self.log.line(&format!("id={id} cannot record what the plugin still owes: {e}"));
        }
    }

    pub(super) fn restore_flights(&mut self, now: u64) {
        let mut left = self.typed_book.unsettled();
        left.sort_by_key(|f| f.at);
        if !left.is_empty() {
            self.log.line(&format!("{} mail(s) handed to a plugin before the restart still wait for its report", left.len()));
        }
        for f in left {
            self.owner_submit.flights.entry(f.sid.clone()).or_default().push(Flight { at: f.at.min(now), ..f });
        }
    }

    pub(super) fn submit_must_wait(&mut self, m: &Mail, to: &PartnerId) -> bool {
        let wait = self.submit_wait_needed(m, to);
        if !wait {
            self.owner_submit.waited.remove(&m.id);
            return false;
        }
        if self.owner_submit.waited.len() >= WAITED_MAX {
            self.owner_submit.waited.clear();
        }
        if self.owner_submit.waited.insert(m.id.clone()) {
            self.log.line(&format!("id={} waits: an earlier owner mail from another sender is still being submitted to the same window", m.id));
        }
        true
    }

    fn submit_wait_needed(&self, m: &Mail, to: &PartnerId) -> bool {
        if self.owner_submit.flights.is_empty() || !is_person_mail(m) || m.is_system_notice() || !wants_reply(m.expects_reply, &m.body) {
            return false;
        }
        let Some(sid) = self.window(Some(to)).and_then(|w| w.session_id.clone()) else { return false };
        let from = sender_of(m);
        self.owner_submit.flights.get(&sid).is_some_and(|list| list.iter().any(|f| f.from != from && !self.flight_released(f)))
    }

    fn flight_stale(&self, f: &Flight, state: &str) -> bool {
        let age = self.now.saturating_sub(f.at);
        age >= SUBMIT_HARD_MAX_MS || (age >= SUBMIT_IDLE_PATIENCE_MS && state == "idle")
    }

    fn flight_landed(&self, f: &Flight) -> bool {
        self.letter_went_in(&f.sid, &f.mail_id, f.at)
    }

    fn flight_released(&self, f: &Flight) -> bool {
        if self.flight_landed(f) {
            return true;
        }
        match roster::mod_flight_view(&self.cfg.status_dir, &f.sid, &f.ask) {
            roster::FlightView::Gone | roster::FlightView::Answered(..) => true,
            roster::FlightView::Torn => false,
            roster::FlightView::Waiting(state) => self.flight_stale(f, &state),
        }
    }

    fn flight_verdict(&self, f: &Flight) -> Verdict {
        if self.flight_landed(f) {
            return Verdict::Sent;
        }
        match roster::mod_flight_view(&self.cfg.status_dir, &f.sid, &f.ask) {
            roster::FlightView::Answered(true, _) => Verdict::Sent,
            roster::FlightView::Answered(false, detail) if detail.contains(SUBMIT_NO_RESEND) || detail.contains(SUBMIT_REMOVED) => Verdict::Unsure,
            roster::FlightView::Answered(false, detail) => Verdict::Missed(detail),
            roster::FlightView::Gone => Verdict::Unsure,
            roster::FlightView::Torn => Verdict::Torn,
            roster::FlightView::Waiting(state) if self.flight_stale(f, &state) => Verdict::Unsure,
            roster::FlightView::Waiting(_) => Verdict::Wait,
        }
    }

    async fn tell_flight(&mut self, f: &Flight, text: &str) -> bool {
        let origin = Origin { id: f.mail_id.clone(), from_node: f.from.0.clone(), from_agent: f.from.1.clone() };
        if !self.send_back(&origin, &format!("你寄給「{}」的信{text}", f.name), None, Some(false)).await {
            return false;
        }
        self.record_typed(&f.mail_id, Stage::Told);
        true
    }

    pub(super) async fn settle_submits(&mut self) {
        let sids: Vec<String> = self.owner_submit.flights.keys().cloned().collect();
        for sid in sids {
            let list = self.owner_submit.flights.remove(&sid).unwrap_or_default();
            let mut keep = Vec::new();
            for mut f in list {
                let verdict = match self.flight_verdict(&f) {
                    Verdict::Torn => {
                        let since = *f.torn_since.get_or_insert(self.now);
                        if self.now.saturating_sub(since) >= TORN_READ_GRACE_MS { Verdict::Unsure } else { Verdict::Wait }
                    }
                    v => {
                        f.torn_since = None;
                        v
                    }
                };
                let done = match verdict {
                    Verdict::Wait | Verdict::Torn => false,
                    Verdict::Sent => {
                        self.log.line(&format!("id={} plugin confirmed the submit", f.mail_id));
                        self.turn_landed(&f.mail_id).await;
                        true
                    }
                    Verdict::Unsure => {
                        self.log.line(&format!("id={} submit not confirmed by the plugin", f.mail_id));
                        self.forget_rules_given(&f.mail_id);
                        f.told || self.tell_flight(&f, SUBMIT_UNSURE_TEXT).await
                    }
                    Verdict::Missed(why) => {
                        self.log.line(&format!("id={} plugin refused the submit: {why}", f.mail_id));
                        self.forget_rules_given(&f.mail_id);
                        f.told || self.typed_refused(&f.mail_id).await || self.tell_flight(&f, SUBMIT_MISSED_TEXT).await
                    }
                };
                if done {
                    self.watch_flight(&f.mail_id, None);
                } else {
                    keep.push(f);
                }
            }
            if !keep.is_empty() {
                self.owner_submit.flights.insert(sid, keep);
            }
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
            Stage::Typing | Stage::Unsure if self.typed_after_all(m) => {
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
        let text = format!("你寄給「{to}」的信{SUBMIT_UNSURE_TEXT}");
        if !self.send_back(origin, &text, None, Some(false)).await {
            return false;
        }
        self.owner_submit.by_submit.remove(&origin.id);
        self.record_typed(&origin.id, Stage::Told);
        self.ack_ids(&[origin.id.clone()]).await;
        true
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_owner_submitter(&mut self, f: OwnerSubmitter) {
        self.owner_submit.submitter = Some(f);
    }

}

impl Core {
    #[cfg(test)]
    pub(in crate::bridge) fn submit_waited_count(&self) -> usize {
        self.owner_submit.waited.len()
    }
}
