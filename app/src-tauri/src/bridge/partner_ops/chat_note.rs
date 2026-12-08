//! 在一對一對話記一行系統小字（#3066，後台 chat_note）：本人的每一台裝置都看得到，不進任何 AI 視窗。
//! 電腦端寄這種小字只有這個出口；只給夥伴代號與代碼，寄件名與句子由後台填。代碼清單在後台 `relay.chat_note_text`。
//! 第一個使用者是 Claude 換班的結果（遠端下令、本機交接、重啟後補報）。
use super::*;

impl PartnerOps {
    /// 記一行。回 true＝後台確實寄了（畫面不用再自己記一行）；寄不成（含舊後台 404）寫 log、回 false。
    pub(super) async fn chat_note(&self, partner_id: &str, code: &str) -> bool {
        if partner_id.is_empty() {
            return false;
        }
        match self.relay.api_status("chat_note", json!({ "partner_id": partner_id, "code": code })).await {
            Ok((200, v)) if v.get("notify").and_then(Value::as_str) == Some("sent") => true,
            Ok((status, v)) => {
                self.log.line(&format!("chat-note {code} partner={}: not sent, backend {status} {}", clean(partner_id, 40), clean(&v.to_string(), 120)));
                false
            }
            Err(e) => {
                self.log.line(&format!("chat-note {code} partner={}: failed: {}", clean(partner_id, 40), clean(&e, 120)));
                false
            }
        }
    }

    /// Claude 換班（`handover`）做完記一行。舊視窗關了沒看那個程序還在不在，不看失敗句子。
    /// 作罷（前任又被壓縮）不記。寄出去了就在結果上標 `noted`，下令的畫面看到它不再另寫本機那一行。
    pub(super) fn noted_handover(&self, op: &Op, t: switch::Target) -> OpResult {
        let old_pid = t.pid;
        self.handover_claude(&op.id, &op.partner_id);
        let mut r = self.handover(op, t);
        if r.status == "abandoned" {
            return r;
        }
        let code = match (r.status, self.env.os().alive(old_pid)) {
            ("ok", _) => "handover_ok",
            (_, true) => "handover_kept",
            _ => "handover_noshow",
        };
        // 換一條執行緒等：呼叫端就算在非同步執行環境的執行緒上，也不會因為在裡面再等一次而當掉
        let sent = std::thread::scope(|s| s.spawn(|| crate::rt::block_on(self.chat_note(&op.partner_id, code))).join().unwrap_or(false));
        if sent {
            match r.result.as_mut().and_then(Value::as_object_mut) {
                Some(m) => {
                    m.insert("noted".into(), Value::Bool(true));
                }
                None => r.result = Some(json!({ "noted": true })),
            }
        }
        r
    }
}
