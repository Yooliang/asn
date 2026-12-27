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

    #[cfg(any(headless_term, test))]
    fn tell_held(&mut self, (id, name): (&str, &str), noticed: &[(String, PartnerId)], now: u64, note: &dyn Fn(u64, &str)) {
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

#[cfg(any(headless_term, test))]
#[derive(Default)]
pub(super) struct HeadlessWatch {
    account: AccountWatch,
    schedule: crate::launch::screen_watch::Schedule,
    refresh_at: u64,
    notices: crate::key_tables::TermIdMap<PartnerNotice>,
    attention_logged: crate::key_tables::TermIdKeys,
    unknown_menus: crate::key_tables::TermIdKeys,
}

#[cfg(any(headless_term, test))]
impl HeadlessWatch {
    pub(super) fn tick<R: Runner, F: Fs>(&mut self, terms: &TermService<R, F>, now: u64, read: bool, free_bytes: Option<u64>, note: &dyn Fn(u64, &str)) {
        use crate::launch::{cli_gate, screen_watch::pace_of};
        self.account.take_answers(now);
        if now >= self.refresh_at {
            auto::request_refresh();
            self.refresh_at = now + auto::REFRESH_EVERY_MS;
        }
        let prompts = !crate::launch::screen_watch::user_off();
        if !prompts {
            self.notices.clear();
            self.unknown_menus.clear();
            super::notices::clear_published();
        }
        let all = terms.watched_partners();
        let ids: Vec<&str> = all.iter().map(|(id, _)| id.as_str()).collect();
        self.account.retain(&ids);
        self.notices.retain(|id, _| ids.contains(&id.as_str()));
        self.unknown_menus.retain(|id| ids.contains(&id.as_str()));
        let noticed = terms.notice_partners();
        let pace = pace_of(None);
        let windows: Vec<_> = all.iter().map(|(id, _)| (id.clone(), pace)).collect();
        for id in self.schedule.due(now, &windows, free_bytes) {
            let Some((_, name)) = all.iter().find(|(w, _)| *w == id) else { continue };
            let view = read_view(terms, &id);
            if matches!(&view, Err(e) if cli_gate::is_skipped(e)) {
                self.schedule.skipped(&id, now);
                continue;
            }
            let mut auto_pressed = false;
            if let Ok(Some((_, text))) = view.as_ref() {
                if read {
                    auto_pressed = self.account.see(terms, (&id, name), &noticed, text, now, note);
                    self.account.tell_held((&id, name), &noticed, now, note);
                } else {
                    self.account.tell_only((&id, name), &noticed, text, now, note);
                }
            }
            if prompts {
                if let Ok(Some((_, text))) = view.as_ref() {
                    super::notices::mark_login(&id, text);
                }
                let choosable = view.as_ref().ok().and_then(Option::as_ref).and_then(|(_, text)| super::claude_screen::classify(text)).is_some_and(|s| s.pickable);
                if choosable {
                    self.unknown_menus.insert(id.clone());
                } else {
                    self.unknown_menus.remove(&id);
                }
                let other_account = super::claude_screen::status_code(super::claude_screen::ClaudeScreenKind::OtherAccount);
                let code = view.as_ref().ok().and_then(Option::as_ref).and_then(|(code, _)| *code).filter(|code| *code != other_account || !(auto_pressed || self.account.pending(&id, now)));
                let partner_id = noticed.iter().find(|(row, _)| *row == id).map(|(_, partner)| partner.clone());
                super::notices::record_notice(&mut self.notices, &mut self.attention_logged, &id, Some(name.as_str()), code, partner_id, &|line| note(now, line));
            }
            if let Some(line) = self.schedule.done(&id, pace, view.is_ok(), now) {
                note(now, &line);
            }
        }
        if prompts {
            super::notices::publish_notices(&self.notices, &self.unknown_menus, &noticed);
        }
    }
}

#[cfg(headless_term)]
pub(super) fn start(terms: std::sync::Arc<super::watch::LiveTerms>) {
    use crate::launch::screen_watch::{enabled, ENV_SCREEN_WATCH, TICK_MS};
    if !enabled(crate::flags::switch_raw(ENV_SCREEN_WATCH).as_deref()) {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-account-watch".into()).spawn(move || {
        let mut watch = HeadlessWatch::default();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
            let read = auto::should_read(!crate::launch::screen_watch::user_off(), auto::wanted());
            watch.tick(&*terms, crate::heartbeat::now_ms(), read, super::watch::free_memory_bytes(), &|_, line| super::headless::file_log(line));
        }
    });
    if let Err(e) = spawned {
        super::headless::file_log(&format!("讀畫面的背景工作開不了（不影響啟動）：{e}"));
    }
}
