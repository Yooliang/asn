//! Core：待處理信件與群組補送的存檔（讀、寫、還原、移除）。
use super::*;

impl Core {
    pub(super) fn room_redo_file(&self) -> PathBuf {
        self.cfg.work_dir.join("rooms-redo.json")
    }

    /// 補轉交清單跟游標一起存檔：補完之前再重開，已處理過的點名才不會重複（#845）
    pub(super) fn load_room_redo(&self) -> HashMap<String, (u64, HashSet<String>)> {
        let Ok(text) = std::fs::read_to_string(self.room_redo_file()) else { return HashMap::new() };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { return HashMap::new() };
        let Some(o) = v.as_object() else { return HashMap::new() };
        o.iter()
            .filter_map(|(k, e)| {
                let hi = json_u64(e.get("hi"));
                let ids: HashSet<String> = e.get("ids")?.as_array()?.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                Some((k.clone(), (hi, ids)))
            })
            .collect()
    }

    pub(super) fn save_room_redo(&self) {
        let f = self.room_redo_file();
        if self.room_redo.is_empty() {
            let _ = std::fs::remove_file(&f);
            return;
        }
        let m: serde_json::Map<String, Value> = self.room_redo.iter().map(|(k, (hi, ids))| { let mut v: Vec<&String> = ids.iter().collect(); v.sort(); (k.clone(), json!({"hi": hi, "ids": v})) }).collect();
        if let Err(e) = crate::settings::atomic::write(&f, Value::Object(m).to_string().as_bytes(), crate::settings::atomic::STATE) {
            self.log.line(&format!("rooms redo save failed: {e}"));
        }
    }

    pub(super) fn pending_file(&self) -> PathBuf {
        self.cfg.work_dir.join("pending.json")
    }

    pub(super) fn restore(&mut self) {
        let st = pending::load_state(&self.pending_file(), self.now, self.cfg.late_keep_ms);
        if let Some(e) = &st.error {
            self.log.line(&format!("pending.json unreadable, ignored: {e}"));
        }
        let saved = pending::read_saved(&self.pending_file());
        self.timers = pending::load_tasks(&saved, "timers");
        self.background = pending::load_tasks(&saved, "background");
        self.respond_load(&saved);
        self.talks_load(&saved);
        let n = st.pending.iter().filter(|p| p.state == State::Notified).count();
        if !st.pending.is_empty() || !st.last.is_empty() || st.dropped > 0 {
            self.log.line(&format!("pending restored: {} (waiting {}, notified {}), lastRequester {}, expired/invalid dropped {}", st.pending.len(), st.pending.len() - n, n, st.last.len(), st.dropped));
        }
        // 重開前交給內建通道、還沒結束的信：工作者的佇列已經沒了。放掉紀錄，信還在信箱，重新拉到時處理（#828）
        let (back, keep): (Vec<Pending>, Vec<Pending>) = st.pending.into_iter().partition(|p| p.channel && p.room.is_none() && p.state != State::Done);
        if !back.is_empty() {
            self.log.line(&format!("channel mail unfinished before restart: {} (will be pulled again)", back.len()));
        }
        self.channel_back = back.into_iter().map(|p| p.id.into()).collect();
        let (rback, mut keep): (Vec<Pending>, Vec<Pending>) = keep.into_iter().partition(|p| (p.channel || p.state == State::Forwarding) && !p.replied && p.state != State::Done && p.room.as_ref().is_some_and(|r| !r.member.is_empty()));
        self.room_redo = self.load_room_redo();
        let (mut again, mut gave_up): (Vec<Pending>, Vec<Pending>) = (vec![], vec![]);
        for p in rback {
            let Some(r) = p.room.clone().filter(|_| p.channel) else {
                match forward_gate::read_applied(&self.cfg.work_dir, &p.id) {
                    Some(_) => keep.push(Pending { state: State::Waiting, ..p }),
                    None => again.push(p),
                }
                continue;
            };
            if channel_turns::resent(&self.cfg.work_dir, &p.id) {
                self.log.line(&format!("room={} #{} channel turn unfinished after one resend: giving up", r.id, r.seq));
                if let Some(e) = self.room_redo.get_mut(&Cursors::key(&r.id, &r.member)) {
                    e.1.remove(&p.id);
                }
                gave_up.push(p);
                continue;
            }
            if let Err(e) = channel_turns::mark_resent(&self.cfg.work_dir, &p.id) {
                self.log.line(&format!("room={} #{} cannot record the resend: {e}", r.id, r.seq));
            }
            again.push(p);
        }
        self.rewind_rooms(&again);
        channel_turns::prune(&self.cfg.work_dir);
        self.pending = keep.into_iter().filter(|p| !(p.state == State::Forwarding && self.typed_book.stage(&p.id).is_some())).collect();
        self.room_gave_up = gave_up.iter().map(|p| p.id.clone()).collect();
        let redone = |p: &Pending| self.channel_back.contains(&p.id) || again.iter().chain(&gave_up).any(|q| q.id == p.id);
        self.background.retain(|(_, p)| !redone(p));
        self.background_left = self.background.iter().rev().map(|(k, _)| k.clone()).collect();
        self.pending.extend(gave_up);
        self.last_requester = st.last;
        self.told_only = st.told.into_iter().map(|(id, to, from, at)| (MailId::from(id.as_str()), (to, from.map(|(from_node, from_agent)| Origin { id, from_node, from_agent }), at))).collect();
        self.respond_note_left();
        self.restore_ack_retry(st.ack_retry);
        if st.quota_until > self.now && st.quota_until <= self.now + 8 * 86_400_000 {
            self.quota_until = st.quota_until;
            self.quota_ep = Some(QuotaEpisode { auth: st.quota_auth, ..Default::default() });
            if st.quota_auth {
                self.hold_auth = true;
                self.hold_since = self.now;
                self.held_auth = st.held_auth.iter().map(MailId::from).collect();
            }
            let first = if st.quota_auth { AUTH_FIRST_PROBE_MS } else { QUOTA_RETRY_MS };
            self.next_probe_at = (self.now + first).min(st.quota_until);
            self.log.line(&format!("quota hold restored: until {}", super::mail::taipei_hm(st.quota_until)));
        }
        if !self.room_redo.is_empty() {
            self.persist(); // 退回去的群組點名從存檔拿掉：補轉交之前再重開，不會被當成「已重送過」而放棄
        }
    }

