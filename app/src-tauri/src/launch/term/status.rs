//! TermService：狀態、代答、改名與標題對齊。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 忙或閒。只認自己的編號。agy 沒有規則，直接 unknown，連畫面都不讀。
    /// grok：取樣、睡一段、再取樣。兩次的畫面與游標都相同，且有空的輸入框，才是 idle；有變化是 busy；其餘 unknown。
    /// 任一次畫面是信任提問、選單、或解析不出的選單模樣，就是 waiting_user，優先於閒置。這裡不送字。
    /// 第一次畫面含「[stop]」或「Ctrl+c:cancel」就是處理中，直接 busy，不等第二次。
    pub fn status(&self, id: &str) -> Result<TermStatus, String> {
        let snap = self.snapshot(id)?;
        // 畫面每一輪都走這裡（status → sample → get-text）：先確定視窗還活著，死掉的不下 cli
        self.verify_window(&snap)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.adopted.is_some() {
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner);
            if let Ok(l) = &live {
                if !term_adopt::foreground_still_known(&l.pane.title) {
                    return Ok(unknown_status(&snap.profile, "前景不是已知的 CLI"));
                }
            }
        }
        // pi（#483）：忙碌與閒置看名單（pi 的 ASN 擴充會回報），這裡只看畫面上有沒有要使用者選的提問（例如要不要信任資料夾），
        // 有就是 waiting_user 並附上選項（代答照既有的確認流程）；讀一次就好，不做兩次取樣的閒置判斷
        if snap.profile == "pi" {
            return Ok(match self.sample(&w, &snap) {
                Ok(s) => match classify_prompt_for(&snap.profile, &s.text) {
                    Some(p) => waiting_status(&snap.profile, s.cursor_x, s.cursor_y, p),
                    None => unknown_status(&snap.profile, PI_STATE_ELSEWHERE),
                },
                Err(e) => unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}")),
            });
        }
        if snap.profile != "grok" {
            return Ok(TermStatus {
                state: "unknown".into(),
                profile: snap.profile,
                cursor_x: None,
                cursor_y: None,
                reason: if snap.adopted.is_some() {
                    "這個 CLI 還沒有閒置規則".into()
                } else {
                    "只有 grok 有閒置規則".into()
                },
                prompt: None,
            });
        }
        let first = match self.sample(&w, &snap) {
            Ok(s) => s,
            Err(e) => return Ok(unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}"))),
        };
        if let Some(p) = classify_prompt_for(&snap.profile, &first.text) {
            return Ok(waiting_status(&snap.profile, first.cursor_x, first.cursor_y, p));
        }
        if grok_processing(&first.text) {
            return Ok(TermStatus {
                state: "busy".into(),
                profile: snap.profile,
                cursor_x: Some(first.cursor_x),
                cursor_y: Some(first.cursor_y),
                reason: "畫面含處理中標記".into(),
                prompt: None,
            });
        }
        self.runner.sleep(self.status_gap);
        let second = match self.sample(&w, &snap) {
            Ok(s) => s,
            Err(e) => return Ok(unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}"))),
        };
        if let Some(p) = classify_prompt_for(&snap.profile, &second.text) {
            return Ok(waiting_status(&snap.profile, second.cursor_x, second.cursor_y, p));
        }
        let cursor_x = Some(second.cursor_x);
        let cursor_y = Some(second.cursor_y);
        if grok_processing(&second.text) || first.text != second.text || first.cursor_x != second.cursor_x || first.cursor_y != second.cursor_y {
            let reason = if grok_processing(&second.text) { "畫面含處理中標記" } else { "畫面或游標有變化" };
            return Ok(TermStatus {
                state: "busy".into(),
                profile: snap.profile,
                cursor_x,
                cursor_y,
                reason: reason.into(),
                prompt: None,
            });
        }
        let (state, reason) = match grok_input_box(&second.text) {
            InputBox::Empty => ("idle", "連續兩次畫面相同且停在輸入框"),
            InputBox::Typing => ("unknown", "輸入框裡有文字，不當成閒置"),
            InputBox::None => ("unknown", "畫面沒有變化，但不是已確認的 grok 輸入框"),
        };
        Ok(TermStatus {
            state: state.into(),
            profile: snap.profile,
            cursor_x,
            cursor_y,
            reason: reason.into(),
            prompt: None,
        })
    }

    pub fn answer(&self, id: &str, asked: impl Question, n: u32) -> Result<TermAnswered, String> {
        let prompt_kind = asked.kind();
        let snap = self.snapshot(id)?;
        if prompt_kind != "trust_dialog" && prompt_kind != "menu" {
            return Err("不認得這個提示，不能代答".into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if let Some(ad) = &snap.adopted {
            let config = self.launch_config_for_adopt()?;
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
            term_adopt::ensure_user_idle_for_adopt_write(&w, &snap.window.sock, snap.pane_id)?;
            if !term_adopt::foreground_still_known(&live.pane.title) {
                return Err("前景不是已知的 CLI，不能代答".into());
            }
            if !ad.version_verified {
                return Err("WezTerm 版本未驗證，不能代答".into());
            }
            if !ad.answer_unlocked {
                return Err("這個接手窗格還沒在本機開啟「允許代答提問」".into());
            }
            term_adopt::verify_adopted_for_write(&live, ad, &config)?;
        }
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-STATUS_LINES))?;
        // 外來訊息的確認框（#1254）：這個代答入口一律不碰，要本人在專用的提示上處理
        if super::claude_screen::is_held_message(&text) {
            return Err(HELD_ANSWER_REFUSED.into());
        }
        if remote_guard_of(&text) == RemoteGuard::SwitchModelPrompt {
            return Err(SWITCH_ANSWER_REFUSED.into());
        }
        let Some(seen) = classify_prompt_for(&snap.profile, &text) else {
            return Err("這個提示已經不在畫面上，沒有送出".into());
        };
        if seen.kind != prompt_kind || !asked.is_on(&seen.text, &seen.options) {
            return Err("這個提示已經不在畫面上，沒有送出".into());
        }
        if n == 0 || n as usize > seen.options.len() {
            return Err("沒有這個選項，沒有送出".into());
        }
        let keys = match prompt_kind {
            "trust_dialog" => trust_keys(n)?,
            "menu" => match (snap.profile == "grok").then(|| super::grok_prompt::grok_pick(&text, n)).flatten() {
                Some(key) => vec![key],
                None => menu_keys(seen.cursor, n)?,
            },
            _ => return Err("不認得這個提示，不能代答".into()),
        };
        let bytes = encode_keys(&keys)?;
        w.send_bytes(&snap.window.sock, snap.pane_id, &bytes)?;
        if snap.adopted.is_none() && prompt_kind == "trust_dialog" && n == 1 {
            self.note_send_grant(&snap.id)?;
        }
        Ok(TermAnswered { keys: describe_keys(&keys) })
    }

    /// 信任提問按了信任之後，把這個終端已記下的工作資料夾記成可代送。空的資料夾不記。
    pub(super) fn note_send_grant(&self, id: &str) -> Result<(), String> {
        let should = {
            let mut g = self.inner.lock().unwrap();
            let Some(s) = g.sessions.iter_mut().find(|s| s.id == id) else {
                return Err("沒有這個終端（只能操作這次由 ASN 開啟的）".into());
            };
            if s.cwd.trim().is_empty() {
                false
            } else {
                s.send_granted = true;
                true
            }
        };
        if should {
            self.persist()?;
        }
        Ok(())
    }

    /// 改自己這個終端的分頁標題。使用者給的字會接在 `ASN:{編號} ` 後面，前綴不拿掉（認領靠它）。
    /// 長度與字元先檢查，不合法就不呼叫 cli。
    pub fn rename(&self, id: &str, title: &str) -> Result<(), String> {
        if self.is_adopted_id(id)? {
            return Err("接手的窗格不能改名".into());
        }
        let snap = self.snapshot_owned(id)?;
        let user = normalize_title(title)?;
        let full = format!("ASN:{} {}", snap.id, user);
        let dir = self.dir()?;
        let w = self.wez(&dir);
        w.set_tab_title(&snap.window.sock, snap.pane_id, &full)?;
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.iter_mut().find(|s| s.id == id) {
                s.title = full;
            }
        }
        self.persist()?;
        Ok(())
    }

    pub fn relabel_partner(&self, old: &str, new: &str) -> Relabel {
        self.relabel_rows(old, new, false, |profile| profile != "pi")
    }

    pub fn relabel_pi(&self, old: &str, new: &str) -> Relabel {
        self.relabel_rows(old, new, true, |profile| profile == "pi")
    }

    fn relabel_rows(&self, old: &str, new: &str, only_one: bool, engine: impl Fn(&str) -> bool) -> Relabel {
        let live: Vec<(String, u64, PathBuf)> = {
            let g = self.inner.lock().unwrap();
            self.own_rows(&g).filter(|s| engine(&s.profile) && super::open_wait::is_launch_row(&s.id, &s.title, &s.profile, &s.kind, old)).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone())).collect()
        };
        let parked_n = {
            let g = self.inner.lock().unwrap();
            g.parked.iter().filter(|t| self.is_own_row(t.opened_by.as_deref()) && engine(&t.profile) && super::open_wait::is_launch_row(&t.id, &t.title, &t.profile, &t.kind, old)).count()
        };
        if live.is_empty() && parked_n == 0 {
            return Relabel::NoRows;
        }
        if only_one && live.len() + parked_n > 1 {
            elog!("pi 改名同步終端：同名的不只一位，分不出是哪一位，標題不改（{old} → {new}）");
            return Relabel::NoRows;
        }
        let new = match normalize_title(new) {
            Ok(n) => n,
            Err(e) => {
                elog!("夥伴改名同步終端：新名字不合規則，不改對照表（{old} → {new}）：{e}");
                // 原因是白話、不含名字原文，呼叫端可以直接放進通知
                return Relabel::Rejected(e);
            }
        };
        if old == new {
            return Relabel::Same;
        }
        let mut done = 0;
        for (id, pane_id, sock) in &live {
            let full = format!("ASN:{id} {new}");
            let tab = self.dir().and_then(|dir| self.wez(&dir).set_tab_title(sock, *pane_id, &full));
            if let Err(e) = tab {
                elog!("夥伴改名同步終端：分頁標題沒改成（終端 {id}，{old} → {new}），對照表照改：{e}");
            }
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.iter_mut().find(|s| s.id == *id) {
                s.title = full;
                done += 1;
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            for t in g.parked.iter_mut().filter(|t| self.is_own_row(t.opened_by.as_deref()) && engine(&t.profile) && super::open_wait::is_launch_row(&t.id, &t.title, &t.profile, &t.kind, old)) {
                t.title = format!("ASN:{} {new}", t.id);
                done += 1;
            }
        }
        if let Err(e) = self.persist() {
            elog!("夥伴改名同步終端：對照表存不了（{old} → {new}）：{e}");
        }
        Relabel::Done { rows: done }
    }

    pub fn partner_title_names(&self) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        let mut out: Vec<String> = Vec::new();
        let live = g.sessions.iter().filter(|s| super::open_wait::is_partner_window(&s.profile, &s.kind)).filter_map(|s| partner_label(&s.id, &s.title));
        let parked = g.parked.iter().filter(|t| super::open_wait::is_partner_window(&t.profile, &t.kind)).filter_map(|t| partner_label(&t.id, &t.title));
        for n in live.chain(parked) {
            if !out.iter().any(|o| o == n) {
                out.push(n.to_string());
            }
        }
        out
    }
}
