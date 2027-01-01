use super::dup::{RoomDup, ROOM_DUP_CLOSED, ROOM_DUP_GAVE_UP};
use super::frame_text::Said;
use super::*;

pub(crate) const ROOM_PAGE: usize = 100;
pub(crate) const ROOM_PAGES: usize = 20;
const NEW_ROOM_MS: u64 = 24 * 60 * 60 * 1000;

pub(crate) fn first_cursor(room: &Value, mine: &Value, now: u64) -> u64 {
    let read = json_u64(mine.get("read_seq"));
    if read > 0 {
        return read;
    }
    let born = room.get("created_at").and_then(Value::as_str).and_then(crate::quota_readers::parse_iso_flex).and_then(|t| u64::try_from(t).ok());
    if born.is_some_and(|t| t + NEW_ROOM_MS > now) {
        return 0;
    }
    json_u64(room.get("last_seq"))
}

impl Core {
    pub(super) fn save_cursor(&mut self, key: &str, v: u64) {
        if let Err(e) = self.cursors.set(key, v) {
            if !self.cursor_warned {
                self.cursor_warned = true;
                self.log.line(&format!("rooms cursor save failed: {e}"));
            }
        }
    }

    pub(super) async fn list_rooms(&self) -> Result<Value, String> {
        self.relay.api("room_list&brief=1", None).await.map_err(|e| format!("room_list failed: {e}"))
    }

    pub async fn pull_rooms(&mut self, now: u64) {
        self.now = now;
        self.rooms_behind = true;
        match self.list_rooms().await {
            Ok(list) => {
                if self.ledger_follow(&list).await {
                    self.pull_pairs(&list).await;
                }
                self.pull_groups(&list, now).await;
            }
            Err(e) => self.log.line(&e),
        }
    }

    pub(super) async fn pull_groups(&mut self, list: &Value, now: u64) {
        self.rooms_behind = false;
        for id in self.room_gave_up.clone() {
            let Some(who) = self.idx(&id).map(|i| self.pending[i].target.clone()) else { continue };
            self.on_fail(&id, &crate::bridge::engines::acp_worker::half_done(&who, CHANNEL_GIVE_UP)).await;
        }
        self.room_gave_up.clear();
        let list = list.get("rooms").and_then(Value::as_array).cloned().unwrap_or_default();
        self.ledger_groups(&list).await;
        for room in list {
            self.settle_seats(&room);
            if self.pull_group(&room).await {
                continue;
            }
            let Some(room_id) = room.get("id").and_then(Value::as_str).map(String::from) else { continue };
            let last_seq = json_u64(room.get("last_seq"));
            for mine in room.get("mine").and_then(Value::as_array).cloned().unwrap_or_default() {
                let Some(member) = mine.get("member").and_then(Value::as_str).map(String::from) else { continue };
                let ck = Cursors::key(&room_id, &member);
                let mut cur = match self.cursors.get(&ck) {
                    Some(c) => c,
                    None if !self.roster_ok => {
                        self.rooms_behind = true;
                        continue;
                    }
                    None => {
                        let c = first_cursor(&room, &mine, now);
                        self.save_cursor(&ck, c);
                        c
                    }
                };
                let window = rooms::member_window(&member);
                let as_agent = if window.is_empty() { String::new() } else { format!("&as_agent={}", crate::relay::encode_component(&window)) };
                for page in 1..=ROOM_PAGES {
                    if last_seq <= cur {
                        break;
                    }
                    let res = match self.api_with_tips(&format!("room_read&room={}{as_agent}&since={cur}&limit={ROOM_PAGE}&brief=1", crate::relay::encode_component(&room_id))).await {
                        Ok(r) => r,
                        Err(e) => {
                            self.log.line(&format!("room_read failed room={room_id} member={member}: {e}"));
                            self.rooms_behind = true;
                            break;
                        }
                    };
                    let mut msgs: Vec<Value> = res.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
                    msgs.sort_by_key(|m| json_u64(m.get("seq")));
                    let mut done = true;
                    for msg in &msgs {
                        let seq = json_u64(msg.get("seq"));
                        if seq <= cur {
                            continue;
                        }
                        let skip = self.room_redo.get(&ck).is_some_and(|(hi, ids)| seq <= *hi && !ids.contains(&self.seats.mail_id(&room_id, seq, &member)));
                        if msg.get("for_me").and_then(Value::as_bool) == Some(true) && !skip && !self.handle_room_msg(&room, &member, msg).await {
                            self.room_dup_queue(&room_id, &member, seq, &msgs);
                            done = false;
                            self.rooms_behind = true;
                            break;
                        }
                        self.room_dup_passed(&room_id, seq, &member);
                        cur = seq;
                        self.save_cursor(&ck, cur);
                    }
                    if self.room_redo.get(&ck).is_some_and(|(hi, _)| cur >= *hi) {
                        self.room_redo.remove(&ck);
                        self.save_room_redo();
                    }
                    if !done {
                        break;
                    }
                    if msgs.len() < ROOM_PAGE {
                        let tail = json_u64(res.get("last_seq"));
                        if tail > cur {
                            self.save_cursor(&ck, tail);
                        }
                        break;
                    }
                    self.rooms_behind |= page == ROOM_PAGES && last_seq > cur;
                }
            }
        }
    }

