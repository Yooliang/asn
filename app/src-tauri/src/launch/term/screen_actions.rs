use super::*;

pub(super) const NOT_PARTNER_WINDOW: &str = "不是夥伴視窗";
pub(super) const ASK_CHANGED: &str = "提示內容變了，沒有送出";
pub(super) const NO_SUCH_OPTION: &str = "這個提示沒有這個選項";
pub(super) const WINDOW_NOT_CLAUDE: &str = "這扇視窗不是 Claude，這裡不代按";

pub(super) const WINDOW_HAS_PARTNER: &str = "這扇視窗已經有夥伴代號，請走夥伴那一條";

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn is_adopted_id(&self, id: &str) -> Result<bool, String> {
        let g = self.inner.lock().unwrap();
        if g.sessions.iter().any(|s| s.id == id) {
            return Ok(false);
        }
        if g.adopted.iter().any(|s| s.id == id) {
            return Ok(true);
        }
        Err("沒有這個終端".into())
    }

    /// 取一份可操作的快照。共用 mux 裡的窗格先核對 mux 還是開窗格時那一個（見 `verify_mux`）
    pub(super) fn snapshot(&self, id: &str) -> Result<SessionSnap, String> {
        self.snapshot_p(id, false)
    }

    /// `partner_ok`：B2c 的看／關共用 mux 裡的夥伴視窗才給 true（讀畫面、送字等仍一律拒絕夥伴視窗）
    pub(super) fn snapshot_p(&self, id: &str, partner_ok: bool) -> Result<SessionSnap, String> {
        let snap = self.snapshot_raw_p(id, partner_ok)?;
        self.verify_mux(&snap)?;
        Ok(snap)
    }

    pub(super) fn watched_partners(&self) -> Vec<(String, String)> {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter(|s| super::open_wait::is_partner_window(&s.profile, &s.kind)).filter_map(|s| partner_label(&s.id, &s.title).map(|n| (s.id.clone(), n.to_string()))).collect()
    }

    pub(super) fn row_partners(&self) -> Vec<(String, PartnerId)> {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter_map(|s| Some((s.id.clone(), s.partner_id.clone()?))).collect()
    }

    /// 提醒要帶的夥伴代號：列上記的代號，沒有的再看「看畫面那份記錄」（還在等本人按第一次確認的視窗只有那份記錄有代號）。
    /// 只給提醒標示是哪一位用；保底通知的計時照 [`Self::row_partners`]（等確認的視窗由 awaiting 路徑負責，不走 5 分鐘通知）
    pub(super) fn notice_partners(&self) -> Vec<(String, PartnerId)> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter_map(|s| {
                let noted = || super::term_ident::session_key(s).and_then(|k| g.viewable.iter().find(|(t, _)| *t == k).map(|(_, p)| p.clone()));
                Some((s.id.clone(), s.partner_id.clone().or_else(noted)?))
            })
            .collect()
    }

    pub(super) fn partner_screen_view(&self, id: &str) -> Result<Option<(Option<&'static str>, String)>, String> {
        let snap = self.snapshot_p(id, true)?;
        self.verify_window(&snap)?;
        let nonce = {
            let g = self.inner.lock().unwrap();
            let s = g.sessions.iter().find(|s| s.id == id && super::open_wait::is_partner_window(&s.profile, &s.kind)).ok_or(NOT_PARTNER_WINDOW)?;
            s.exit_nonce.clone()
        };
        let dir = self.dir()?;
        let text = self.wez(&dir).get_text(&snap.window.sock, snap.pane_id, None)?;
        if nonce.is_some_and(|n| wezterm::pane_exit_from_screen(&text, &n).is_some()) {
            return Ok(None);
        }
        let code = if self.is_claude_row(id) { super::claude_screen::classify(&text).map(|s| super::claude_screen::status_code(s.kind)) } else { super::partner_menu::menu_code(&text) };
        Ok(Some((code, text)))
    }

    pub(super) fn row_display(&self, row: &str) -> DisplayName {
        let g = self.inner.lock().unwrap();
        let label = g.sessions.iter().find(|s| s.id == row).and_then(|s| partner_label(&s.id, &s.title)).unwrap_or("");
        DisplayName::new(label)
    }

    pub(super) fn partner_screen_checked(&self, partner: &PartnerId, session_pid: Option<u32>) -> Result<(SessionSnap, String), String> {
        let Some(session_pid) = session_pid else { return Err("確認不了這個夥伴還在跑".into()) };
        let ids = self.current_partner_rows(partner);
        let [id] = ids.as_slice() else { return Err("找不到這個夥伴視窗".into()) };
        if !self.is_claude_row(id) {
            return Err(WINDOW_NOT_CLAUDE.into());
        }
        let snap = self.snapshot_p(id, true)?;
        self.verify_window(&snap)?;
        let in_tree = self.runner.descendants_of(snap.window.gui_pid).contains(&session_pid);
        let started_after = matches!((self.runner.started_ms(session_pid), snap.window.started_ms), (Some(p), Some(w)) if p >= w);
        if !in_tree || !started_after {
            return Err("確認不了這個夥伴是在這扇視窗裡".into());
        }
        self.screen_of_live_window(id, snap)
    }

    pub(super) fn window_screen_checked(&self, title: &str) -> Result<(SessionSnap, String), String> {
        let id = self.partner_term_id(title)?;
        self.window_row_gate(&id)?;
        let snap = self.snapshot_p(&id, true)?;
        self.verify_window(&snap)?;
        self.screen_of_live_window(&id, snap)
    }

    fn window_row_gate(&self, id: &str) -> Result<(), String> {
        let is_claude = self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id && s.kind == super::win_term::KIND_CLAUDE);
        if !is_claude {
            return Err(WINDOW_NOT_CLAUDE.into());
        }
        if self.notice_partners().iter().any(|(row, _)| row == id) {
            return Err(WINDOW_HAS_PARTNER.into());
        }
        Ok(())
    }

    pub(super) fn screen_of_live_window(&self, id: &str, snap: SessionSnap) -> Result<(SessionSnap, String), String> {
        let nonce = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().find(|s| s.id == id).and_then(|s| s.exit_nonce.clone()).ok_or("這扇視窗確認不了狀態")?
        };
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let text = w.get_text(&snap.window.sock, snap.pane_id, None)?;
        if wezterm::pane_exit_from_screen(&text, &nonce).is_some() {
            return Err(PARTNER_ENDED.into());
        }
        let panes = w.list(&snap.window.sock)?;
        if !panes.iter().any(|p| p.pane_id == snap.pane_id && !p.title.trim().is_empty()) {
            return Err("確認不了這扇視窗還是 Claude".into());
        }
        Ok((snap, text))
    }

    pub(super) fn permission_checked(&self, partner: &PartnerId, session_pid: Option<u32>) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let (snap, text) = self.partner_screen_checked(partner, session_pid)?;
        use super::claude_screen::ClaudeScreenKind as K;
        let screen = super::claude_screen::classify(&text).filter(|s| matches!(s.kind, K::Permission | K::HeldMessage)).ok_or("這個提示已經不在畫面上")?;
        // 外來訊息只給整理過的摘要，不給畫面原文
        let prompt = if screen.kind == K::HeldMessage { super::claude_screen::phone_text(&text) } else { super::claude_screen::permission_text(&text) }.ok_or("這個提示已經不在畫面上")?;
        Ok((snap, screen, prompt))
    }

    /// 手機要看的框：權限框或選項框（#853）。其他畫面一律拿不到文字
    pub(super) fn phone_checked(&self, partner: &PartnerId, session_pid: Option<u32>) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let (snap, text) = self.partner_screen_checked(partner, session_pid)?;
        self.phone_view(snap, text, |code| super::claude_screen::goes_to_phone(code))
    }

    pub(super) fn window_phone_checked(&self, title: &str) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let (snap, text) = self.window_screen_checked(title)?;
        self.phone_view(snap, text, |code| super::claude_screen::goes_to_window_ask(code))
    }

    pub(super) fn phone_view(&self, snap: SessionSnap, text: String, kinds: impl Fn(&str) -> bool) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let screen = super::claude_screen::classify(&text).filter(|s| kinds(super::claude_screen::status_code(s.kind))).ok_or(PROMPT_GONE)?;
        if super::claude_screen::login_needs_command(&screen) && !self.login_prompt_empty(&snap) {
            return Err(PROMPT_GONE.into());
        }
        // 計畫核准畫面（#2439）只露出開頭：全文讀畫面寫的計畫檔，每次重核都重讀，內容算進雜湊
        let prompt = if screen.kind == super::claude_screen::ClaudeScreenKind::PlanApproval {
            super::plan_file::plan_prompt(&self.fs, &text, &crate::claude_accounts::claude_home(), std::env::var_os("CLAUDE_CONFIG_DIR")).ok_or(PLAN_UNREADABLE)?
        } else {
            super::claude_screen::phone_text(&text).ok_or(PROMPT_GONE)?
        };
        Ok((snap, screen, prompt))
    }

    pub(super) fn phone_offer_with(&self, partner: &PartnerId, session_pid: Option<u32>) -> Result<PhoneOffer, String> {
        if let Some(row) = self.menu_row_of(partner) {
            return self.menu_offer_with(&row);
        }
        let (snap, screen, p) = self.phone_checked(partner, session_pid)?;
        let offer = phone_offer(&self.row_display(&snap.id), &screen, p.clone(), Some(&snap.cwd));
        mismatch::note(&p, &offer);
        Ok(offer)
    }

    pub(super) fn phone_answer_noting(&self, partner: &PartnerId, hash: &str, n: u32, session_pid: Option<u32>) -> Result<Option<&'static str>, String> {
        let code = self.phone_offer_with(partner, session_pid).ok().filter(|o| o.hash == hash).and_then(|o| {
            let picked = o.options_full.iter().find(|x| x.n == n)?;
            crate::bridge::partner_ops::chat_note::ask_code(super::claude_screen::option_kind_code(picked.kind), &picked.label)
        });
        self.phone_answer_with(partner, hash, n, session_pid).map(|()| code)
    }

    pub(super) fn phone_answer_with(&self, partner: &PartnerId, hash: &str, n: u32, session_pid: Option<u32>) -> Result<(), String> {
        if let Some(row) = self.menu_row_of(partner) {
            return self.menu_answer_with(&row, hash, n);
        }
        let (snap, screen, p) = self.phone_checked(partner, session_pid)?;
        let want = prompt_hash(&p);
        let shown = self.row_display(&snap.id);
        let offer = phone_offer(&shown, &screen, p.clone(), Some(&snap.cwd));
        if offer.hash != hash {
            mismatch::report(hash, &p, &offer);
            return Err(ASK_CHANGED.into());
        }
        if !(1..=9).contains(&n) || !(offer.options.iter().any(|o| o.n == n) || offer.options_full.iter().any(|o| o.n == n)) {
            return Err(NO_SUCH_OPTION.into());
        }
        if screen.kind == super::claude_screen::ClaudeScreenKind::HeldMessage {
            return self.held_send(partner, session_pid, &snap, screen.cursor, &want, n);
        }
        self.phone_send_choice(&snap, &screen, &offer, &shown, n, &|| self.phone_checked(partner, session_pid))
    }

    pub(super) fn window_phone_offer(&self, title: &str) -> Result<PhoneOffer, String> {
        let (snap, screen, p) = self.window_phone_checked(title)?;
        let offer = phone_offer(&DisplayName::new(title), &screen, p.clone(), Some(&snap.cwd));
        mismatch::note(&p, &offer);
        Ok(offer)
    }

    pub(super) fn window_phone_answer(&self, title: &str, hash: &str, n: u32) -> Result<(), String> {
        let (snap, screen, p) = self.window_phone_checked(title)?;
        let shown = DisplayName::new(title);
        let offer = phone_offer(&shown, &screen, p.clone(), Some(&snap.cwd));
        if offer.hash != hash {
            mismatch::report(hash, &p, &offer);
            return Err(ASK_CHANGED.into());
        }
        if !(1..=9).contains(&n) || !offer.options_full.iter().any(|o| o.n == n) {
            return Err(NO_SUCH_OPTION.into());
        }
        self.phone_send_choice(&snap, &screen, &offer, &shown, n, &|| self.window_phone_checked(title))
    }

    fn phone_send_choice(
        &self,
        snap: &SessionSnap,
        screen: &super::claude_screen::ClaudeScreen,
        offer: &PhoneOffer,
        shown: &DisplayName,
        n: u32,
        check: &dyn Fn() -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String>,
    ) -> Result<(), String> {
        use super::claude_screen::ClaudeScreenKind as K;
        let kind = screen.kind;
        if super::claude_screen::login_needs_command(screen) {
            return self.login_command_send(snap, &offer.hash, check);
        }
        if super::claude_screen::needs_arrows(screen) || super::claude_screen::picks_by_arrows(screen) || matches!(kind, K::UsageMenu | K::TrustFolder | K::BypassWarning | K::OtherAccount | K::PlanApproval | K::Login | K::FirstRun | K::StartupAsk) {
            let target = screen.options.iter().position(|o| o.n == n).ok_or(NO_SUCH_OPTION)?;
            let mut recheck = || -> Result<Option<(usize, String)>, String> {
                match check() {
                    Ok((s2, sc, p2)) if sc.kind == kind => Ok(Some((sc.cursor, phone_offer(shown, &sc, p2, Some(&s2.cwd)).hash))),
                    // 選單不在了（選到了、換成別的畫面）；選「離開」的會連 Claude 一起結束
                    Ok(_) => Ok(None),
                    Err(e) if e == PROMPT_GONE || e == PARTNER_ENDED => Ok(None),
                    Err(e) => Err(e),
                }
            };
            return self.usage_send_with(snap, &offer.hash, screen.cursor, target, &mut recheck, USAGE_STEP_WAIT);
        }
        if kind == K::Question && screen.submit == Some(n) {
            let target = screen.options.len() - 1;
            let mut recheck = || -> Result<Option<(usize, String)>, String> {
                match check() {
                    Ok((s2, sc, p2)) if sc.kind == kind && sc.submit == screen.submit => Ok(Some((sc.cursor, phone_offer(shown, &sc, p2, Some(&s2.cwd)).hash))),
                    Ok(_) => Ok(None),
                    Err(e) if e == PROMPT_GONE || e == PARTNER_ENDED => Ok(None),
                    Err(e) => Err(e),
                }
            };
            return self.usage_send_with(snap, &offer.hash, screen.cursor, target, &mut recheck, USAGE_STEP_WAIT);
        }
        if let Some(last) = super::claude_screen::question_digit_rows(screen).filter(|last| screen.cursor > *last) {
            let mut recheck = || match check() {
                Ok((s2, sc, p2)) if sc.kind == kind && sc.submit == screen.submit => Ok(Some((sc.cursor, phone_offer(shown, &sc, p2, Some(&s2.cwd)).hash))),
                Ok(_) => Ok(None),
                Err(e) => Err(e),
            };
            self.question_step_up(snap, &offer.hash, screen.cursor, last, &mut recheck, USAGE_STEP_WAIT)?;
        }
        let dir = self.dir()?;
        self.wez(&dir).send_bytes(&snap.window.sock, snap.pane_id, &n.to_string())
    }

    /// 額度選單的送鍵（#1512）。不送數字鍵（數字對到哪一項、會不會直接送出都要看 Claude 的版本，對錯了可能直接選到付費那項），
    /// 改用方向鍵一次走一格，每走一格都重讀畫面：還是同一個選單（雜湊相同，游標不算）、游標真的動了才走下一格。
    /// 游標停在要的那一項才按 Enter。中途選單不見、內容變了、游標不動，都不按 Enter。`recheck` 回 None＝選單已經不在畫面上
    pub(super) fn usage_send_with(&self, snap: &SessionSnap, want: &str, cursor: usize, goal: usize, recheck: &mut dyn FnMut() -> Result<Option<(usize, String)>, String>, wait: std::time::Duration) -> Result<(), String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let send = |k: AnswerKey| -> Result<(), String> { w.send_bytes(&snap.window.sock, snap.pane_id, &encode_keys(&[k])?) };
        let mut now = cursor;
        let mut moves = 0;
        while now != goal {
            if moves >= USAGE_MAX_MOVES {
                return Err(USAGE_HALF.into());
            }
            send(if goal > now { AnswerKey::Down } else { AnswerKey::Up })?;
            moves += 1;
            let mut moved = None;
            for _ in 0..USAGE_STEP_TRIES {
                std::thread::sleep(wait);
                match recheck() {
                    Ok(Some((c, hash))) if hash == want => {
                        if c != now {
                            moved = Some(c);
                            break;
                        }
                    }
                    Ok(Some(_)) => return Err(USAGE_CHANGED.into()),
                    // 選單不見了、重讀失敗：不知道發生了什麼，不按 Enter
                    Ok(None) | Err(_) => return Err(USAGE_HALF.into()),
                }
            }
            now = moved.ok_or(USAGE_HALF)?;
        }
        send(AnswerKey::Enter)?;
        // 送完再讀一次：選單不見了（或換成別的選單）才算成功；同一個選單還在不算，讀不到也不算（讀不到不等於成功，#1553 asn真 審查必修）
        std::thread::sleep(wait);
        match recheck() {
            Ok(None) => Ok(()),
            Ok(Some((_, hash))) if hash != want => Ok(()),
            Ok(Some(_)) => Err(USAGE_STILL.into()),
            Err(_) => Err(USAGE_UNSURE.into()),
        }
    }

    /// 換帳號畫面替本人選「繼續，之後不再問」（#2725 ②）。要不要按由呼叫端決定（帳號設定明確開著才呼叫）；
    /// 監看用的入口：這扇視窗要有結束暗號（確認得了 Claude 還在），之後每次重讀都照看畫面的全套核對
    pub(super) fn other_account_continue(&self, id: &str) -> Result<(), String> {
        let snap = self.snapshot_p(id, true)?;
        if !self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id && s.exit_nonce.is_some()) {
            return Err("這扇視窗確認不了狀態".into());
        }
        let mut read = || self.partner_screen_view(id).map(|v| v.map(|(_, text)| text));
        self.other_account_continue_with(&snap, &mut read, OTHER_ACCOUNT_STEP_WAIT)
    }

    /// 本體（重讀畫面的方式由呼叫端給，測試用）；`read` 回 None＝視窗已經結束。
    /// 兩層都只在逐字認得、游標還在 Claude 的預設位置時動手（本人已經在操作就不插手），第二層寫的兩個帳號要和第一層相同；
    /// 方向鍵一次一格、每格重讀（同 [`Self::usage_send_with`]），任何一處對不上就停、不按 Enter
    pub(super) fn other_account_continue_with(&self, snap: &SessionSnap, read: &mut dyn FnMut() -> Result<Option<String>, String>, wait: std::time::Duration) -> Result<(), String> {
        use super::claude_screen::{other_account_menu, other_account_screen, OtherAccountMenu as Menu};
        let screen = read()?.ok_or(OTHER_ACCOUNT_HALF)?;
        let Some(Menu::First { cursor: 0, started, current }) = other_account_menu(&screen) else { return Err(OTHER_ACCOUNT_HALF.into()) };
        // 還是同一層、同兩個帳號＝回游標；換成別的換帳號畫面＝「內容變了」；不是換帳號畫面＝選單不見了
        let seen = |text: &str, second: bool| -> Option<(usize, String)> {
            match other_account_menu(text) {
                Some(Menu::First { cursor, started: s, current: c }) if !second && s == started && c == current => Some((cursor, "first".into())),
                Some(Menu::Continue { cursor, started: s, current: c }) if second && s == started && c == current => Some((cursor, "second".into())),
                _ => other_account_screen(text).map(|_| (0, "other".into())),
            }
        };
        {
            let mut first = || -> Result<Option<(usize, String)>, String> { Ok(seen(&read()?.ok_or(OTHER_ACCOUNT_HALF)?, false)) };
            // 按完第一層時畫面可能晚一拍才換（讀到的還是同一個選單）：不算失敗，交給下面等
            match self.usage_send_with(snap, "first", 0, OTHER_ACCOUNT_REMEMBER_AT, &mut first, wait) {
                Err(e) if e != USAGE_STILL => return Err(e),
                _ => {}
            }
        }
        // 等第二層畫出來；一直沒有換帳號畫面＝已經直接繼續了。
        // Claude 的確認鈕出現後約半秒才收按鍵，這段時間兩個選項都沒有游標、認不成固定畫面：只是等，認得了才按
        let mut second = false;
        let mut left_first = false;
        let mut still_open = false;
        for _ in 0..OTHER_ACCOUNT_SECOND_TRIES {
            let screen = read()?.ok_or(OTHER_ACCOUNT_HALF)?;
            match other_account_menu(&screen) {
                Some(Menu::Continue { cursor: 1, started: s, current: c }) if s == started && c == current => {
                    second = true;
                    break;
                }
                // 還沒換掉的第一層（游標停在我們按下的那一項）。離開過又回來＝本人按了返回，不接手
                Some(Menu::First { cursor: OTHER_ACCOUNT_REMEMBER_AT, started: s, current: c }) if !left_first && s == started && c == current => still_open = true,
                Some(_) => return Err(OTHER_ACCOUNT_HALF.into()),
                None => {
                    left_first = true;
                    still_open = other_account_screen(&screen).is_some();
                }
            }
            std::thread::sleep(wait);
        }
        if !second {
            // 等到最後還是換帳號畫面＝沒按完，不能當成已經繼續
            return if still_open { Err(OTHER_ACCOUNT_HALF.into()) } else { Ok(()) };
        }
        let mut again = || -> Result<Option<(usize, String)>, String> { Ok(seen(&read()?.ok_or(OTHER_ACCOUNT_HALF)?, true)) };
        match self.usage_send_with(snap, "second", 1, 0, &mut again, wait) {
            // 已經按下 Enter、畫面晚一拍：再看幾次，那個第二層不見了就算按完
            Err(e) if e == USAGE_STILL => {
                for _ in 0..USAGE_STEP_TRIES {
                    std::thread::sleep(wait);
                    if !matches!(again()?, Some((_, which)) if which == "second") {
                        return Ok(());
                    }
                }
                Err(e)
            }
            other => other,
        }
    }

    pub(super) fn held_send(&self, partner: &PartnerId, session_pid: Option<u32>, snap: &SessionSnap, cursor: usize, want: &str, n: u32) -> Result<(), String> {
        let mut recheck = || -> Result<(usize, String), String> {
            let (_, s, p) = self.permission_checked(partner, session_pid)?;
            if s.kind != super::claude_screen::ClaudeScreenKind::HeldMessage {
                return Err(HELD_CHANGED.into());
            }
            Ok((s.cursor, prompt_hash(&p)))
        };
        self.held_send_with(snap, cursor, want, n, &mut recheck, HELD_STEP_WAIT)
    }

    /// `held_send` 的本體（重讀畫面的方式由呼叫的一方給，測試用）
    pub(super) fn held_send_with(&self, snap: &SessionSnap, cursor: usize, want: &str, n: u32, recheck: &mut dyn FnMut() -> Result<(usize, String), String>, wait: std::time::Duration) -> Result<(), String> {
        if cursor != 0 {
            return Err(HELD_CHANGED.into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let send = |k: AnswerKey| -> Result<(), String> { w.send_bytes(&snap.window.sock, snap.pane_id, &encode_keys(&[k])?) };
        match n {
            1 => send(AnswerKey::Esc)?,
            2 => {
                send(AnswerKey::Down)?;
                let mut at_deliver = false;
                for _ in 0..HELD_STEP_TRIES {
                    std::thread::sleep(wait);
                    let Ok((now, hash)) = recheck() else { return Err(HELD_HALF.into()) };
                    if hash != want {
                        return Err(HELD_HALF.into());
                    }
                    match now {
                        1 => {
                            at_deliver = true;
                            break;
                        }
                        0 => continue,
                        _ => return Err(HELD_HALF.into()),
                    }
                }
                if !at_deliver {
                    return Err(HELD_HALF.into());
                }
                send(AnswerKey::Enter)?;
            }
            _ => return Err(HELD_CHANGED.into()),
        }
        // 送完再讀一次：同一個框還在就不算成功（框消失、換成別的畫面或別則訊息才算）
        std::thread::sleep(wait);
        match recheck() {
            Ok((_, hash)) if hash == want => Err(HELD_STILL.into()),
            _ => Ok(()),
        }
    }

    pub(super) fn question_step_up(&self, snap: &SessionSnap, want: &str, cursor: usize, last: usize, recheck: &mut dyn FnMut() -> Result<Option<(usize, String)>, String>, wait: std::time::Duration) -> Result<(), String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let mut now = cursor;
        while now > last {
            w.send_bytes(&snap.window.sock, snap.pane_id, &encode_keys(&[AnswerKey::Up])?)?;
            let mut moved = None;
            for _ in 0..USAGE_STEP_TRIES {
                std::thread::sleep(wait);
                match recheck() {
                    Ok(Some((c, hash))) if hash == want && c < now => {
                        moved = Some(c);
                        break;
                    }
                    Ok(Some((_, hash))) if hash == want => {}
                    _ => return Err(QUESTION_STUCK.into()),
                }
            }
            now = moved.ok_or(QUESTION_STUCK)?;
        }
        Ok(())
    }
}

pub(super) const QUESTION_STUCK: &str = "游標停在要打字的那一格，移不回選項，所以沒有送出。請到那台電腦的畫面上回答";
