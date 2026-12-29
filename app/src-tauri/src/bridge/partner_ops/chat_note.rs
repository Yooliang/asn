use super::*;

struct NotSent {
    refused: bool,
    why: String,
}

async fn post_note(relay: &Relay, partner_id: &str, code: &str) -> Result<String, NotSent> {
    match relay.api_status("chat_note", json!({ "partner_id": partner_id, "code": code })).await {
        Ok((200, v)) if v.get("notify").and_then(Value::as_str) == Some("sent") => Ok(v.get("id").and_then(Value::as_str).unwrap_or("").to_string()),
        Ok((status, v)) => Err(NotSent { refused: status == 400, why: format!("not sent, backend {status} {}", clean(&v.to_string(), 120)) }),
        Err(e) => Err(NotSent { refused: false, why: format!("failed: {}", clean(&e, 120)) }),
    }
}

pub(crate) async fn send_chat_note(relay: &Relay, partner_id: &str, code: &str) -> Result<String, String> {
    post_note(relay, partner_id, code).await.map_err(|e| e.why)
}

pub(super) async fn send_note_or_plain<'a>(relay: &Relay, partner_id: &str, code: &'a str) -> Result<&'a str, String> {
    match post_note(relay, partner_id, code).await {
        Ok(_) => Ok(code),
        Err(e) if e.refused && code != OP_FAILED => send_chat_note(relay, partner_id, OP_FAILED).await.map(|_| OP_FAILED),
        Err(e) => Err(e.why),
    }
}

pub(super) fn queued_model_code(result: &Value) -> Option<&'static str> {
    match result.get("error").and_then(Value::as_str)? {
        "not_found" => Some("fail_model_not_found"),
        "no_api_key" => Some("fail_model_no_key"),
        "ambiguous" => Some("fail_model_ambiguous"),
        _ => None,
    }
}

/// 要記小字的遠端操作（#3163）：喚醒、重開、關閉、改名、換模型。換班另有自己的三種代碼
const NOTED_OPS: [&str; 5] = ["resume", "restart", "close", "rename", "model"];
/// 不認得的失敗原因：後台只記「沒有成功」，原因不上傳
pub(crate) const OP_FAILED: &str = "op_failed";
/// 換班記一行最多等這麼久：後台那一次請求自己逾時 20 秒，再多給 5 秒寬限（#3201）。
/// 這只是防呆：正常情況請求 20 秒就先結束，等待的上限不變；請求自己的逾時萬一沒作用，才輪到這個時限把它截斷
const CHAT_NOTE_CAP: std::time::Duration = std::time::Duration::from_secs(25);

/// 認得的固定失敗原因 → 代碼。只認一字不差的整句；後台只收代碼，句子在後台與畫面各自的清單
/// （三邊由 `test/golden/op-note-3163.json` 對在一起）
pub(super) fn reason_code(detail: &str) -> Option<&'static str> {
    let never_talked = super::engines::pi_session::never_talked();
    let known = [
        ("fail_consent", CONSENT_OFF),
        ("fail_protected", PROTECTED),
        ("fail_unsupported", UNSUPPORTED),
        ("fail_no_window", NO_PARTNER_WINDOW),
        ("fail_unknown_partner", addressed::UNKNOWN_PARTNER),
        ("fail_no_partner_id", NO_PARTNER_ID),
        ("fail_many_windows", MANY_PARTNER_WINDOWS),
        ("fail_pi_gone", PI_WINDOW_GONE),
        ("fail_no_worker", NO_WORKER),
        ("fail_not_paired", addressed::NOT_PAIRED_YET),
        ("fail_partner_gone", addressed::PARTNER_GONE),
        ("fail_list_busy", addressed::DIRECTORY_NOT_READY),
        ("fail_asn_old", addressed::DIRECTORY_TOO_NEW),
        ("fail_busy", "這個視窗正在處理上一個操作，請稍後再試"),
        ("fail_window_changed", "這個視窗在等待期間換了，請重新操作"),
        ("fail_same_name", "新名字和目前的一樣"),
        ("fail_same_name_now", "新名字和現在的一樣"),
        ("fail_name_taken", "這台電腦已經有同名的視窗，換個名字"),
        ("fail_name_rule", "新名字不合規則"),
        ("fail_bad_model", "模型名稱不合法"),
        ("fail_no_record", NO_RECORD),
        ("fail_no_session", NO_SESSION_ID),
        ("fail_session_owned", SESSION_OWNED),
        ("fail_online", "這位夥伴已經在線上"),
        ("fail_folder_gone", "原本的工作資料夾已經不存在了"),
        ("fail_folder_blocked", "原本的工作資料夾不在這台電腦允許的清單內，不能從遠端喚醒"),
        ("fail_no_pi", "這台電腦的啟動設定裡沒有 pi，無法喚醒"),
        ("fail_unseen", crate::claude_dirs::UNSEEN_REFUSAL),
        ("fail_pi_never_talked", never_talked.as_str()),
    ];
    let hit = known.into_iter().find(|(_, text)| *text == detail);
    hit.map(|(code, _)| code)
}

