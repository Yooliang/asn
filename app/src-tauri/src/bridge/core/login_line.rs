use super::frame_text::Said;
use super::*;
use crate::key_tables::SenderAddressTable;

#[derive(Default)]
pub(super) struct LoginsSaid {
    sid: Option<String>,
    compacted: u32,
    by_sender: SenderAddressTable<(String, MailId)>,
}

pub(super) struct Login {
    pub(super) line: String,
    sender: String,
    letter: MailId,
    sid: Option<String>,
    compacted: u32,
}

impl LoginsSaid {
    fn same_talk(&self, next: &Login) -> bool {
        self.sid == next.sid && self.compacted >= next.compacted
    }

    fn knows(&self, next: &Login) -> bool {
        self.same_talk(next) && self.by_sender.get(&next.sender).is_some_and(|(line, _)| *line == next.line)
    }

    fn note(&mut self, next: Login) {
        if !self.same_talk(&next) {
            *self = Self { sid: next.sid, compacted: next.compacted, by_sender: SenderAddressTable::new() };
        }
        self.by_sender.insert(next.sender, (next.line, next.letter));
    }
}

impl Core {
    pub(super) fn login_due(&self, said: &Said, sid: Option<String>, compacted: u32) -> Option<Login> {
        let next = Login { line: mail::frame_write::login_line(said.tips)?, sender: said.sender.clone(), letter: said.id.into(), sid, compacted };
        let known = said.to.and_then(|p| self.logins_said.get(p)).is_some_and(|l| l.knows(&next));
        (!known).then_some(next)
    }

    pub(super) fn note_login_said(&mut self, to: &PartnerId, login: Login) {
        self.logins_said.entry(to.clone()).or_default().note(login);
    }

    pub(super) fn forget_login_said(&mut self, id: &str) {
        self.logins_said.values_mut().for_each(|l| l.by_sender.retain(|_, (_, letter)| letter.as_str() != id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn login(sender: &str, line: &str, sid: &str, compacted: u32) -> Login {
        Login { line: line.into(), sender: sender.into(), letter: "a".into(), sid: Some(sid.into()), compacted }
    }

    #[test]
    fn _9005_寄信人帳號什麼時候要再寫() {
        let mut said = LoginsSaid::default();
        assert!(!said.knows(&login("W/甲", "一", "s1", 1)), "第一次");
        said.note(login("W/甲", "一", "s1", 1));
        assert!(said.knows(&login("W/甲", "一", "s1", 1)));
        assert!(said.knows(&login("W/甲", "一", "s1", 0)), "暫時讀不到壓縮次數不算壓縮過");
        assert!(!said.knows(&login("W/乙", "一", "s1", 1)), "另一位寄信人");
        assert!(!said.knows(&login("W/甲", "二", "s1", 1)), "換了帳號");
        assert!(!said.knows(&login("W/甲", "一", "s2", 1)), "新開的視窗");
        assert!(!said.knows(&login("W/甲", "一", "s1", 2)), "對話剛壓縮");
        said.note(login("W/乙", "一", "s1", 2));
        assert!(!said.knows(&login("W/甲", "一", "s1", 2)), "壓縮後每一位都重寫一次");
    }
}
