use super::super::acp_approvals::parse_mail_text;
use super::super::acp_worker::{Job, WorkerHandle};
use super::super::EngineEvent;
use super::AcpEngine;
use crate::bridge::mail::{head_reply, wants_reply};

impl AcpEngine {
    pub(super) fn hand(&self, w: &WorkerHandle, id: &str, to: &str, text: &str) {
        let (node, agent, body) = parse_mail_text(text);
        let answered = w.cfg().key().map(|k| self.approvals.handle_reply(&k, &node, &agent, &body)).filter(|r| r.handled);
        if let Some(r) = answered {
            let _ = self.ctx.events.send(EngineEvent::Sent(id.to_string()));
            if let Some(note) = r.note {
                let _ = self.ctx.events.send(EngineEvent::Reply { from: to.to_string(), text: note, mail_id: Some(id.to_string()) });
            }
            let _ = self.ctx.events.send(EngineEvent::Replied(id.to_string()));
            return;
        }
        let no_reply = !wants_reply(head_reply(text), &body) || crate::notice_name::is_system_notice_name(&agent);
        let room = crate::bridge::rooms::is_room_text(text);
        w.enqueue(Job { id: id.to_string(), text: text.to_string(), sender_node: node, sender_agent: agent, no_reply, room });
    }
}
