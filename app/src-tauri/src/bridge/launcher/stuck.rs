use super::*;
use crate::launch::screen_catalog::{READ_FAILED, UNKNOWN};
use crate::launch::stuck_notice::{message_for, with_screen, WhereStuck};
use crate::partner::id::DisplayName;

const PEEK_EVERY_MS: u64 = 15_000;

pub(super) const GAVE_UP: &str = "已停止等待，視窗仍開著";
pub(super) const FIRST_NOT_SENT: &str = "第一句話還沒送出，開好後請自己送";
pub(super) const FIRST_LATER: &str = "第一句話還沒送出，按確認、視窗開好後會自動補送";

#[derive(Default)]
pub(super) struct Watch {
    reported: bool,
    last: Option<&'static str>,
    next_ms: u128,
}

pub(super) fn peek_gap_ms(confirm_ms: u64) -> u128 {
    confirm_ms.min(PEEK_EVERY_MS) as u128
}

pub(super) fn system_peek(title: &str) -> Option<WhereStuck> {
    #[cfg(term_host)]
    {
        crate::launch::term::global().map(|t| t.peek_launch_screen(title))
    }
    #[cfg(not(term_host))]
    {
        let _ = title;
        None
    }
}

pub(super) fn gave_up_detail(has_first_message: bool, later: bool, screen_message: Option<String>) -> String {
    let mut parts = vec![GAVE_UP.to_string()];
    if has_first_message {
        parts.push(if later { FIRST_LATER } else { FIRST_NOT_SENT }.to_string());
    }
    let head = parts.join("；");
    match screen_message {
        Some(m) => format!("{head}。{m}"),
        None => head,
    }
}

impl Launcher {
    async fn peek(&self, title: &str) -> Option<WhereStuck> {
        let (env, owned) = (self.env.clone(), title.to_string());
        match tokio::task::spawn_blocking(move || env.peek_screen(&owned)).await {
            Ok(p) => p,
            Err(e) => Some(WhereStuck::failed(READ_FAILED, &format!("讀畫面的工作中斷：{e}"))),
        }
    }

    fn log_peek(&self, l: &Value, title: &str, p: &WhereStuck) {
        let id = l.get("id").and_then(Value::as_str).unwrap_or("");
        let why = if p.why.is_empty() { String::new() } else { format!(" why=\"{}\"", p.why) };
        let shown = if p.code == UNKNOWN { format!(" excerpt=\"{}\"", p.excerpt) } else { String::new() };
        self.log.line(&format!("launch {id} name={title} stuck code={}{shown}{why}", p.code));
    }

    fn detail_for(&self, title: &str, code: Option<&str>, hint: &str) -> String {
        let shown = DisplayName::new(title);
        with_screen(&shown, code.or_else(|| self.env.screen_code(title)), hint)
    }

    pub(super) async fn watch_unconfirmed(&self, l: &Value, title: &str, hint: &str, used: Option<&str>, w: &mut Watch, elapsed_ms: u128) {
        if w.reported && elapsed_ms < w.next_ms {
            return;
        }
        let peek = self.peek(title).await;
        w.next_ms = elapsed_ms + peek_gap_ms(self.confirm_ms);
        let code = peek.as_ref().map(|p| p.code);
        if w.reported && code == w.last {
            return;
        }
        w.reported = true;
        w.last = code;
        if let Some(p) = &peek {
            self.log_peek(l, title, p);
        }
        let detail = self.detail_for(title, code, hint);
        self.report_with(l, "unconfirmed", &detail, used, code).await;
    }

    pub(super) async fn report_gave_up(&self, l: &Value, title: &str, used: Option<&str>, w: &Watch, later: bool) {
        let peek = self.peek(title).await;
        let code = peek.as_ref().map(|p| p.code).or(w.last);
        if let Some(p) = peek.as_ref().filter(|p| Some(p.code) != w.last) {
            self.log_peek(l, title, p);
        }
        let first = l.get("first_message").and_then(Value::as_str).is_some_and(|m| !m.trim().is_empty());
        let screen_message = message_for(&DisplayName::new(title), code.or_else(|| self.env.screen_code(title)));
        let detail = gave_up_detail(first, later, screen_message);
        self.report_with(l, "unconfirmed", &detail, used, code).await;
    }
}

#[cfg(test)]
mod tests {
    use super::peek_gap_ms;

    #[test]
    fn _3786_重讀畫面的間隔_等待久就是十五秒_等待短就跟著短() {
        assert_eq!(peek_gap_ms(60_000), 15_000);
        assert_eq!(peek_gap_ms(15_000), 15_000);
        assert_eq!(peek_gap_ms(100), 100);
    }
}
