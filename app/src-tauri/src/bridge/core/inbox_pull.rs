use super::*;
use crate::link_asks::Ask;
use crate::poll_pace::PollWatch;
use std::time::Duration;
use tokio::time::Instant;

#[derive(Clone, Copy, PartialEq)]
enum Scope {
    Full,
    ButOps,
    Mail,
}

const OPS: [Ask; 2] = [Ask::Launch, Ask::Partner];

impl Core {
    pub async fn pull(&mut self, why: &str, now: u64) {
        self.pull_scoped(why, now, Scope::Full).await;
    }

    pub async fn pull_but_ops(&mut self, why: &str, now: u64) {
        self.pull_scoped(why, now, Scope::ButOps).await;
    }

    pub async fn pull_mail(&mut self, why: &str, now: u64) {
        self.pull_scoped(why, now, Scope::Mail).await;
    }

    pub async fn pull_unpushed(&mut self, now: u64) {
        self.pull_ops(now).await;
        if self.rooms_unrung() {
            self.pull_rooms(now).await;
        }
    }

    fn rooms_unrung(&self) -> bool {
        self.rooms_behind || !self.rooms_bell.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) fn unpushed_at(&self, polls: &PollWatch, plain: Duration, asked: Instant, pulled: Instant) -> Instant {
        let at = polls.next(&OPS, plain, asked);
        if at > asked + plain && self.ops_settled() && !self.rooms_unrung() { at } else { asked.max(pulled) + plain }
    }

    fn ops_settled(&self) -> bool {
        self.ops_none && self.launcher.as_ref().is_none_or(|l| l.all_sent()) && self.partner_ops.as_ref().is_none_or(|p| p.all_sent())
    }

    pub(crate) fn ops_wait(&self, polls: &PollWatch, asked: Instant) -> bool {
        polls.next(&OPS, Duration::ZERO, asked) > Instant::now() && self.ops_settled() && !self.rooms_unrung()
    }

    async fn pull_ops(&mut self, now: u64) {
        self.now = now;
        self.ops_none = true;
        if let Some(l) = self.launcher.clone() {
            self.ops_none &= l.pull().await;
        }
        if let Some(p) = self.partner_ops.clone() {
            self.ops_none &= p.pull().await;
        }
    }

    async fn pull_scoped(&mut self, why: &str, now: u64, scope: Scope) {
        self.now = now;
        self.retry_at = None;
        let early = if self.ledger_expected() { Some(self.list_rooms().await) } else { None };
        if let Some(Ok(list)) = &early {
            if self.ledger_follow(list).await {
                self.pull_pairs(list).await;
            }
        }
        let r = self.pull_once().await;
        self.ledger_answered(&r).await;
        if scope == Scope::Full {
            self.pull_ops(now).await;
        }
        if scope != Scope::Mail {
            match &early {
                Some(Ok(list)) => self.pull_groups(list, now).await,
                Some(Err(_)) => self.rooms_behind = true,
                None => self.pull_rooms(now).await,
            }
        }
        match r.and(early.map_or(Ok(()), |e| e.map(drop))) {
            Ok(_) => {
                if std::mem::take(&mut self.fail_step) > 0 {
                    self.outbox.back_online(now);
                }
            }
            Err(e) => {
                self.log.line(&format!("pull failed ({why}): {e}"));
                let steps = &self.cfg.pull_backoff_ms;
                let d = steps[self.fail_step.min(steps.len() - 1)];
                self.fail_step = (self.fail_step + 1).min(steps.len() - 1);
                self.retry_at = Some(self.now + d);
            }
        }
    }

    pub fn retry_due(&self, now: u64) -> bool {
        self.retry_at.map(|t| now >= t).unwrap_or(false)
    }

    pub(super) async fn pull_once(&mut self) -> Result<(), String> {
        self.pull_pages(None).await
    }

    pub(super) async fn pull_stock(&mut self, stock: Vec<Value>) {
        drop(self.pull_pages(Some(stock)).await);
    }

