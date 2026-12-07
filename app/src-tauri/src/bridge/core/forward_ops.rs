//! Core：把信轉進視窗（投遞、轉交登記、未套用與寫進行中的標記）。
use super::*;

impl Core {
    /// 只有收件名時：名字對到名單上的哪一位就是哪一位（同名取排前面的）
    pub(super) fn deliver(&mut self, id: &str, to: &str, text: &str) -> Result<(), String> {
        let at = self.partner_at(to);
        self.deliver_at(id, at.as_ref(), to, text)
    }

    /// 已經知道收件是名單上的哪一位（收信路徑從信上的代號或名單認到的）：交付就照這一位，不再拿名字找人
    pub(super) fn deliver_at(&mut self, id: &str, at: Option<&PartnerId>, to: &str, text: &str) -> Result<(), String> {
        let r = self.deliver_raw(id, at, to, text);
        if let (true, Some(p)) = (r.is_ok(), at) {
            self.active.insert(p.clone(), self.now);
        }
        r
    }

    pub(super) fn deliver_raw(&mut self, id: &str, at: Option<&PartnerId>, to: &str, text: &str) -> Result<(), String> {
        let eng = self.engine_of(at);
        if eng != "claude" {
            return match &self.engines {
                Some(e) => e.deliver(&eng, id, to, text),
                None => Err(format!("沒有載入「{eng}」引擎")),
            };
        }
        if self.is_respond(at) {
            // worker 自己回答，不會回 SENT：不登記追蹤，交出去就算已轉交（各呼叫處接著呼叫 on_sent）
            // 自動回信的名字來自設定 `cfg.respond`，worker 自己扮那個視窗，不是任何一個真的視窗，抬頭照原名寫
            let r = self.sink.say(forward_text(&self.parser.nonce, id, to, text));
            self.respond_open = self.respond_open || r.is_ok();
            return r;
        }
        // 核對轉交對象：第一行行尾一定要有這封的編號（hook 與 SENT 比對都只認行尾），先記下 {編號: 目標} 再送
        let text = super::forward_gate::ensure_head_id(text, id);
        if self.fwd_text.len() >= 400 {
            self.fwd_text.clear(); // 只有送錯要重送時才用得到，爆量時整批丟掉也不影響正常轉交
        }
        self.fwd_text.insert(id.into(), (to.to_string(), text.clone()));
        let payload = self.register_forward(id, to, &text);
        self.write_inflight();
        let r = self.sink.say(payload);
        if r.is_err() {
            self.parser.forget(id);
            self.fwd_text.remove(id);
            self.write_inflight();
        } else {
            self.fwd_turn_open = Some(self.now);
        }
        r
    }

    /// 收發室 worker 這一輪還沒結束：新的信與群組訊息先留著（不處理、不 ack、游標不前進）。回 true＝要先留著
    pub(super) fn fwd_busy(&mut self, what: &str) -> bool {
        let Some(since) = self.fwd_turn_open.filter(|_| self.cfg.one_per_turn) else { return false };
        if !self.fwd_gated {
            self.log.line(&format!("{what}: worker turn still open ({}ms), kept for the next pull", self.now.saturating_sub(since)));
        }
        self.fwd_gated = true;
        true
    }

    /// 這一輪結束（worker 回報結果、重啟、結束，或等太久）：有先留著的就馬上再拉一次
    pub(super) fn end_fwd_turn(&mut self, why: &str) {
        if self.fwd_turn_open.take().is_none() {
            return;
        }
        if std::mem::take(&mut self.fwd_gated) {
            self.log.line(&format!("worker turn ended ({why}): pulling the mail kept waiting"));
            self.retry_at = Some(self.now);
        }
    }

    /// 內文檔與已套用紀錄：只留還在轉交中、或還等著核對已套用紀錄的編號
    pub(super) fn prune_forward_files(&self) {
        let mut live: crate::key_tables::MailIdSet = self.parser.inflight_pairs().into_iter().map(|(id, _)| id.to_ascii_lowercase()).collect();
        live.extend(self.exact_ids.keys().map(|k| k.to_ascii_lowercase()));
        super::forward_gate::prune_files(&self.cfg.work_dir, Some(&live));
        self.prune_original_files();
    }

    /// 轉交內容和原信逐字相同現在生效嗎：旗標開著，而且通過了自我測試（或開發機強制）
    pub(super) fn exact_active(&self) -> bool {
        self.cfg.forward_exact && self.cfg.forward_hook && (self.exact_verified || self.cfg.forward_exact_unverified)
    }

    /// 這一封現在走原文替換嗎：全域生效，而且這一封沒因為「改寫沒套上」被改回退回重打
    pub(super) fn exact_for(&self, id: &str) -> bool {
        self.exact_active() && !self.rotate.short.is_no_exact(id)
    }