    /// 轉交一則群組訊息。true＝處理完（可推進游標）；false＝先留著，下次再來
    pub(super) async fn handle_room_msg(&mut self, room: &Value, member: &str, msg: &Value) -> bool {
        if !self.roster_ok {
            return false;
        }
        // Jev 分數低於門檻的人暫不通知（#230）：略過這則，游標照常前進
        if rooms::wake_hold(msg) {
            self.log.line(&format!("room={} #{} member={member}: skipped (Jev score below threshold)", room.get("id").and_then(Value::as_str).unwrap_or(""), json_u64(msg.get("seq"))));
            return true;
        }
        // 收發室 worker 額度還沒重置：群組訊息不即時通知，先扣住（存檔，游標照常前進），重置後再轉交
        if self.quota_active(self.now) {
            let w = self.member_target("room", member);
            let target = if w.is_empty() { self.unaddressed_window().unwrap_or_default() } else { w };
            if target.is_empty() || self.via_worker(self.partner_at(&target).as_ref()) {
                return self.quota_hold_room(room, member, msg).await;
            }
        }
        // 順位延遲（#230）：同時被叫醒多位時，第 N 順位先排隊 (N-1) × 間隔；排隊（已存檔）就算處理完，游標照常前進
        if let Some(w) = rooms::wake_of(msg) {
            let delay = rooms::stagger_delay_ms(&w, self.cfg.room_stagger_ms);
            if delay > 0 {
                return self.hold_room_msg(room, member, msg, w, delay).await;
            }
        }
        let w = self.member_target("room", member);
        let target = if w.is_empty() { self.unaddressed_window().unwrap_or_default() } else { w };
        let to = self.partner_at(&target);
        if !target.is_empty() && self.via_worker(to.as_ref()) && !self.is_respond(to.as_ref()) && self.fwd_busy(&format!("room #{}", json_u64(msg.get("seq")))) {
            return false;
        }
        if self.respond_paused(to.as_ref()) {
            return false;
        }
        self.deliver_room_msg(room, member, msg, 0, &rooms::Late::default()).await
    }

    pub(super) async fn hold_room_msg(&mut self, room: &Value, member: &str, msg: &Value, wake: rooms::Wake, delay_ms: u64) -> bool {
        let room_id = room.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let seq = json_u64(msg.get("seq"));
        let id = self.seats.mail_id(&room_id, seq, member);
        if self.idx(&id).is_some() || self.held.contains(&room_id, seq, member) {
            return true;
        }
        if !self.take_letter(&id).await {
            return false;
        }
        let h = Held { room_id: room_id.clone(), room_name: room.get("name").and_then(Value::as_str).unwrap_or("").to_string(), member: member.to_string(), seq, due: self.now + delay_ms, delay_ms, wake: wake.clone(), fails: 0, held_at: 0 };
        match self.held.add(h) {
            Ok(_) => {
                self.log.line(&format!("room={room_id} #{seq} member={member} rank {}/{}: held {}s before handing", wake.rank, wake.total, delay_ms / 1000));
                true
            }
            Err(e) => {
                self.log.line(&format!("rooms held save failed: {e} (cursor not advanced)"));
                false
            }
        }
    }

