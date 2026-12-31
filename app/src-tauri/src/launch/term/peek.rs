use super::lookup::{NOT_ASN_WINDOW, SAME_NAME_PARTNER, WINDOW_ENDED};
use super::*;
use crate::launch::screen_catalog::{NO_WINDOW, READ_FAILED, UNKNOWN};
use crate::launch::stuck_notice::{where_stuck, WhereStuck};

fn lookup_failure(why: &str) -> WhereStuck {
    let code = match why {
        NOT_ASN_WINDOW | WINDOW_ENDED => NO_WINDOW,
        SAME_NAME_PARTNER => UNKNOWN,
        _ => READ_FAILED,
    };
    WhereStuck::failed(code, why)
}

fn read_failure(why: &str) -> WhereStuck {
    let code = if matches!(why, WINDOW_GONE | MUX_GONE) { NO_WINDOW } else { READ_FAILED };
    WhereStuck::failed(code, why)
}

impl<R: Runner, F: Fs> TermService<R, F> {
    pub fn peek_launch_screen(&self, title: &str) -> WhereStuck {
        let id = match self.partner_term_id(title) {
            Ok(id) => id,
            Err(why) => return lookup_failure(&why),
        };
        if !self.is_claude_row(&id) {
            return WhereStuck::failed(UNKNOWN, "不是 Claude 視窗，不判斷畫面");
        }
        let read = cli_gate::source(cli_gate::Source::ScreenWatch, || cli_gate::routine(|| self.partner_screen_view(&id)));
        match read {
            Ok(Some((_, text))) => where_stuck(&text),
            Ok(None) => WhereStuck::failed(NO_WINDOW, WINDOW_ENDED),
            Err(why) => read_failure(&why),
        }
    }

    pub fn partner_window_gone(&self, title: &str) -> bool {
        match self.partner_term_id(title) {
            Ok(id) => self.view_meta(&id).is_err_and(|why| matches!(why.as_str(), WINDOW_GONE | MUX_GONE | PANE_GONE)),
            Err(why) => lookup_failure(&why).code == NO_WINDOW,
        }
    }

    pub(super) fn is_claude_row(&self, id: &str) -> bool {
        self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id && s.kind == win_term::KIND_CLAUDE)
    }
}

#[cfg(test)]
#[path = "peek_tests.rs"]
mod tests;
