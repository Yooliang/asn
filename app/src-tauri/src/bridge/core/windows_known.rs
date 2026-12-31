use super::*;

const RETURN_SETTLE_MS: u64 = 3_000;

pub(super) type WindowProbe = Arc<dyn Fn(u32) -> (bool, Vec<String>) + Send + Sync>;

#[cfg(term_host)]
pub(super) fn window_probe_when(on: bool) -> Option<WindowProbe> {
    on.then(|| Arc::new(crate::launch::auto_resume::probe_window) as WindowProbe)
}

#[cfg(not(term_host))]
pub(super) fn window_probe_when(_on: bool) -> Option<WindowProbe> {
    None
}

impl Core {
    /// #767：查一個視窗程序是不是 ASN 開的、用了哪些權限旗標（正式版接真的程序表，測試與沒有桌面時為空）
    pub(super) fn default_window_probe() -> Option<WindowProbe> {
        window_probe_when(!cfg!(test))
    }

    pub(super) fn note_window_facts(&mut self) {
        let windows: Vec<(PartnerId, u32, String, String, bool, bool)> = self
            .roster
            .iter()
            .filter(|w| w.name != self.cfg.mailbox_name && (w.engine == "claude" || w.engine == "pi"))
            .filter_map(|w| {
                let id = w.partner_id.clone().filter(|id| !self.identity.is_unreported(id) && !self.just_closed.contains(id))?;
                Some((id, w.pid, w.session_id.clone().unwrap_or_default(), w.cwd.clone(), w.hidden == Some(true), w.engine == "claude"))
            })
            .collect();
        self.probed.retain(|pid, _| windows.iter().any(|w| w.1 == *pid));
        for (id, pid, session, cwd, hidden, claude) in windows {
            let cached = self.probed.get(&pid).cloned();
            let (asn_opened, mut perm) = match cached {
                Some(c) => c,
                None => {
                    let got = self.window_probe.as_ref().map_or_else(|| (false, vec![crate::launch::auto_resume::PERM_UNREAD.to_string()]), |f| f(pid));
                    self.probed.insert(pid, got.clone());
                    got
                }
            };
            if !claude || perm.iter().any(|a| a == crate::launch::auto_resume::PERM_UNREAD) {
                perm.clear();
            } else {
                self.known.note_mode(&session, &perm);
            }
            if claude {
                self.known.note_home(&session, &id, &cwd);
            }
            self.known.set_facts(&id, super::known::WindowFacts { session, cwd, asn_opened, perm, hidden });
        }
    }

    /// 名單更新：記下看得到的視窗；這次收發室跑著的期間看過、現在不見的，先記下不見的時間（寄給它的信照原本的做法立刻退回），
    /// 收發室繼續跑過 FORGET_AFTER_MS 它都沒回來，才當成本人關掉、從存檔拿掉。關機時視窗比收發室早結束，收發室活不到那時候，名字會留著
    pub(super) fn note_known_windows(&mut self, now: u64) {
        // 只能自己收信的視窗不記進「認得的夥伴」：它結束後信照一般規則退回，重開收發室也不會當成「還沒接回來」留信
        let rows: Vec<(String, String, Option<PartnerId>)> = self.roster.iter().filter(|w| w.name != self.cfg.mailbox_name && !w.is_self_pull()).map(|w| (w.name.clone(), w.engine.clone(), w.partner_id.clone())).collect();
        let here: HashSet<PartnerId> = rows.iter().filter_map(|(.., id)| id.clone()).collect();
        // 剛關掉的：這一輪名單還有它就繼續略過（關閉成功到名單掃不到之間的空檔），沒有了或過 120 秒就移出
        self.just_closed.sweep(|id| here.contains(id), now);
        let gone: Vec<PartnerId> = self.seen_run.iter().filter(|id| !here.contains(id)).cloned().collect();
        for id in gone {
            // 同一個收件位址已經換一位接上（同名、新代號）：舊的這一位不用再追（存檔裡它那一列在下面拿掉）
            if self.address_back(&id, &here) {
                self.missing.remove(&id);
                self.seen_run.remove(&id);
                continue;
            }
            let since = *self.missing.entry(id.clone()).or_insert(now);
            let shown = self.shown_of(&id);
            if now.saturating_sub(since) >= FORGET_AFTER_MS && !self.partners_seen(&shown).iter().any(|w| self.mux_pending.contains(w)) {
                self.missing.remove(&id);
                self.seen_run.remove(&id);
                self.known.forget(&id);
                self.awaiting.remove(&id);
            }
        }
        // 存檔裡不在名單上、收件位址已經換一位接上的列拿掉：一個位址重開後只接回現在這一位
        let replaced: Vec<PartnerId> = self.known.entries().into_iter().filter_map(|e| e.id).filter(|id| !here.contains(id) && self.address_back(id, &here)).collect();
        for id in replaced {
            self.known.forget(&id);
        }
        // 沒有代號的列（目錄存檔還沒讀成）下一輪再記；下一輪就換號的不記進存檔
        for (n, e, id) in &rows {
            let Some(id) = id else { continue };
            if self.just_closed.contains(id) {
                continue;
            }
            let returned = self.missing.remove(id).is_some();
            if self.seen_run.insert(id.clone()) || returned {
                self.retry_at = Some(now + RETURN_SETTLE_MS);
            }
            if !self.identity.is_unreported(id) {
                self.known.touch(id, n, e, now);
            }
        }
        let workers: Vec<_> = self.roster.iter().filter(|w| w.engine == "acp").filter_map(|w| Some((crate::bridge::engines::acp_config::WorkerKey::new(w.worker_id.as_deref()?)?, w.partner_id.clone()?))).collect();
        self.known.note_acp_workers(workers, now);
        let back: Vec<PartnerId> = self.awaiting.keys().filter(|id| self.address_back(id, &here)).cloned().collect();
        for id in back {
            self.awaiting.remove(&id);
        }
        let live: Vec<String> = self.roster.iter().map(|w| w.name.clone()).collect();
        self.known.assign_all(&live);
        self.note_window_facts();
        self.note_seats();
        if let Err(e) = self.known.save_if_dirty(&self.cfg.work_dir.join(super::known::KNOWN_FILE), now) {
            self.log.line(&format!("known-partners.json save failed: {e}"));
        } else if let Some(ops) = &self.partner_ops {
            ops.settle_handover_next(&self.known.entries());
        }
    }

