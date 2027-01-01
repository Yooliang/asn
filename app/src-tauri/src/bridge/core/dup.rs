use super::*;
use crate::bridge::dup_session::{self, Hold};
use crate::bridge::name_gate::claude_same_name;

pub(super) const ROOM_DUP_KIND: &str = "dup";
pub(super) const ROOM_DUP_GAVE_UP: &str = "同名視窗等太久";
pub(super) const ROOM_DUP_CLOSED: &str = "收件視窗關掉了";

enum DupStep {
    Clear,
    First(Vec<dup_session::DupWin>),
    Waiting,
    Expired,
}

pub(super) enum RoomDup {
    Deliver,
    Hold,
    GiveUp,
}

impl Core {
    pub(super) fn claude_same_ids(&self, label: &str) -> Vec<PartnerId> {
        let same = |w: &&Window| w.engine == "claude" && claude_same_name(&w.name, label);
        self.roster.iter().filter(same).filter_map(|w| w.partner_id.clone()).collect()
    }

    fn claude_same_group(&self, first: &PartnerId, matched: &[PartnerId]) -> Vec<PartnerId> {
        let mut group = matched.to_vec();
        for id in self.claude_same_ids(&self.shown_of(first)) {
            if !group.contains(&id) {
                group.push(id);
            }
        }
        group
    }

    fn claude_count(&self, matched: &[PartnerId]) -> usize {
        matched.iter().filter(|&id| self.engine_of(Some(id)) == "claude").count()
    }

    pub(super) fn claude_same_address(&self, first: &PartnerId, asn_matched: &[PartnerId], by_code: bool) -> Option<String> {
        if self.engine_of(Some(first)) != "claude" || self.is_respond(Some(first)) {
            return None;
        }
        let one_window = self.roster.iter().filter(|w| w.partner_id.as_ref() == Some(first)).count() == 1;
        if !one_window || (!by_code && self.claude_count(asn_matched) != 1) {
            return None;
        }
        if self.claude_count(&self.claude_same_group(first, asn_matched)) < 2 {
            return None;
        }
        let w = self.window(Some(first))?;
        self.socket_address(w.pid, w.session_id.as_deref())
    }

    pub(super) fn deliver_known(&mut self, id: &str, at: &PartnerId, named: &[PartnerId], by_code: bool, text: &str) -> Result<(), String> {
        let shown = self.shown_of(at);
        let Some(address) = self.claude_same_address(at, named, by_code) else {
            return self.deliver_at(id, Some(at), &shown, text);
        };
        self.log.line(&format!("id={id} to={shown}: another window has a name Claude treats as the same, sent to this window's messaging address"));
        self.deliver_at(id, Some(at), &address, text)
    }

    pub(super) async fn dup_gate(&mut self, m: &Mail, at: (&PartnerId, &[PartnerId]), o: &Origin, by_code: bool, direct: bool) -> Option<Option<String>> {
        let po = self.partner_ops.clone()?;
        let (first, matched) = at;
        if self.engine_of(Some(first)) != "claude" || self.is_respond(Some(first)) {
            return None;
        }
        let group = self.claude_same_group(first, matched);
        let matched = group.as_slice();
        let shown = self.shown_of(first);
        let target = shown.as_str();
        if let Some(cmd) = slash::parse(m).filter(|c| c.command == dup_session::CLOSE_CMD) {
            return Some(self.close_dup_cmd(&po, m, (first, matched), &cmd.args).await);
        }
        match self.dup_step(&po, &m.id, &format!("id={} to={target}", m.id), matched, direct).await {
            DupStep::Clear => None,
            DupStep::Waiting => Some(Some(target.to_string())),
            DupStep::Expired => {
                if !Self::is_system_notice(&o.from_agent) {
                    self.send_back_kept(o, &dup_session::expired_text(&DisplayName::new(target)), Some(first), None).await;
                }
                self.ack_ids(&[m.id.clone()]).await;
                Some(None)
            }
            DupStep::First(wins) => {
                if !Self::is_system_notice(&o.from_agent) {
                    let text = dup_session::notice_text_for(&DisplayName::new(target), &wins, self.now, mail::is_person_mail(m), by_code.then(|| self.window(Some(first)).map(|w| w.pid)).flatten());
                    self.send_back(o, &text, Some(first), None).await;
                }
                Some(Some(target.to_string()))
            }
        }
    }