    async fn pull_pages(&mut self, stock: Option<Vec<Value>>) -> Result<(), String> {
        let mut exclude = self.relay.active_names();
        let mut done: crate::key_tables::MailIdSet = HashSet::new();
        for round in 0..INBOX_ROUNDS {
            let mut msgs = match &stock {
                Some(all) => self.stock_page(all, &exclude),
                None => match self.api_with_tips(&crate::relay::inbox_action(&exclude)).await {
                    Ok(v) => v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default(),
                    Err(e) if round == 0 => return Err(e),
                    Err(e) => {
                        self.log.line(&format!("inbox refetch failed: {e}"));
                        break;
                    }
                },
            };
            let full = msgs.len() >= INBOX_PAGE;
            if round == 0 && stock.is_none() {
                self.drop_overdue_first_lines().await;
                msgs.extend(self.first_lines.letters());
                msgs.extend(self.local_letters());
            }
            let (mut dup, mut held) = (vec![], vec![]);
            for raw in msgs {
                let Some(m) = Mail::from_json(&raw) else { continue };
                self.note_letter_seat(&m.id, &raw);
                if done.contains(&m.id) {
                    continue;
                }
                if stock.is_none() && self.ledger_has(&raw) {
                    held.extend(m.to_agent);
                    continue;
                }
                if self.seen.contains(&m.id) {
                    dup.push(m.id);
                    continue;
                }
                // ack 失敗等著補：信處理完了，不再轉交；補 ack 由 ack_retry_tick 做，才有退避
                if self.is_ack_retry(&m.id) {
                    held.extend(m.to_agent.clone());
                    continue;
                }
                if let Some(i) = self.idx(&m.id) {
                    // 重啟後留下的額度扣住信（只有 id 與收到時間）：靠重新拉到的同一封補回內文，不重複收
                    if self.pending[i].state == State::Held && !self.held_items.contains_key(&m.id) {
                        self.log.line(&format!("held mail id={} pulled again: content restored", m.id));
                        self.held_items.insert(m.id.clone().into(), HeldItem { mail: m.clone(), raw: Some(raw.clone()), received_at: self.pending[i].t0 });
                    }
                    // 已經轉交完、該 ack 了卻還在信箱（待補清單不見了）：補 ack
                    let p = &self.pending[i];
                    if matches!(p.state, State::Waiting | State::Notified) && p.room.is_none() && !self.defers_ack(p.target_id.as_ref()) {
                        dup.push(m.id.clone());
                    }
                    // 已在處理中、還沒 ack：同樣佔著信箱的位置
                    held.extend(m.to_agent.clone());
                    continue;
                }
                // 還沒拿到第一份名單：收件視窗在空名單裡一定找不到，不能回「找不到」還 ack；先留在 inbox，等名單到了下一輪再處理（和群組一樣）
                if !self.roster_ok {
                    continue;
                }
                done.insert(m.id.clone());
                held.extend(self.handle_mail_raw(m, Some(raw)).await);
            }
            self.ack_ids(&dup).await;
            // 整頁（後台一次最多回 INBOX_PAGE 封）都被留著不處理的信占滿時，把這些視窗名也加進排除清單再拿下一批；沒有新名字（或後台不認排除參數）就停，不空轉
            let mut fresh: Vec<String> = vec![];
            for n in held {
                if !exclude.contains(&n) && !fresh.contains(&n) {
                    fresh.push(n);
                }
            }
            if !full || fresh.is_empty() || exclude.len() + fresh.len() > MAX_EXCLUDE {
                break;
            }
            self.log.line(&format!("inbox page full of mail left in place; fetching more excluding {}", fresh.join(",")));
            exclude.extend(fresh);
        }
        Ok(())
    }

    /// 沒指定收件視窗的信要交給誰：使用者在設定指定的視窗（bridge.json），沒有再看環境變數；兩者都空＝交給本人。
    /// 指定的視窗不在線也不改丟給別的 session，退回交給本人
    pub(super) fn unaddressed_window(&self) -> Option<String> {
        let set = self.cfg.data_dir.as_ref().map(|d| super::read_settings(d).unaddressed_to).unwrap_or_default();
        let mut name = if set.trim().is_empty() { self.cfg.default_agent.trim().to_string() } else { set.trim().to_string() };
        if name.is_empty() {
            name = self.cfg.respond.clone().unwrap_or_default(); // 自動回信模式：沒設預設成員就是自己
        }
        if name.is_empty() {
            name = self.engines.as_ref().and_then(|e| e.default_window()).unwrap_or_default(); // 引擎自己的預設成員（Aegis）
        }
        (!name.is_empty() && self.partner_at(&name).is_some() && !self.relay.active_names().contains(&name)).then_some(name)
    }

    /// 往來記錄：失敗只記 log，不影響轉交
    pub(super) fn corr_note(&self, partner: Option<&PartnerId>, dir: Dir, from: &str, to: &str, id: &str, body: &str, attachments: &[String]) {
        let Some(partner) = partner else {
            self.log.line(&format!("corr log skipped id={id}: no partner for this entry"));
            return;
        };
        if let Err(e) = self.corr.append(partner, &self.shown_of(partner), &Entry { ts_ms: self.now, dir, from, to, id, body, attachments }) {
            self.log.line(&format!("corr log failed partner={partner}: {e}"));
        }
    }

    pub(super) fn node_agent(node: &str, agent: &str) -> String {
        if agent.is_empty() { node.to_string() } else { format!("{node}/{agent}") }
    }

    /// 這個收件視窗只能自己收信（本人接進收發室的視窗）：寄給它的信留在信箱，不推、不 ack
    pub(super) fn pulls_own_mail(&self, to: Option<&PartnerId>) -> bool {
        self.window(to).is_some_and(Window::is_self_pull)
    }

    /// 視窗背後的引擎代號（名單上沒有的當 Claude）
    pub(super) fn engine_of(&self, to: Option<&PartnerId>) -> String {
        self.window(to).map(|w| w.engine.clone()).unwrap_or_else(|| "claude".into())
    }

    /// 名單上顯示的引擎名（信件抬頭 engine= 用）
    pub(super) fn engine_label_of(&self, to: Option<&PartnerId>) -> String {
        self.window(to).map(|w| w.label().to_string()).unwrap_or_else(|| "claude".into())
    }

    pub(super) fn with_path_line(&self, text: String, to: Option<&PartnerId>) -> String {
        if self.is_respond(to) || self.engine_of(to) == "acp" || crate::bridge::engines::service::is_service(&self.engine_of(to)) {
            return text;
        }
        let Some(partner) = to else { return text };
        format!("{text}\n{}", self.corr.path_line(partner))
    }
}