    /// 待回信紀錄對上收件夥伴：還沒有代號的照目前名單補上；有代號的，收件名換成那位現在的名字（改名後新名回信才對得上）。
    /// 轉交中的不改名：它幾秒內就會確認或失敗，轉交核對（hook）記的是當時的名字
    pub(in crate::bridge) fn follow_pending_targets(&mut self) {
        for i in 0..self.pending.len() {
            match self.pending[i].target_id.clone() {
                None => {
                    // 只有收件名的紀錄（舊版存檔、群組點名）：名單上恰好一位叫這個名字才補代號。
                    // 同名好幾位時不知道是哪一位，不綁（不取名單排第一的那位），留著沒代號，等只剩一位時再補
                    let at = self.partners_at(None, &self.pending[i].target);
                    match at.as_slice() {
                        [one] => self.pending[i].target_id = Some(one.clone()),
                        [] => {}
                        many => {
                            if self.unbound_told.len() > 2000 {
                                self.unbound_told.clear();
                            }
                            if self.unbound_told.insert(self.pending[i].id.clone().into()) {
                                self.log.line(&format!("pending id={}: {} windows share the target name, not bound to any of them", self.pending[i].id, many.len()));
                            }
                        }
                    }
                }
                Some(id) if self.pending[i].state != State::Forwarding => {
                    if let Some(current) = self.roster.iter().find(|w| w.partner_id.as_ref() == Some(&id)).map(|w| w.name.clone()) {
                        self.pending[i].target = current;
                        if let Err(e) = super::marks::follow_delivered(&self.cfg.work_dir, &self.pending[i]) {
                            self.log.line(&format!("id={} delivery record not updated: {e}", self.pending[i].id));
                        }
                    }
                }
                Some(_) => {}
            }
        }
    }

    pub(super) fn persist(&mut self) {
        self.follow_pending_targets();
        let mut snap = pending::snapshot(&self.pending, &self.last_requester);
        if self.quota_until > 0 {
            snap["quotaUntil"] = json!(self.quota_until); // 額度重置時間：重啟後還沒到就繼續扣住，不白撞一次額度
            if self.hold_auth {
                snap["quotaAuth"] = json!(true); // 扣住的原因是登入失效：重開後通知與延遲抬頭才不會寫成額度用完
                let ids: Vec<&String> = self.pending.iter().filter(|p| p.state == State::Held && self.held_auth.contains(&p.id)).map(|p| &p.id).collect();
                snap["heldAuth"] = json!(ids);
            }
        }
        self.respond_save(&mut snap);
        self.talks_save(&mut snap);
        for (field, tasks) in [("timers", &self.timers), ("background", &self.background)] {
            if !tasks.is_empty() {
                snap[field] = tasks.iter().map(|(t, p)| json!({ "task": t, "mail": pending::to_record(p) })).collect();
            }
        }
        if !self.told_only.is_empty() {
            let told: BTreeMap<&str, Value> = self.told_only.iter().map(|(id, (to, o, at))| (id.as_str(), json!({ "at": at, "to": to, "from_node": o.as_ref().map(|o| &o.from_node), "from_agent": o.as_ref().map(|o| &o.from_agent) }))).collect();
            snap["toldOnly"] = json!(told);
        }
        if !self.ack_retry.is_empty() {
            snap["ackRetry"] = json!(self.ack_retry);
        }
        let text = snap.to_string();
        if text == self.last_saved {
            return;
        }
        match crate::settings::atomic::write(&self.pending_file(), snap.to_string().as_bytes(), crate::settings::atomic::QUEUE) {
            Ok(_) => {
                self.last_saved = text;
                self.persist_failed = false;
            }
            Err(e) => {
                if !self.persist_failed {
                    self.persist_failed = true;
                    self.log.line(&format!("pending.json save failed: {e}"));
                }
            }
        }
    }

    // ---- 小工具 ----
    pub(super) fn idx(&self, id: &str) -> Option<usize> {
        self.pending.iter().position(|p| p.id == id)
    }

    pub(super) fn remove(&mut self, id: &str) {
        self.keep_past(id);
        self.pending.retain(|p| p.id != id);
        self.rotate.short.forget(id);
        self.held_items.remove(id);
        self.fwd_items.remove(id);
        self.fwd_rooms.remove(id);
        self.room_trig.remove(id);
        self.bounce_notices.remove(id);
        if self.exact_ids.remove(id).is_some() {
            self.parser.forget(id);   // 逾時等沒走到 Sent 的結束方式：內文檔與核對紀錄也一起清
            self.write_inflight();
            self.prune_forward_files();
        }
        self.persist();
    }
}
