use super::*;
use crate::bridge::dup_session::{self, Hold};
use crate::bridge::name_gate::claude_same_name;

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
        if direct && slash::parse(m).filter(|c| c.command == dup_session::CLOSE_CMD).is_none() {
            if self.dup_held.remove(&m.id).is_some() {
                self.log.line(&format!("id={} to={}: the window's messaging address is readable now, delivering held mail", m.id, self.shown_of(first)));
            }
            return None;
        }
        let group = self.claude_same_group(first, matched);
        let matched = group.as_slice();
        let shown = self.shown_of(first);
        let target = shown.as_str();
        if let Some(cmd) = slash::parse(m).filter(|c| c.command == dup_session::CLOSE_CMD) {
            return Some(self.close_dup_cmd(&po, m, (first, matched), &cmd.args).await);
        }
        if self.claude_count(matched) < 2 {
            if self.dup_held.remove(&m.id).is_some() {
                self.log.line(&format!("id={} to={target}: only one window now, delivering held mail", m.id));
            }
            return None;
        }
        match dup_session::hold_state(self.dup_held.get(&m.id).copied(), self.now) {
            Hold::Waiting => Some(Some(target.to_string())),
            Hold::Expired => {
                self.dup_held.remove(&m.id);
                self.log.line(&format!("id={} to={target}: still duplicate windows after waiting, gave up", m.id));
                if !Self::is_system_notice(&o.from_agent) {
                    self.send_back(o, &dup_session::expired_text(&DisplayName::new(target)), Some(first), None).await;
                }
                self.ack_ids(&[m.id.clone()]).await;
                Some(None)
            }
            Hold::First => {
                let same_name = matched.to_vec();
                let wins = tokio::task::spawn_blocking(move || po.dup_windows(&same_name)).await.unwrap_or_default();
                if wins.len() < 2 {
                    return None;
                }
                self.dup_held.insert(m.id.clone().into(), self.now);
                let pids: Vec<String> = wins.iter().map(|w| w.pid.to_string()).collect();
                self.log.line(&format!("id={} to={target}: {} live windows share this name (pids {}), and this one's messaging address is unreadable or the name matches more than one window, mail held until one is closed", m.id, wins.len(), pids.join(",")));
                if !Self::is_system_notice(&o.from_agent) {
                    let text = dup_session::notice_text_for(&DisplayName::new(target), &wins, self.now, mail::is_person_mail(m), by_code.then(|| self.window(Some(first)).map(|w| w.pid)).flatten());
                    self.send_back(o, &text, Some(first), None).await;
                }
                Some(Some(target.to_string()))
            }
        }
    }

    /// 本人寄來的 `/asn-close-dup <pid>`：背景關掉那一個，做完由 PartnerOps 回信並 ack。
    /// `to`＝（收件那一位, 同名的那幾位）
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
        let job = CommandJob { mail_id: m.id.clone(), partner: to.0.clone(), window: target.to_string(), command: dup_session::CLOSE_CMD.into(), args: pid.to_string(), from_node: m.from_node.clone(), from_agent, sender, reply_from: target.to_string() };
        po.start_close_dup(job, to.1.to_vec(), pid);
        Some(target.to_string())
    }
}