    pub(super) fn drop_held(&mut self, h: &Held, why: &str) {
        self.log.line(&format!("room={} #{} member={}: held entry dropped ({why})", h.room_id, h.seq, h.member));
        self.dup_held.remove(&self.seats.mail_id(&h.room_id, h.seq, &h.member));
        if let Err(e) = self.held.remove(&h.room_id, h.seq, &h.member) {
            self.log.line(&format!("rooms held save failed: {e}"));
        }
    }

    /// 到期的順位訊息：重讀群組（自該則之後），把延遲期間新到的訊息附上再轉交。轉交成功才移除；失敗退避 30 秒再試，連續 120 次放棄
    pub async fn release_held(&mut self, now: u64) {
        self.now = now;
        // 收發室 worker 額度扣住中：經過 worker 的項目先不轉交（額度扣住的由 quota_probe 一次一則試送）；
        // 其他引擎（Gemini、Codex 等）的視窗不經 worker，順位延遲到時間照常轉交
        let hold = self.quota_until > 0;
        // 額度扣住過的群組訊息（held_at > 0）恢復後馬上轉交，不看原本的到期時間；轉交失敗過（fails > 0）的照退避時間（due）再試
        let due: Vec<Held> = self.held.items().iter().filter(|h| (h.due <= now || (h.held_at > 0 && h.fails == 0)) && (!hold || (h.held_at == 0 && !self.room_item_via_worker(h)))).cloned().collect();
        let mut expired: Vec<Held> = vec![];
        for h in due {
            // 收發室 worker 一輪只交一封：這一輪還沒結束，經過 worker 的先不轉交（不算失敗，下一輪結束後的 tick 再來）
            if self.room_item_via_worker(&h) && self.fwd_busy(&format!("held room #{}", h.seq)) {
                continue;
            }
            self.release_held_item(&h, now, &mut expired).await;
        }
        if !expired.is_empty() {
            self.quota_room_summary(&expired);
        }
    }

    async fn read_since(&mut self, h: &Held, since: u64, limit: usize) -> Result<(Vec<Value>, u64), String> {
        let window = rooms::member_window(&h.member);
        let as_agent = if window.is_empty() { String::new() } else { format!("&as_agent={}", crate::relay::encode_component(&window)) };
        let r = self.api_with_tips(&format!("room_read&room={}{as_agent}&since={since}&limit={limit}&brief=1", crate::relay::encode_component(&h.room_id))).await?;
        let mut msgs: Vec<Value> = r.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        msgs.sort_by_key(|m| json_u64(m.get("seq")));
        Ok((msgs, json_u64(r.get("last_seq"))))
    }

    async fn read_held(&mut self, h: &Held) -> Result<(Option<Value>, rooms::Late), String> {
        let (mut msgs, last) = self.read_since(h, h.seq.saturating_sub(1), ROOM_PAGE).await?;
        let (full, got) = (msgs.len() >= ROOM_PAGE, msgs.last().map_or(h.seq, |m| json_u64(m.get("seq"))));
        let orig = msgs.iter().find(|m| json_u64(m.get("seq")) == h.seq).cloned();
        let mut unread = 0;
        if orig.is_some() && full && last > got {
            let since = got.max(last.saturating_sub(ROOM_PAGE as u64));
            let (tail, _) = self.read_since(h, since, ROOM_PAGE * 2).await?;
            if since > got {
                unread = since - h.seq;
                msgs.clear();
            }
            msgs.extend(tail);
        }
        msgs.retain(|m| json_u64(m.get("seq")) > h.seq && m.get("from").and_then(Value::as_str) != Some(h.member.as_str()));
        Ok((orig, rooms::Late { msgs, unread }))
    }

