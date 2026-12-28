use super::*;
use crate::launch::auto_continue as auto;

pub(super) fn read_view<R: Runner, F: Fs>(terms: &TermService<R, F>, id: &str) -> Result<Option<(Option<&'static str>, String)>, String> {
    use crate::launch::cli_gate;
    cli_gate::source(cli_gate::Source::ScreenWatch, || cli_gate::routine(|| terms.partner_screen_view(id)))
}

#[derive(Default)]
pub(super) struct AccountWatch {
    menu: auto::AutoContinue,
    unseen: crate::key_tables::TermIdKeys,
    told: crate::key_tables::TermIdKeys,
}

impl AccountWatch {
    pub(super) fn take_answers(&mut self, now: u64) {
        for (ask, answer) in auto::take_answers() {
            self.menu.answered(&ask, answer, now);
        }
    }

    pub(super) fn retain(&mut self, ids: &[&str]) {
        self.menu.retain(ids);
        self.told.retain(|id| ids.contains(&id.as_str()));
    }

    fn watch_unseen(&mut self, (id, name): (&str, &str), noticed: &[(String, PartnerId)], text: &str, now: u64, note: &dyn Fn(u64, &str)) {
        match crate::launch::claude_screen::other_account_unseen(text) {
            Some(tail) => {
                if self.unseen.insert(id.to_string()) {
                    note(now, &format!("終端 {id} 停在換帳號的畫面但認不得，沒有按；最後 {} 行（帳號已遮成字母）：", tail.len()));
                    for l in &tail {
                        note(now, &format!("  {l}"));
                    }
                    let partner_id = noticed.iter().find(|(row, _)| row == id).map(|(_, partner)| partner.clone());
                    auto::push_notice(auto::Notice { label: name.to_string(), partner_id, continued: false });
                }
            }
            None => {
                self.unseen.remove(id);
            }
        }
    }

    pub(super) fn tell_held(&mut self, (id, name): (&str, &str), noticed: &[(String, PartnerId)], now: u64, note: &dyn Fn(u64, &str)) {
        if !self.menu.held(id, now) || !self.told.insert(id.to_string()) {
            return;
        }
        note(now, &format!("終端 {id} 停在換帳號的畫面，沒有替本人按（帳號設定沒開或問不到），通知本人"));
        let partner_id = noticed.iter().find(|(row, _)| row == id).map(|(_, partner)| partner.clone());
        auto::push_notice(auto::Notice { label: name.to_string(), partner_id, continued: false });
    }

    pub(super) fn tell_only(&mut self, (id, name): (&str, &str), noticed: &[(String, PartnerId)], text: &str, now: u64, note: &dyn Fn(u64, &str)) {
        self.watch_unseen((id, name), noticed, text, now, note);
        if crate::launch::claude_screen::other_account_screen(text).is_none() {
            self.told.remove(id);
        }
        if crate::launch::claude_screen::other_account_menu(text).is_none() || !self.told.insert(id.to_string()) {
            return;
        }
        note(now, &format!("終端 {id} 停在換帳號的畫面，沒有替本人按（提示和帳號設定的自動選都關著），通知本人"));
        let partner_id = noticed.iter().find(|(row, _)| row == id).map(|(_, partner)| partner.clone());
        auto::push_notice(auto::Notice { label: name.to_string(), partner_id, continued: false });
    }

    pub(super) fn pending(&self, row: &str, now: u64) -> bool {
        self.menu.pending(row, now)
    }

    pub(super) fn see<R: Runner, F: Fs>(&mut self, terms: &TermService<R, F>, (id, name): (&str, &str), noticed: &[(String, PartnerId)], text: &str, now: u64, note: &dyn Fn(u64, &str)) -> bool {
        let partner_of = || noticed.iter().find(|(row, _)| row == id).map(|(_, partner)| partner.clone());
        let mut auto_pressed = false;
        match self.menu.observe(id, text, now) {
            auto::Act::Ask(ask) => auto::push_ask(ask),
            auto::Act::Press => {
                let pressed = crate::launch::cli_gate::source(crate::launch::cli_gate::Source::ScreenWatch, || terms.other_account_continue(id));
                auto_pressed = pressed.is_ok();
                match &pressed {
                    Ok(()) => note(now, &format!("終端 {id} 停在換帳號的畫面，已替本人選繼續")),
                    Err(e) => note(now, &format!("終端 {id} 停在換帳號的畫面，沒有按完：{e}")),
                }
                auto::push_notice(auto::Notice { label: name.to_string(), partner_id: partner_of(), continued: pressed.is_ok() });
                self.told.insert(id.to_string());
            }
            auto::Act::Nothing => {}
        }
        if crate::launch::claude_screen::other_account_screen(text).is_none() {
            self.told.remove(id);
        }
        self.watch_unseen((id, name), noticed, text, now, note);
        auto_pressed
    }
}
