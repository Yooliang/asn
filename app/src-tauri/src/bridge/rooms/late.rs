use super::{has_files, msg_line, system_note_line};
use serde_json::Value;

pub const LATE_MAX: usize = 20;

#[derive(Default)]
pub struct Late {
    pub msgs: Vec<Value>,
    pub unread: u64,
}

impl Late {
    pub fn text(&self, waited_ms: u64) -> String {
        if self.unread == 0 {
            return late_text(&self.msgs, waited_ms);
        }
        listed(&self.msgs, &format!("約 {}", self.unread + self.msgs.len() as u64), true)
    }
}

pub fn late_text(extras: &[Value], waited_ms: u64) -> String {
    if waited_ms == 0 {
        return String::new();
    }
    if extras.is_empty() {
        return "（延遲期間群組沒有新訊息）".into();
    }
    listed(extras, &format!(" {}", extras.len()), extras.len() > LATE_MAX)
}

fn listed(extras: &[Value], total: &str, cut: bool) -> String {
    let last = &extras[extras.len().saturating_sub(LATE_MAX)..];
    let note = if cut { format!("（共{total} 則，只列最後 {} 則）\n", last.len()) } else { String::new() };
    let files = if has_files(last) { "\n（這幾則的照片和檔案：下載指令也用上面「要看更多」那一行看）" } else { "" };
    format!("---- 延遲期間新到的{total} 則（舊→新）----\n{}{note}{}{files}", system_note_line(extras), last.iter().map(msg_line).collect::<Vec<_>>().join("\n"))
}