    pub(super) async fn release_held_item(&mut self, h: &Held, now: u64, expired: &mut Vec<Held>) -> RelOutcome {
        if self.idx(&self.seats.mail_id(&h.room_id, h.seq, &h.member)).is_some() {
            self.drop_held(h, "already handed");
            return RelOutcome::Gone;
        }
        // 額度扣住超過保留期：不轉交，恢復時改發一則摘要
        if h.held_at > 0 && now.saturating_sub(h.held_at) > self.cfg.late_keep_ms {
            self.drop_held(h, "quota hold over keep time: summarized");
            expired.push(h.clone());
            return RelOutcome::Gone;
        }
        if !self.roster_ok || self.room_dup_waiting(&h.room_id, h.seq, &h.member) {
            return RelOutcome::Gone;
        }
        let mut delivered = false;
        match self.read_held(h).await {
            Err(e) => self.log.line(&format!("held room_read failed room={} #{}: {e}", h.room_id, h.seq)),
            Ok((orig, late_msgs)) => {
                let Some(mut orig) = orig else {
                    self.drop_held(h, "message no longer readable");
                    return RelOutcome::Gone;
                };
                orig["wake"] = json!({ "rank": h.wake.rank, "total": h.wake.total, "before": h.wake.before });
                let room = json!({ "id": h.room_id, "name": h.room_name });
                self.late_from = (h.held_at > 0).then_some(h.held_at);
                delivered = self.deliver_room_msg(&room, &h.member, &orig, h.delay_ms.max(1), &late_msgs).await;
                self.late_from = None;
            }
        }
        if !delivered && self.room_dup_waiting(&h.room_id, h.seq, &h.member) {
            return RelOutcome::Gone;
        }
        if delivered {
            if let Err(e) = self.held.remove(&h.room_id, h.seq, &h.member) {
                self.log.line(&format!("rooms held save failed: {e}"));
            }
        } else if h.fails + 1 >= 120 && !self.awaiting_return(&self.partners_seen(&self.member_target("held", &h.member))) {
            self.drop_held(h, "gave up after repeated failures");
            if h.held_at > 0 {
                expired.push(h.clone());
            }
        } else if let Err(e) = self.held.defer(&h.room_id, h.seq, &h.member, now + rooms::HELD_RETRY_MS) {
            self.log.line(&format!("rooms held save failed: {e}"));
        }
        if delivered { RelOutcome::Delivered } else { RelOutcome::Failed }
    }

