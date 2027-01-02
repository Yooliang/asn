use super::ledger_mail::Stopped;
use super::typed_mail::Stage;
use super::*;
use crate::bridge::clock_step::moved_back;
use crate::i18n::text;
use crate::ledger_pace::{TURN_GONE_MS, TURN_SETTLE_MS, TURN_START_MS};
use crate::bridge::engines::LetterSeen;
use roster::{LetterStep, ModTurn};

const STATUS_AHEAD_MS: u64 = 60_000;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Turn {
    pub(super) sid: String,
    pub(super) pid: u32,
    pub(super) before: String,
    pub(super) busy: bool,
    pub(super) landed: Option<u64>,
    pub(super) from: (String, String),
    pub(super) name: String,
    pub(super) receipt: bool,
    pub(super) given: Option<u64>,
}

impl Turn {
    pub(super) fn ask(&self, id: &str) -> String {
        self.given.map_or_else(|| id.to_string(), |at| crate::bridge::partner_ops::ask_id(id, at))
    }

    pub(super) fn save(&self) -> Value {
        let mut v = json!({ "sid": self.sid, "pid": self.pid, "before": self.before, "busy": self.busy, "landed": self.landed, "from": [self.from.0, self.from.1], "name": self.name, "given": self.given });
        if self.receipt {
            v["receipt"] = json!(true);
        }
        v
    }

