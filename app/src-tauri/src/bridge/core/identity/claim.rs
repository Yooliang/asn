//! 向後台要正式夥伴編號（#2903）。目錄裡待編號的視窗（`partner/claim.rs`）每輪在夥伴同步之前各要一次：
//! 後台 `partner_claim` 收「要號鍵」回一個編號，同一把鍵重送回同一個編號，所以網路掉了、程式重開都可以用同一把鍵再要。
//!
//! - 要之前存檔先落盤（要號鍵在檔裡才送）；寫不進去這一輪不送。
//! - 要到了：整列換成後台給的編號（同後台併號的換號），換號之後這一輪的夥伴同步就帶正式編號。
//! - 後台沒有這個動作（404）：本次啟動不再要，和夥伴同步的停用旗標各管各的；其他失敗只記一次 log，下一輪用同一把鍵再要。
//! - 一輪最多 [`MAX_PER_ROUND`] 筆；第一筆失敗就停，不連打。
//! - 後台對舊鍵不檢查那位夥伴還在不在：要到的編號當一般編號換上、照常上報，後台說不收（refused）就走換新號、換新鍵的流程。
use super::*;
use crate::partner::bind::Claimed;
use serde_json::{json, Map, Value};

/// 一輪最多要幾筆
pub(super) const MAX_PER_ROUND: usize = 20;

pub(in crate::bridge::core) fn claim_request(key: &str, engine: Option<String>, model: Option<String>) -> Value {
    let mut body = Map::new();
    body.insert("claim_key".into(), json!(key));
    if let Some(engine) = engine.filter(|e| !e.is_empty()) {
        body.insert("engine".into(), json!(engine));
    }
    if let Some(model) = model.filter(|m| !m.is_empty()) {
        body.insert("model".into(), json!(model));
    }
    Value::Object(body)
}

#[derive(Default)]
pub(super) struct ClaimState {
    off: bool,
    warned: bool,
    unsaved_told: bool,
    pub(super) armed: Vec<(crate::partner::id::SessionId, u64)>,
    capped_told: HashSet<PartnerId>,
}

impl Core {
    /// 夥伴同步之前：待編號的視窗向後台要正式編號，要到的整列換號
    pub(in crate::bridge::core) async fn claim_partners(&mut self, now: u64) {
        if self.identity.claim.off || self.holding_claims() {
            return;
        }
        // 要號鍵要先在檔裡才送：先寫檔，沒寫成（變動還在記憶體）這一輪不送
        self.save_directory(now);
        let pending = self.identity.directory.pending_claims(MAX_PER_ROUND);
        if pending.is_empty() {
            return;
        }
        if self.identity.directory.has_unsaved() {
            if !std::mem::replace(&mut self.identity.claim.unsaved_told, true) {
                self.log.line("partner_claim not sent: partner directory not saved yet");
            }
            return;
        }
        self.identity.claim.unsaved_told = false;
        let mut settled = false;
        for (temp, key) in pending {
            let body = self.claim_body(&temp, &key);
            match self.relay.api("partner_claim", Some(body)).await {
                Ok(v) => {
                    let Some(real) = v.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<PartnerId>().ok()) else {
                        self.claim_failed("answer has no valid partner_id");
                        break;
                    };
                    settled |= self.claim_apply(&temp, real, now);
                }
                Err(e) if crate::relay::partner_sync_unsupported(&e) => {
                    self.identity.claim.off = true;
                    self.log.line("partner_claim not supported by backend (windows keep temporary ids, not reported)");
                    break;
                }
                Err(e) => {
                    if let Some(why) = crate::launch::partner_cap_text(&e) {
                        self.tell_partner_cap(&temp, &why);
                        continue;
                    }
                    self.claim_failed(&e);
                    break;
                }
            }
        }
        // 這一輪「認得的夥伴」存檔在換號之前略過了待編號的視窗：換好號補記，不等下一輪
        if settled {
            self.note_known_windows(now);
        }
    }

    /// 要號的內容：只有要號鍵、引擎、模型，不帶名字
    fn claim_body(&self, temp: &PartnerId, key: &str) -> Value {
        let window = self.window(Some(temp));
        let engine = window.map(|w| w.label().to_string()).or_else(|| self.identity.directory.engine_of(temp).map(|e| e.0));
        claim_request(key, engine, window.and_then(|w| w.model.clone()))
    }

    fn tell_partner_cap(&mut self, temp: &PartnerId, why: &str) {
        if !self.identity.claim.capped_told.insert(temp.clone()) {
            return;
        }
        let shown = super::super::roster_notice::show_name(&DisplayName::new(&self.shown_of(temp)));
        self.tell_user(&format!("[ASN] 「{shown}」還沒加進夥伴名單。{why}，有空位之後會自動加進來。"));
        self.tell_window(Some(temp), &format!("（收發室）你這個視窗還沒加進夥伴名單。{why}，有空位之後會自動加進來。（這是系統通知，不用回覆。）"));
    }

    fn claim_failed(&mut self, why: &str) {
        if !std::mem::replace(&mut self.identity.claim.warned, true) {
            self.log.line(&format!("partner_claim failed: {why} (will retry with the same key)"));
        }
    }

    /// 後台給了正式編號：整列換過去（回 true）。編號已被別列用掉（極不可能）就留著待編號，下一輪再試
    fn claim_apply(&mut self, temp: &PartnerId, real: PartnerId, now: u64) -> bool {
        let identity = &self.identity;
        match identity.directory.claimed(&identity.token, identity.gen, temp, &real) {
            Claimed::Done => {
                self.identity.claim.warned = false;
                self.identity.claim.capped_told.remove(temp);
                self.move_to_new_ids(&[(temp.clone(), real)]);
                self.save_directory(now);
                true
            }
            Claimed::Taken => {
                self.claim_failed("answered id already used by another local entry");
                false
            }
            Claimed::Gone | Claimed::NotReady => false,
        }
    }
}