    /// 這一位的收件位址現在有沒有人在名單上（`here`）：同一位在，或同名的另一位接上了
    pub(super) fn address_back(&self, id: &PartnerId, here: &HashSet<PartnerId>) -> bool {
        self.partners_at(None, &self.shown_of(id)).iter().any(|w| here.contains(w))
    }

    /// 這幾位（同一個收件位址對得到的）重開前有在線（認得夥伴的存檔有它的代號），而且收發室這次跑起來還沒看過這個位址。
    /// 位址看過沒有，連同名的別位一起算：位址現在指到卡在確認畫面的新一位時，這次看過又不見的舊一位仍算看過
    pub(super) fn not_seen_since_restart(&self, who: &[PartnerId]) -> bool {
        let seen = self.seen_run.iter().any(|id| self.partners_seen(&self.shown_of(id)).iter().any(|w| who.contains(w)));
        !seen && who.iter().any(|id| self.known.contains(id))
    }

    /// 這幾位夥伴（`who`＝同一個收件位址在目錄裡對得到的，見 [`Core::partners_seen`]）現在名單上沒有，但重開前有在線、而且還在寬限期內：
    /// 等它接回來（信不退回）。目錄查不到代號的位址（`who` 是空的）不等
    pub(super) fn awaiting_return(&self, who: &[PartnerId]) -> bool {
        if who.iter().any(|id| self.mux_pending.contains(id)) {
            return true;
        }
        if who.iter().any(|id| self.mux_exited.contains(id)) {
            return false;
        }
        self.not_seen_since_restart(who) && self.now.saturating_sub(self.started_at) < AWAIT_GRACE_MS
    }

    /// 同名另開過、都不在名單上時不只一位：已經替它留著信的那一位優先，沒有就記在第一位。「先留著」的帳都記在這一位的代號底下
    fn return_holder(&self, who: &[PartnerId]) -> Option<PartnerId> {
        who.iter().find(|w| self.awaiting.contains_key(w)).or_else(|| who.first()).cloned()
    }

    pub(super) fn meant_and_open(&self, m: &Mail) -> Option<PartnerId> {
        let meant = m.meant.as_ref()?;
        let taken = m.to_agent.as_deref().is_some_and(|t| self.partner_at(t).is_some());
        (!taken && self.window(Some(meant)).is_some()).then(|| meant.clone())
    }

    pub(super) fn owner_waits(&self, m: &Mail, who: &[PartnerId]) -> bool {
        let sealed = self.known.archived_ids();
        let since = m.sent_ms.or_else(|| self.await_first.get(&m.id).copied()).unwrap_or(self.now);
        super::super::mail::is_person_mail(m) && who.iter().any(|id| !sealed.contains(id)) && self.now.saturating_sub(since) < AWAIT_GRACE_MS
    }