    pub(super) fn read(v: &Value) -> Option<Turn> {
        let own = |v: &Value| v.as_str().map(String::from);
        Some(Turn {
            sid: own(&v["sid"])?,
            pid: u32::try_from(v["pid"].as_u64()?).ok()?,
            before: own(&v["before"])?,
            busy: v["busy"].as_bool()?,
            landed: v["landed"].as_u64(),
            from: (own(&v["from"][0])?, own(&v["from"][1])?),
            name: own(&v["name"])?,
            receipt: v["receipt"] == true,
            given: v["given"].as_u64(),
        })
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum TurnEnd {
    Open,
    Over,
    Cut,
    Failed,
    Gone,
}

pub(super) fn turn_end(doc: Option<&ModTurn>, hand: &Turn, landed: u64, alive: bool, now: u64) -> TurnEnd {
    let gone = if alive { TurnEnd::Open } else { TurnEnd::Gone };
    let Some(doc) = doc else { return gone };
    if doc.ended {
        return TurnEnd::Over;
    }
    if !["idle", "background", "scheduled"].contains(&doc.state.as_str()) {
        return gone;
    }
    if doc.turn.is_empty() && !hand.before.is_empty() {
        return TurnEnd::Cut;
    }
    if hand.busy || doc.turn != hand.before {
        return match now.saturating_sub(doc.at) >= TURN_SETTLE_MS {
            false => TurnEnd::Open,
            true if doc.failed => if alive { TurnEnd::Failed } else { TurnEnd::Cut },
            true => TurnEnd::Over,
        };
    }
    if alive && now.saturating_sub(landed) >= TURN_START_MS { TurnEnd::Over } else { gone }
}

impl Core {
    pub(super) fn turn_before(&self, m: &Mail, to: &PartnerId, sid: &str) -> Option<Turn> {
        if !self.ledger_slip(&m.id) {
            return None;
        }
        let seen = roster::mod_turn(&self.cfg.status_dir, sid).ok().flatten();
        let w = self.window(Some(to))?;
        Some(Turn {
            sid: sid.to_string(),
            pid: w.pid,
            before: seen.as_ref().map(|t| t.turn.clone()).unwrap_or_default(),
            busy: seen.is_none_or(|t| t.state == "busy"),
            landed: None,
            from: (m.from_node.clone(), m.from_agent.clone().unwrap_or_default()),
            name: w.name.clone(),
            receipt: false,
            given: Some(self.now),
        })
    }

    pub(super) async fn turn_landed(&mut self, id: &str) {
        let Some(mut turn) = self.typed_book.turn(id).filter(|t| t.landed.is_none()) else { return };
        turn.landed = Some(self.now);
        if let Err(e) = self.typed_book.follow(id, turn) {
            self.log.line(&format!("id={id} cannot note that it reached the window: {e}"));
        }
        self.forget_cut(id);
        self.mark_injected(id).await;
    }

    pub(super) fn waits_for_turn(&self, id: &str) -> bool {
        self.ledger_slip(id) && self.typed_book.stage(id) == Some(Stage::Sent) && self.typed_book.turn(id).is_some()
    }

    pub(super) async fn hold_for_turn(&mut self, id: &str) -> bool {
        if !self.waits_for_turn(id) {
            return false;
        }
        if self.take_letter(id).await {
            self.follow_slip(id);
        }
        true
    }

    pub(super) fn deliver_followed(&mut self, m: &Mail, partner: &PartnerId, to: &str, text: &str) -> Result<(), String> {
        let eng = self.engine_of(Some(partner));
        let Some(engines) = self.engines.clone().filter(|_| eng != "claude" && self.ledger_slip(&m.id)) else {
            return self.deliver_at(&m.id, Some(partner), to, text);
        };
        let Some((sid, pid)) = engines.deliver_followed(&eng, partner, &m.id, to, text)? else {
            self.active.insert(partner.clone(), self.now);
            return Ok(());
        };
        self.active.insert(partner.clone(), self.now);
        self.record_typed(&m.id, Stage::Sent);
        let turn = Turn { sid, pid, before: String::new(), busy: false, landed: None, from: (m.from_node.clone(), m.from_agent.clone().unwrap_or_default()), name: to.to_string(), receipt: true, given: None };
        self.follow_turn(&m.id, Some(turn));
        Ok(())
    }

    fn ahead_limit(&self) -> u64 {
        self.now + self.ledger.tick_at.elapsed().as_millis() as u64 + STATUS_AHEAD_MS
    }

    fn letter_step(&self, sid: &str, id: &str, given: u64, landed: Option<u64>) -> Result<Option<LetterStep>, roster::Torn> {
        let soon = self.ahead_limit();
        let this_time = |at: u64| if given > self.now { at >= given || (landed.unwrap_or(0)..=soon).contains(&at) } else { (given..=soon).contains(&at) };
        Ok(roster::mod_letter(&self.cfg.status_dir, sid, id)?.filter(|s| !matches!(s, LetterStep::Fail(at) if !this_time(*at))))
    }

    pub(super) fn turn_clock_back(&self, id: &str, by_ms: u64, now: u64) {
        let Some(mut turn) = self.typed_book.turn(id).filter(|t| t.landed.is_some_and(|at| at > now)) else { return };
        turn.landed = turn.landed.map(|at| moved_back(at, by_ms, now));
        if let Err(e) = self.typed_book.follow(id, turn) {
            self.log.line(&format!("id={id} cannot note when it reached the window: {e}"));
        }
    }

    pub(super) fn letter_went_in(&self, sid: &str, id: &str, given: u64) -> bool {
        matches!(self.letter_step(sid, id, given, None), Ok(Some(LetterStep::In | LetterStep::Over | LetterStep::Fail(_))))
    }

    pub(super) fn typed_after_all(&mut self, m: &Mail) -> bool {
        let Some(to) = m.to_agent.as_deref().and_then(|t| self.partner_at(t)) else { return false };
        let Some(sid) = self.window(Some(&to)).and_then(|w| w.session_id.clone()) else { return false };
        let given = self.typed_book.since(&m.id).unwrap_or(self.now);
        if !self.letter_went_in(&sid, &m.id, given) {
            return false;
        }
        let Some(turn) = self.turn_before(m, &to, &sid) else { return false };
        let turn = Turn { given: Some(given), ..turn };
        self.record_typed(&m.id, Stage::Sent);
        self.follow_turn(&m.id, Some(turn))
    }

    async fn watch_receipt(&mut self, id: &str, turn: &Turn) {
        let Some(seen) = self.engines.as_ref().and_then(|e| e.letter_seen(&turn.sid, id)) else {
            let now = self.now;
            if self.ledger_slip_mut(id).is_some_and(|s| s.rest.replace(now).is_none()) {
                self.log.line(&format!("id={id} cannot read how far {} got with it, looking again until it can", turn.name));
            }
            return;
        };
        if turn.landed.is_none() && matches!(seen, LetterSeen::Entered { .. } | LetterSeen::Over) {
            self.turn_landed(id).await;
        }
        let waited = turn.landed.is_some_and(|t| self.now.saturating_sub(t) >= TURN_START_MS);
        match seen {
            LetterSeen::Over => self.finish_typed(id).await,
            LetterSeen::Entered { ran: false } if waited => self.finish_typed(id).await,
            LetterSeen::Queued | LetterSeen::Entered { .. } => {}
            LetterSeen::Cut => self.cut_turn(id).await,
        }
    }

    async fn turn_failed(&mut self, id: &str) {
        self.ledger_replied(&[id.to_string()]).await;
        if self.replied_directly(id) {
            self.log.line(&format!("id={id} was answered before its turn failed, not given again"));
            self.finish_typed(id).await;
        } else {
            self.requeue_typed(id, &text("zh-Hant", "mail.turn_failed", &[]), false, false).await;
        }
    }

    async fn cut_turn(&mut self, id: &str) {
        self.ledger_replied(&[id.to_string()]).await;
        if self.replied_directly(id) {
            self.log.line(&format!("id={id} was answered before its turn was cut short, not given again"));
            self.finish_typed(id).await;
        } else {
            self.note_cut(id);
            self.requeue_typed(id, &text("zh-Hant", "mail.turn_cut", &[]), false, true).await;
        }
    }

    pub(super) async fn watch_turns(&mut self) {
        if !self.roster_ok {
            return;
        }
        for id in self.typed_slips() {
            let Some(turn) = self.typed_book.turn(&id).filter(|_| self.waits_for_turn(&id)) else {
                self.finish_typed(&id).await;
                continue;
            };
            if turn.receipt {
                self.watch_receipt(&id, &turn).await;
                continue;
            }
            let Ok(step) = self.letter_step(&turn.sid, &id, turn.given.unwrap_or(0), turn.landed) else { continue };
            let went_in = matches!(step, Some(LetterStep::In | LetterStep::Over | LetterStep::Fail(_)));
            if went_in && turn.landed.is_none() {
                self.turn_landed(&id).await;
            }
            let Some(landed) = turn.landed.or(went_in.then_some(self.now)) else {
                self.resume_flight(&id);
                continue;
            };
            let Ok(mut doc) = roster::mod_turn(&self.cfg.status_dir, &turn.sid) else { continue };
            if let Some(d) = &mut doc {
                d.at = self.settled_since(&id, d.at);
            }
            let alive = self.roster.iter().any(|w| w.pid == turn.pid && w.session_id.as_deref() == Some(turn.sid.as_str()));
            let guess = turn_end(doc.as_ref(), &turn, landed, alive, self.now);
            let ended = doc.is_some_and(|d| d.ended);
            let end = match step {
                Some(LetterStep::Over) => TurnEnd::Over,
                Some(LetterStep::Fail(_)) => if alive { TurnEnd::Failed } else { TurnEnd::Cut },
                Some(LetterStep::In) if alive && !ended => self.rested(&id, guess),
                Some(LetterStep::Lost) if alive && guess == TurnEnd::Cut => TurnEnd::Over,
                _ => guess,
            };
            match self.surely_gone(&id, end) {
                TurnEnd::Open | TurnEnd::Gone => {}
                TurnEnd::Over => {
                    self.log.line(&format!("id={id} the turn it was typed into is over"));
                    self.finish_typed(&id).await;
                }
                TurnEnd::Cut => self.cut_turn(&id).await,
                TurnEnd::Failed => self.turn_failed(&id).await,
            }
        }
    }

    fn settled_since(&mut self, id: &str, at: u64) -> u64 {
        let (now, soon) = (self.now, self.ahead_limit());
        let Some(slip) = self.ledger_slip_mut(id) else { return at };
        let known = slip.stopped.filter(|t| t.status_at == at);
        let stopped = known.unwrap_or(Stopped { status_at: at, since: if at > soon { now } else { at } });
        slip.stopped = Some(stopped);
        stopped.since
    }

    fn rested(&mut self, id: &str, guess: TurnEnd) -> TurnEnd {
        let now = self.now;
        let Some(slip) = self.ledger_slip_mut(id) else { return guess };
        if !matches!(guess, TurnEnd::Over | TurnEnd::Failed) {
            slip.rest = None;
            return guess;
        }
        let since = *slip.rest.get_or_insert(now);
        if now.saturating_sub(since) >= TURN_START_MS { guess } else { TurnEnd::Open }
    }

    fn surely_gone(&mut self, id: &str, end: TurnEnd) -> TurnEnd {
        let now = self.now;
        let whole = end == TurnEnd::Gone && crate::claude_dirs::complete(&self.cfg.sessions_dir);
        let Some(slip) = self.ledger_slip_mut(id) else { return end };
        if !whole {
            slip.gone = None;
            return end;
        }
        let since = *slip.gone.get_or_insert(now);
        if now.saturating_sub(since) >= TURN_GONE_MS { TurnEnd::Cut } else { end }
    }

    pub(super) async fn typed_refused(&mut self, id: &str) -> bool {
        let ours = self.waits_for_turn(id);
        if ours {
            self.requeue_typed(id, &text("zh-Hant", "mail.typed_not_in", &[]), true, true).await;
        }
        ours
    }

    async fn finish_typed(&mut self, id: &str) {
        self.ledger_replied(&[id.to_string()]).await;
        let replied = self.replied_directly(id);
        if let Err(e) = self.typed_book.unfollow(id) {
            self.log.line(&format!("id={id} cannot close its typed turn: {e}"));
            return;
        }
        self.settle_typed_letter(id, replied).await;
    }

    async fn requeue_typed(&mut self, id: &str, why: &str, by_worker: bool, soon: bool) {
        self.log.line(&format!("id={id} goes back to the ledger: {why}"));
        if !self.fail_letter(id, why, soon).await {
            return;
        }
        if let Err(e) = self.typed_book.forget(id) {
            self.log.line(&format!("id={id} cannot clear typed mark: {e}"));
        }
        self.type_again(id);
        if by_worker {
            self.skip_typing(id);
        }
        self.remove(id);
        self.retry_at = Some(self.now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: u64 = 1_700_000_000_000;

    fn hand(before: &str, busy: bool) -> Turn {
        Turn { sid: "sess-1".into(), pid: 7, before: before.into(), busy, landed: Some(T), from: ("P".into(), "u:1".into()), name: "甲".into(), receipt: false, given: None }
    }

    fn doc(state: &str, turn: &str, at: u64) -> ModTurn {
        ModTurn { state: state.into(), turn: turn.into(), at, ended: false, failed: false }
    }

    #[test]
    fn 閒置時送進去_看到新的一輪做完才算_還沒開始與忙碌中都不算() {
        let end = |d: ModTurn, now| turn_end(Some(&d), &hand("t1", false), T, true, now);
        assert_eq!(end(doc("idle", "t1", T), T + 6_000), TurnEnd::Open, "那一輪還沒開始");
        assert_eq!(end(doc("busy", "t2", T), T + 3_600_000), TurnEnd::Open);
        assert_eq!(end(doc("waiting_user", "t2", T), T + 3_600_000), TurnEnd::Open, "停在問他的框也還沒做完");
        assert_eq!(end(doc("idle", "t2", T + 9_000), T + 10_000), TurnEnd::Open, "剛停下來，可能馬上接下一輪");
        for state in ["idle", "background", "scheduled"] {
            assert_eq!(end(doc(state, "t2", T + 9_000), T + 14_000), TurnEnd::Over, "{state}");
        }
    }

    #[test]
    fn 忙碌時送進去_同一輪做完或換下一輪做完都算() {
        for turn in ["t1", "t2"] {
            assert_eq!(turn_end(Some(&doc("busy", turn, T)), &hand("t1", true), T, true, T + 60_000), TurnEnd::Open, "{turn}");
            assert_eq!(turn_end(Some(&doc("idle", turn, T)), &hand("t1", true), T, true, T + 60_000), TurnEnd::Over, "{turn}");
        }
    }

    #[test]
    fn 那一輪出錯停下來_不算做完_還沒輪到它的不算它出錯() {
        let end = |busy, turn: &str, alive, now| turn_end(Some(&ModTurn { failed: true, ..doc("idle", turn, T) }), &hand("t1", busy), T, alive, now);
        for (busy, turn) in [(false, "t2"), (true, "t1"), (true, "t2")] {
            assert_eq!(end(busy, turn, true, T + 4_000), TurnEnd::Open, "剛停下來，可能自己接著做");
            assert_eq!(end(busy, turn, true, T + 5_000), TurnEnd::Failed, "{busy} {turn}");
            assert_eq!(end(busy, turn, false, T + 5_000), TurnEnd::Cut, "視窗也關了，跟做到一半當掉一樣等它回來");
        }
        assert_eq!(end(false, "t1", true, T + 60_000), TurnEnd::Open, "出錯的是送進去之前那一輪");
    }

    #[test]
    fn 視窗沒了_做完的算做完_做到一半的要重給_正常關掉的不重給() {
        let end = |d: Option<ModTurn>| turn_end(d.as_ref(), &hand("t1", false), T, false, T + 60_000);
        assert_eq!(end(Some(doc("idle", "t2", T))), TurnEnd::Over);
        assert_eq!(end(Some(doc("busy", "t2", T))), TurnEnd::Gone);
        assert_eq!(end(Some(doc("idle", "t1", T))), TurnEnd::Gone, "還沒開始就沒了");
        assert_eq!(end(Some(doc("idle", "", T))), TurnEnd::Cut, "重開過，那一輪被切斷");
        assert_eq!(end(None), TurnEnd::Gone);
        assert_eq!(end(Some(ModTurn { ended: true, ..doc("idle", "", T) })), TurnEnd::Over);
    }

    #[test]
    fn 一直沒看到新的一輪_視窗還在就等滿五分鐘才結案() {
        let end = |now| turn_end(Some(&doc("idle", "", now)), &hand("", false), T, true, now);
        assert_eq!((end(T + 299_000), end(T + 300_000)), (TurnEnd::Open, TurnEnd::Over));
        assert_eq!(turn_end(None, &hand("t1", false), T, true, T + 86_400_000), TurnEnd::Open, "視窗還在、只是讀不到狀態檔");
    }

    #[test]
    fn 記在本機的那一筆讀回來一模一樣_少一欄就當沒有() {
        let one = hand("t1", true);
        assert_eq!(Turn::read(&one.save()), Some(one.clone()));
        for key in ["sid", "pid", "before", "busy", "from", "name"] {
            let mut v = one.save();
            v.as_object_mut().unwrap().remove(key);
            assert_eq!(Turn::read(&v), None, "{key}");
        }
    }
}