    pub(super) async fn deliver_room_msg(&mut self, room: &Value, member: &str, msg: &Value, waited_ms: u64, late_msgs: &rooms::Late) -> bool {
        let room_id = room.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let room_name = rooms::group_label(room.get("name").and_then(Value::as_str).unwrap_or(""));
        let seq = json_u64(msg.get("seq"));
        let late = self.late_from.take();
        let window = self.member_target(&format!("room:{seq}"), member);
        let mut note = String::new();
        let mut closed_while_held = false;
        let target;
        let to;
        if window.is_empty() {
            let Some(w) = self.unaddressed_window() else {
                let key = format!("room:{room_id}:{seq}:{member}");
                if self.unrouted.insert(key) {
                    self.log.line(&format!("room={room_id} #{seq} member has no window and no configured window online: kept (cursor not advanced)"));
                }
                return false;
            };
            note = unaddressed_window_note(&w);
            to = self.partner_at(&w);
            target = w;
        } else {
            let called = self.partner_at(&window);
            to = self.seat_window(&room_id, member).or_else(|| called.clone());
            if to.is_none() {
                let offline = self.partners_seen(&window);
                if self.awaiting_return(&offline) {
                    if self.unrouted.insert(format!("room-wait:{room_id}:{seq}:{member}")) {
                        self.log.line(&format!("room={room_id} #{seq} window {window} not back yet after restart: kept (cursor not advanced)"));
                    }
                    return false;
                }
                self.log.line(&format!("room={room_id} #{seq} window {window} not forwardable: skipped{}", self.unreachable_note(&offline)));
                if self.dup_held.remove(&self.seats.mail_id(&room_id, seq, member)).is_none() {
                    return true;
                }
                closed_while_held = true;
            }
            target = to.as_ref().filter(|at| called.as_ref() != Some(at)).map_or(window, |at| self.shown_of(at));
        }
        let id = self.seats.mail_id(&room_id, seq, member);
        if self.idx(&id).is_some() {
            return true;
        }
        let mut p = Pending::new(&id, "", "", &target, self.now, false);
        let backend_window = self.canonical_target(&format!("room:{seq}"), &rooms::member_window(member));
        let room_ref = RoomRef { id: room_id.clone(), seq, window: backend_window, member: member.to_string() };
        p.room = Some(room_ref.clone());
        p.target_id = to.clone();
        let named = self.partners_at(None, &target);
        let raw_body = msg.get("body").and_then(Value::as_str).unwrap_or("");
        let gate = match to.as_ref() {
            Some(at) => self.room_dup_gate(&room_ref, raw_body, at, &named).await,
            None => RoomDup::Deliver,
        };
        let lost = match gate {
            RoomDup::Hold => return false,
            RoomDup::GiveUp => Some(ROOM_DUP_GAVE_UP),
            RoomDup::Deliver => closed_while_held.then_some(ROOM_DUP_CLOSED),
        };
        if !self.take_letter(&id).await {
            return false;
        }
        if let Some(why) = lost {
            self.pending.push(p);
            self.note_if_notice(&id, raw_body, false);
            self.on_fail(&id, why).await;
            return true;
        }
        self.room_trig.insert(id.clone().into(), RoomTrig { name: room_name.clone(), from: msg.get("from").and_then(Value::as_str).unwrap_or("").to_string() });
        self.pending.push(p);
        self.persist();
        // 視窗是系統管理員身分開的、worker 轉不進去：群組貼一則說明（沿用群組失敗通知的冷卻），這則算處理完
        if self.via_worker(to.as_ref()) && !self.is_respond(to.as_ref()) && self.is_elevated(to.as_ref()) {
            self.log.line(&format!("room={room_id} #{seq} to={target}: window is elevated (higher integrity than ASN), not handed to the worker"));
            self.note_if_notice(&id, msg.get("body").and_then(Value::as_str).unwrap_or(""), false);
            self.on_fail(&id, ELEVATED_WHY).await;
            return true;
        }
        let prev = self.room_context(&room_id, member, seq).await;
        let pre_engine = if self.is_respond(to.as_ref()) { "respond".to_string() } else { self.engine_of(to.as_ref()) };
        let has_plugin = self.window_has_plugin(to.as_ref());
        let section = self.tips_section(msg.get("tips"), &pre_engine, has_plugin);
        let bare = section.as_ref().and(msg.get("tips")).map(|tips| {
            let mut m = msg.clone();
            m["body"] = json!(self.tip_texts.shown_body(raw_body, tips));
            m
        });
        let msg_shown = bare.as_ref().unwrap_or(msg);
        let body = rooms::room_body(msg_shown, self.cfg.attach_cmd.as_deref());
        let mut head = rooms::room_text_tips(&room_name, &room_id, msg_shown, self.cfg.attach_cmd.as_deref(), self.cfg.room_cmd.as_deref(), waited_ms, &pre_engine, has_plugin, section.as_deref());
        head.truncate(head.len() - body.len());
        if let Some(t) = to.as_ref() {
            if let Some(line) = self.status_nudge_note(t, false).await {
                note = if note.is_empty() { line.to_string() } else { format!("{note}\n{line}") };
            }
        }
        let shown = self.reads_frame(to.as_ref()).then(|| {
            let notes = late.map(|t| mail::hold_late_line(t, self.hold_auth)).into_iter().chain([note.clone()]).collect();
            self.room_frame(&room_name, &room_id, msg_shown, waited_ms, Said { id: &id, sender: msg.get("from").and_then(Value::as_str).unwrap_or("").to_string(), to: to.as_ref(), engine: &pre_engine, plugin: has_plugin, tips: msg.get("tips"), notes })
        });
        let (head, body) = match (&shown, late) {
            (Some(s), _) => (s.text.clone(), format!("{body}\n{}", mail::frame::BODY_END)),
            (None, Some(t)) => (Self::with_late_line(head, t, self.hold_auth), body),
            (None, None) => (head, body),
        };
        let rest = format!(
            "{}{}\n{}",
            body,
            if note.is_empty() || shown.is_some() { String::new() } else { format!("\n{note}") },
            {
                let late = late_msgs.text(waited_ms);
                let ctx = rooms::context_text(&room_id, &prev, self.cfg.room_cmd.as_deref());
                if late.is_empty() { ctx } else { format!("{ctx}\n{late}") }
            }
        );
        let text = self.sealed(format!("{head}{rest}"), to.as_ref());
        let sent = match to.as_ref() {
            Some(at) => self.deliver_known(&id, at, &named, false, &text),
            None => self.deliver(&id, &target, &text),
        };
        match sent {
            Ok(_) => {
                self.note_rules_given(to.as_ref(), shown);
                self.log.line(&format!("handed room={room_id} #{seq} member={member} to={target}"));
                self.note_if_notice(&id, msg.get("body").and_then(Value::as_str).unwrap_or(""), false);
                self.up_remember(&id, &text, &room_name, msg.get("from").and_then(Value::as_str).unwrap_or(""));
                if !self.is_respond(to.as_ref()) && self.via_worker(to.as_ref()) {
                    self.fwd_rooms.insert(id.clone().into(), RoomFwd { room_id: room_id.clone(), room_name: room_name.clone(), member: member.to_string(), seq, received_at: late.unwrap_or(self.now) });
                    self.rotate.short.note(&id, head, rest);
                }
                let names: Vec<String> = attach::normalize(msg.get("attachments")).iter().map(|a| a.name.clone()).collect();
                let from = rooms::from_text(msg);
                self.corr_note(to.as_ref(), Dir::Received, &format!("群組 {room_name} {from}"), &target, &id, msg.get("body").and_then(Value::as_str).unwrap_or(""), &names);
                if self.is_respond(to.as_ref()) {
                    self.on_sent(&id).await; // 交給自己的 worker＝已轉交，開始等回覆
                }
                true
            }
            Err(e) => {
                self.remove(&id);
                self.log.line(&format!("cannot hand room={room_id} #{seq}: {e} (cursor not advanced)"));
                self.room_worker_down(to.as_ref(), &room_ref, &DisplayName::new(&target)).await;
                false
            }
        }
    }