    pub(super) fn cut_waits(&self, id: &str, who: &[PartnerId]) -> bool {
        let sealed = self.known.archived_ids();
        self.cut_short(id) && who.iter().any(|p| !sealed.contains(p))
    }

    pub(super) fn owner_unreachable(&self, m: &Mail, who: &[PartnerId], shown: &str) -> Option<String> {
        let sealed = self.known.archived_ids();
        if !super::super::mail::is_person_mail(m) || who.iter().all(|id| sealed.contains(id)) {
            return None;
        }
        Some(if self.owner_waits(m, who) {
            format!("「{shown}」沒有開著，先留著的訊息已經滿了（{AWAIT_MAIL_MAX} 則），這一則沒有送到。叫醒它之後請再傳一次。")
        } else {
            format!("「{shown}」{} 小時都沒有開，先留著的這一則沒有送到。叫醒它之後請再傳一次。", AWAIT_GRACE_MS / 3_600_000)
        })
    }

    pub(super) fn hold_for_return(&mut self, who: &[PartnerId], id: &str) -> bool {
        let Some(key) = self.return_holder(who) else {
            return false;
        };
        let shown = self.shown_of(&key);
        let total: usize = self.awaiting.values().map(HashSet::len).sum();
        let n = self.awaiting.entry(key).or_default();
        if !n.contains(id) && (n.len() >= AWAIT_MAIL_MAX || total >= AWAIT_TOTAL_MAX) {
            return false;
        }
        if n.insert(id.into()) {
            if self.await_first.len() >= 400 {
                self.await_first.clear();
            }
            self.await_first.entry(id.into()).or_insert(self.now);
            let why = if self.cut_short(id) {
                "window closed halfway through it, not back yet"
            } else if who.iter().any(|w| self.mux_lost.contains(w)) {
                "terminal service went down, not back yet"
            } else if who.iter().any(|w| self.mux_pending.contains(w)) {
                "window just disappeared (service may be down or it exited), checking"
            } else if self.not_seen_since_restart(who) {
                "window not back yet after restart"
            } else {
                "partner is not open, owner's message"
            };
            self.log.line(&format!("id={id} to={shown}: {why}, kept in inbox (waiting up to {} h)", AWAIT_GRACE_MS / 3_600_000));
        }
        true
    }

    /// 告訴寄件人「先留著」：同一次重開、同一位寄件人對同一位夥伴只說一次；收發室寄的、通知本身都不回
    pub(super) async fn tell_sender_waiting(&mut self, m: &Mail, who: &[PartnerId]) {
        let from_agent = m.from_agent.clone().unwrap_or_default();
        if m.is_system_notice() || m.has_legacy_notice_mark() {
            return;
        }
        let Some(holder) = self.return_holder(who) else { return };
        let told = (SenderKey::new(&m.from_node, &from_agent), holder.clone());
        if !self.awaiting_told.insert(told.clone()) {
            return;
        }
        let (lost, cut) = (who.iter().any(|id| self.mux_lost.contains(id)), self.cut_short(&m.id));
        if who.iter().any(|id| self.mux_pending.contains(id)) && !lost {
            self.awaiting_told.remove(&told);
            return;
        }
        if !lost && self.now.saturating_sub(self.started_at) < TELL_SETTLE_MS {
            // 剛開好：還不知道它是不是自己結束了。信先留著，下一輪拉信再決定說「先留著」還是退回
            self.awaiting_told.remove(&told);
            return;
        }
        let target = self.shown_of(&holder);
        let text = if lost {
            crate::i18n::text("zh-Hant", "mail.held_lost", &[("name", &target), ("hours", &(AWAIT_GRACE_MS / 3_600_000).to_string())])
        } else if cut {
            crate::i18n::text("zh-Hant", "mail.held_cut", &[("name", &target), ("hours", &(AWAIT_GRACE_MS / 3_600_000).to_string())])
        } else {
            format!("「{target}」在收發室重開前有在線，還沒接回來；信已收到、先留著，接回來後會送出（最多等 {} 小時，不用重寄；送到時會註明原本幾點收到）。", AWAIT_GRACE_MS / 3_600_000)
        };
        let o = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent };
        self.send_back(&o, &text, None, Some(false)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _3681_有終端服務的建置都有視窗探測_不只電腦版() {
        assert_eq!(window_probe_when(true).is_some(), cfg!(term_host));
        assert!(window_probe_when(false).is_none());
        assert!(Core::default_window_probe().is_none(), "測試裡預設不探測真的程序");
    }
}