    async fn dup_step(&mut self, po: &Arc<PartnerOps>, id: &str, tag: &str, group: &[PartnerId], direct: bool) -> DupStep {
        if direct || self.claude_count(group) < 2 {
            if self.dup_held.remove(id).is_some() {
                let why = if direct { "the window's messaging address is readable now" } else { "only one window now" };
                self.log.line(&format!("{tag}: {why}, delivering held mail"));
            }
            return DupStep::Clear;
        }
        match dup_session::hold_state(self.dup_held.get(id).copied(), self.now) {
            Hold::Waiting => DupStep::Waiting,
            Hold::Expired => {
                self.dup_held.remove(id);
                self.log.line(&format!("{tag}: still duplicate windows after waiting, gave up"));
                DupStep::Expired
            }
            Hold::First => {
                let (po, same_name) = (po.clone(), group.to_vec());
                let wins = tokio::task::spawn_blocking(move || po.dup_windows(&same_name)).await.unwrap_or_default();
                if wins.len() < 2 {
                    return DupStep::Clear;
                }
                self.dup_held.insert(id.into(), self.now);
                let pids: Vec<String> = wins.iter().map(|w| w.pid.to_string()).collect();
                self.log.line(&format!("{tag}: {} live windows share this name (pids {}), and this one's messaging address is unreadable or the name matches more than one window, mail held until one is closed", wins.len(), pids.join(",")));
                DupStep::First(wins)
            }
        }
    }

    pub(super) async fn room_dup_gate(&mut self, room: &RoomRef, body: &str, to: &PartnerId, named: &[PartnerId]) -> RoomDup {
        let Some(po) = self.partner_ops.clone() else { return RoomDup::Deliver };
        if self.engine_of(Some(to)) != "claude" || self.is_respond(Some(to)) {
            return RoomDup::Deliver;
        }
        let direct = self.claude_same_address(to, named, false).is_some();
        let group = self.claude_same_group(to, named);
        let id = self.seats.mail_id(&room.id, room.seq, &room.member);
        let target = self.shown_of(to);
        match self.dup_step(&po, &id, &format!("room={} #{} id={id} to={target}", room.id, room.seq), &group, direct).await {
            DupStep::Clear => RoomDup::Deliver,
            DupStep::Waiting => RoomDup::Hold,
            DupStep::Expired => RoomDup::GiveUp,
            DupStep::First(_) => {
                if !Self::is_notice_body(body) {
                    self.room_delivery_notice(room, Some(to), &target, ROOM_DUP_KIND).await;
                }
                RoomDup::Hold
            }
        }
    }

    pub(super) fn room_dup_waiting(&self, room_id: &str, seq: u64, member: &str) -> bool {
        let first_seen = self.dup_held.get(&self.seats.mail_id(room_id, seq, member)).copied();
        if first_seen.is_none() || dup_session::hold_state(first_seen, self.now) != Hold::Waiting {
            return false;
        }
        let named_window = self.member_target("held", member);
        let target = if named_window.is_empty() { self.unaddressed_window().unwrap_or_default() } else { named_window };
        let Some(to) = self.partner_at(&target) else { return false };
        let named = self.partners_at(None, &target);
        self.engine_of(Some(&to)) == "claude" && self.claude_count(&self.claude_same_group(&to, &named)) >= 2 && self.claude_same_address(&to, &named, false).is_none()
    }

    pub(super) fn room_dup_queue(&mut self, room_id: &str, member: &str, head: u64, msgs: &[Value]) {
        if !self.dup_held.contains_key(&self.seats.mail_id(room_id, head, member)) {
            return;
        }
        for msg in msgs.iter().filter(|m| m.get("for_me").and_then(Value::as_bool) == Some(true)) {
            let seq = json_u64(msg.get("seq"));
            if seq > head {
                self.dup_held.entry(self.seats.mail_id(room_id, seq, member).into()).or_insert(self.now);
            }
        }
    }

    pub(super) fn room_dup_passed(&mut self, room_id: &str, seq: u64, member: &str) {
        if !self.dup_held.is_empty() && !self.held.contains(room_id, seq, member) {
            self.dup_held.remove(&self.seats.mail_id(room_id, seq, member));
        }
    }

    #[cfg(test)]
    pub(in crate::bridge) fn dup_waiting_count(&self) -> usize {
        self.dup_held.len()
    }

    async fn close_dup_cmd(&mut self, po: &Arc<PartnerOps>, m: &Mail, to: (&PartnerId, &[PartnerId]), args: &str) -> Option<String> {
        let target = self.shown_of(to.0);
        let target = target.as_str();
        match po.command_state(&m.id) {
            Some(true) => {
                self.ack_ids(&[m.id.clone()]).await;
                return None;
            }
            Some(false) => return Some(target.to_string()),
            None => {}
        }
        let from_agent = m.from_agent.clone().unwrap_or_default();
        let Some(pid) = dup_session::parse_close_args(args) else {
            let o = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent };
            self.send_back(&o, "沒關掉：不知道要關哪一個", Some(to.0), Some(false)).await;
            self.ack_ids(&[m.id.clone()]).await;
            return None;
        };
        self.log.line(&format!("id={} from={}/{from_agent}: owner asked to close duplicate window pid={pid} of {target}", m.id, m.from_node));
        let sender = mail::sender_line(m).trim_start_matches("寄件人：").to_string();
        let job = CommandJob { mail_id: m.id.clone(), partner: to.0.clone(), window: target.to_string(), command: dup_session::CLOSE_CMD.into(), args: pid.to_string(), from_node: m.from_node.clone(), from_agent, sender, reply_from: target.to_string(), seat: self.letter_seat(&m.id) };
        po.start_close_dup(job, to.1.to_vec(), pid);
        Some(target.to_string())
    }
}