/// 詢問框按下的那一項記哪一句（#3163）；其他（第幾項、外來訊息那兩顆）回 None，只留在按的那台。
/// 規則和畫面的 `recordText`（ui/lib/notice/ask-box.mjs）相同，兩邊吃同一份 `test/golden/op-note-3163.json`
pub(crate) fn ask_code(kind: &str, label: &str) -> Option<&'static str> {
    let starts = |head: &str| label.strip_prefix(head).is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
    match kind {
        "allow_once" => Some("ask_allowed"),
        "deny" => Some("ask_denied"),
        // 敏感畫面的每一項都是這個種類，字面是同意的才寫成同意；「逐一確認」之後還是會問
        "allow_always" if starts("Yes, manually approve") => Some("ask_allowed"),
        "allow_always" if starts("Yes") => Some("ask_allowed_always"),
        _ => None,
    }
}

/// 結果上多放一個欄位（下令的畫面看它決定本機要不要另寫一行）
fn mark(r: &mut OpResult, key: &str, value: Value) {
    match r.result.as_mut().and_then(Value::as_object_mut) {
        Some(m) => {
            m.insert(key.into(), value);
        }
        None => r.result = Some(json!({ key: value })),
    }
}

impl PartnerOps {
    /// 記一行。回 Some＝後台確實寄了（內容是那則的編號）；寄不成寫 log、回 None。
    pub(super) async fn chat_note(&self, partner_id: &str, code: &str) -> Option<String> {
        if partner_id.is_empty() {
            return None;
        }
        send_chat_note(&self.relay, partner_id, code).await.map_err(|why| self.log.line(&format!("chat-note {code} partner={}: {why}", clean(partner_id, 40)))).ok()
    }

    /// 從同步的地方記一行，最多等 `cap`（#3201）。換一條執行緒等：呼叫端就算在非同步執行環境的執行緒上，也不會因為在裡面再等一次而當掉。
    /// 時限包在那件事上（`timeout`）：超過就取消這次寄送、寫一行 log、回 None。這件事是純非同步（後台請求自己有 20 秒逾時），
    /// 取消得掉；換班本身已經做完，記一行不成不影響結果，所以不另開不能取消的背景執行緒
    pub(super) fn chat_note_within(&self, partner_id: &str, code: &str, cap: std::time::Duration) -> Option<String> {
        std::thread::scope(|s| {
            s.spawn(|| {
                crate::rt::block_on(async {
                    match tokio::time::timeout(cap, self.chat_note(partner_id, code)).await {
                        Ok(sent) => sent,
                        Err(_) => {
                            self.log.line(&format!("chat-note {code} partner={}: 超過 {cap:?} 沒有結果，不等了", clean(partner_id, 40)));
                            None
                        }
                    }
                })
            })
            .join()
            .ok()
            .flatten()
        })
    }

    /// 遠端操作失敗記一行（#3163）。原因認得：後台那行帶原因，結果標 `noted`，下令的畫面不另寫。
    /// 原因不認得：後台那行不帶原因，結果帶那則的編號 `note_rid`，下令的畫面用自己的完整句子取代那一則（同一件事一行）
    pub(super) async fn noted_failure(&self, op: &Op, mut r: OpResult) -> OpResult {
        if r.status != "failed" || !NOTED_OPS.contains(&op.op.as_str()) {
            return r;
        }
        let known = reason_code(&r.detail);
        if let Some(rid) = self.chat_note(&op.partner_id, known.unwrap_or(OP_FAILED)).await {
            if known.is_some() {
                mark(&mut r, "noted", Value::Bool(true));
            } else if !rid.is_empty() {
                mark(&mut r, "note_rid", Value::String(rid));
            }
        }
        r
    }

    pub(super) fn noted_handover(&self, op: &Op, t: switch::Target) -> OpResult {
        self.with_handover_note(op, t.pid, || self.handover(op, t))
    }

    pub(super) fn with_handover_note(&self, op: &Op, old_pid: u32, run: impl FnOnce() -> OpResult) -> OpResult {
        self.handover_claude(&op.id, &op.partner_id);
        let mut r = run();
        if r.status == "abandoned" {
            return r;
        }
        let code = match (r.status, self.env.os().alive(old_pid)) {
            ("ok", _) => "handover_ok",
            (_, true) => "handover_kept",
            _ => "handover_noshow",
        };
        let sent = self.chat_note_within(&op.partner_id, code, CHAT_NOTE_CAP);
        match sent {
            Some(rid) if r.status == "ok" && !rid.is_empty() => mark(&mut r, "note_rid", Value::String(rid)),
            Some(_) => mark(&mut r, "noted", Value::Bool(true)),
            None => {}
        }
        r
    }
}