    /// 登記一封要交給 worker 的信（hook 與 SENT 比對用），回傳要送進 worker 的指令。
    /// 原文替換生效時：全文存內文檔、指令只帶一行佔位；內文檔寫不進去就退回舊做法（整封交給 worker）
    pub(super) fn register_forward(&mut self, id: &str, to: &str, text: &str) -> String {
        // `to` 是視窗現名：名單上的名字與送進視窗的名字是同一個，worker 的 SendMessage 靠它找視窗，hook 與 SENT 核對也比它
        if self.exact_for(id) {
            // 重登記同一封（重送）：上一次的已套用紀錄作廢，不然這次 hook 失效時會讀到舊紀錄而假成功
            super::forward_gate::remove_applied(&self.cfg.work_dir, id);
            match super::forward_gate::write_body(&self.cfg.work_dir, id, text) {
                Ok(()) => {
                    self.parser.register_head(id, to, super::forward_gate::head_hash(&super::forward_gate::placeholder_line(id)));
                    let h = super::forward_gate::body_hash(text);
                    self.parser.register_exact(id, h.clone());
                    self.exact_ids.insert(id.into(), h);
                    return forward_text_exact(&self.parser.nonce, id, to);
                }
                Err(e) => self.log.line(&format!("forward-body write failed id={id}: {e} (falling back to full text)")),
            }
        }
        self.exact_ids.remove(id);
        // 退回重打的做法：另存一份帶編號的全文給 hook 整封核對（#2945）；不寫 forward-body，免得被當成原文替換。寫不進去只記 log：hook 讀不到就照舊只核對第一行
        // 群組訊息不做整封核對（沒有退路）：不存，hook 讀不到就照舊只核對第一行
        let is_room = self.idx(id).is_some_and(|i| self.pending[i].room.is_some());
        if !is_room {
            if let Err(e) = super::forward_gate::write_full(&self.cfg.work_dir, id, text) {
                self.log.line(&format!("forward-full write failed id={id}: {e} (the hook only checks the first line)"));
            }
        }
        self.parser.register_head(id, to, super::forward_gate::head_hash(super::forward_gate::first_line(text)));
        self.parser.keep_original(id, text);
        forward_text(&self.parser.nonce, id, to, text)
    }

    /// worker 說送出了，但已套用紀錄對不上（hook 沒換成原文、或換的不是這份）：不算轉交成功，不 ack，重送一次；再不行就走轉交失敗
    pub(super) async fn on_not_applied(&mut self, id: &str) {
        self.log.line(&format!("forward-not-applied id={id}"));
        self.exact_rewrite_failed(id); // 這一封改走退回重打；原文替換標成未驗證並馬上重測（見 selftest.rs）
        let Some(i) = self.idx(id) else { return };
        if self.pending[i].state != State::Forwarding {
            return;
        }
        if self.not_applied_once.len() >= 1000 {
            self.not_applied_once.clear();
        }
        let again = self.not_applied_once.insert(id.into());
        let Some((to, text)) = self.fwd_text.get(id).cloned().filter(|_| again) else {
            self.on_fail(id, "核對轉交內容失敗").await;
            return;
        };
        let payload = self.register_forward(id, &to, &text);
        self.write_inflight();
        match self.sink.say(payload) {
            Ok(_) => self.log.line(&format!("forward-not-applied id={id}: resent once to {to}")),
            Err(e) => {
                self.log.line(&format!("forward-not-applied id={id}: resend failed: {e}"));
                self.on_fail(id, "核對轉交內容失敗").await;
            }
        }
    }

    /// inflight 有變動就重寫 hook 讀的檔（寫不進去只記 log：hook 讀不到會把轉交擋下，worker 回報失敗，不會送錯）
    pub(super) fn write_inflight(&mut self) {
        if !self.parser.take_dirty() {
            return;
        }
        self.prune_forward_files();
        if let Err(e) = super::forward_gate::write_inflight_with(&self.cfg.work_dir, &self.parser.inflight_items(), &self.parser.inflight_bodies()) {
            self.parser.mark_dirty(); // 沒寫成：旗標設回去，下一個 tick 再試
            self.log.line(&format!("inflight file write failed: {e}"));
        }
    }

    /// 本人簽章的私信轉交給視窗：退回那個視窗一封寄信額度（群組訊息不走這裡；一封信只退一次）
    pub(super) fn refund_owner_mail(&self, m: &Mail, to: &PartnerId) {
        if m.trust == "owner" && crate::cli::send_rate::refund(&self.cfg.rate_home, &crate::cli::send_rate::RateKey::Partner(to.clone()), &m.id, crate::heartbeat::now_ms()) {
            self.log.line(&format!("id={} from the owner: refunded one send for {to}", m.id));
        }
    }
}