    pub(super) async fn room_context(&self, room_id: &str, member: &str, seq: u64) -> Vec<Value> {
        let n = rooms::CONTEXT_COUNT as u64;
        if let Some(near) = self.ledger_context(room_id, member, seq, n).await {
            return near;
        }
        let window = rooms::member_window(member);
        let as_agent = if window.is_empty() { String::new() } else { format!("&as_agent={}", crate::relay::encode_component(&window)) };
        let since = seq.saturating_sub(1 + n);
        match self.relay.api(&format!("room_read&room={}{as_agent}&since={since}&limit={n}&brief=1", crate::relay::encode_component(room_id)), None).await {
            Ok(res) => {
                let mut v: Vec<Value> = res.get("messages").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|m| json_u64(m.get("seq")) > since && json_u64(m.get("seq")) < seq).collect();
                v.sort_by_key(|m| json_u64(m.get("seq")));
                let skip = v.len().saturating_sub(n as usize);
                v.split_off(skip)
            }
            Err(e) => {
                self.log.line(&format!("room context failed room={room_id} #{seq}: {e}"));
                vec![]
            }
        }
    }

    /// 回覆貼回群組（429 只記 log，不重試）
    pub(super) async fn post_room(&self, r: &RoomRef, body: &str) -> bool {
        self.post_room_why(r, body).await.is_ok()
    }

    pub(super) async fn post_room_why(&self, r: &RoomRef, body: &str) -> Result<(), String> {
        let res = self.relay.api("room_post", Some(room_post_body(r, body, &crate::relay::new_client_id()))).await;
        self.room_posted(r, res)
    }

    pub(super) async fn post_room_as(&self, r: &RoomRef, body: &str, client_id: &str) -> Result<(), String> {
        let res = self.relay.post_room_tell_unsent(room_post_body(r, body, client_id)).await;
        self.room_posted(r, res)
    }

    fn room_posted(&self, r: &RoomRef, res: Result<Value, String>) -> Result<(), String> {
        match res {
            Ok(_) => Ok(()),
            Err(e) => {
                if e.contains("HTTP 429") {
                    self.log.line(&format!("room_post rate-limited room={} (dropped, no retry)", r.id));
                } else {
                    self.log.line(&format!("room_post failed room={}: {e}", r.id));
                }
                Err(e)
            }
        }
    }
}

fn room_post_body(r: &RoomRef, body: &str, client_id: &str) -> Value {
    let mut b = json!({ "room": r.id, "body": body, "client_id": client_id });
    if !r.window.is_empty() {
        b["from_agent"] = json!(r.window);
    }
    b
}
