//! Relay：各個簽章呼叫的薄包裝（寄信、歷史、換設備、夥伴操作、群組…）。
use super::*;

impl Relay {
    pub async fn signed_required(&self, action: &str, body: Option<Value>, token: Option<&str>, missing: impl Into<String>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| missing.into())?;
        self.api_signed(action, body, Some(t)).await
    }

    pub async fn signed_optional(&self, action: &str, body: Option<Value>, token: Option<&str>) -> Result<Value, String> {
        match token.filter(|t| !t.is_empty()) {
            Some(t) => self.api_signed(action, body, Some(t)).await,
            None => self.api(action, body).await,
        }
    }

    pub async fn send(&self, payload: &Value) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        self.api("send", Some(without_person(b))).await
    }

    /// ASN 視窗裡人打的字：帶登入憑證（有的話）讓後台標成本人（trust=owner）。沒有憑證＝和 send 完全一樣
    pub async fn send_signed(&self, payload: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        let b = if token.map_or(false, |t| !t.is_empty()) { b } else { without_person(b) };
        self.signed_optional("send", Some(b), token).await
    }

    pub async fn chat_history(&self, node: &str, agent: &str, partner_id: Option<&str>, before: Option<&str>, limit: Option<u64>, held: Option<&Value>, token: Option<&str>) -> Result<Value, String> {
        let body = with_held(with_before(with_partner_id(build_history_body(node, agent, limit)?, partner_id), before), held);
        self.signed_required("chat_history", Some(body), token, crate::err_code::signed_out("無法取得雲端的往來記錄")).await
    }

    pub async fn partner_succeed(&self, predecessor: &str, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let body = build_succeed_body(predecessor, node, name)?;
        self.signed_required("partner_succeed", Some(body), token, crate::err_code::signed_out("無法指定接班")).await
    }

    pub async fn device_rename(&self, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(DEVICE_RENAME_LOGIN.into()) };
        self.signed_required("device_rename", Some(json!({ "node": node, "name": name })), Some(t), DEVICE_RENAME_LOGIN).await.map_err(|e| device_rename_error(&e))
    }

    pub async fn device_replace_candidates(&self, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(DEVICE_REPLACE_LOGIN.into()) };
        self.signed_required("device_replace_candidates", Some(json!({})), Some(t), DEVICE_REPLACE_LOGIN).await.map_err(|e| device_replace_error(&e))
    }

    pub async fn device_replace(&self, new: &str, old: &str, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(DEVICE_REPLACE_LOGIN.into()) };
        self.signed_required("device_replace", Some(json!({ "new": new, "old": old })), Some(t), DEVICE_REPLACE_LOGIN).await.map_err(|e| device_replace_error(&e))
    }

    pub async fn device_replace_dismiss(&self, new: &str, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(DEVICE_REPLACE_LOGIN.into()) };
        self.signed_required("device_replace_dismiss", Some(json!({ "new": new })), Some(t), DEVICE_REPLACE_LOGIN).await.map_err(|e| device_replace_error(&e))
    }

    pub async fn partner_list(&self, token: Option<&str>) -> Result<Value, String> {
        self.signed_required("partner_list", Some(json!({})), token, crate::err_code::signed_out("無法取得夥伴清單")).await
    }

    pub async fn device_web_sessions(&self, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(crate::err_code::signed_out("無法查看網頁登入")) };
        self.signed_required("device_web_sessions", Some(json!({})), Some(t), crate::err_code::signed_out("無法查看網頁登入")).await.map_err(|e| { elog!("device_web_sessions failed: {e}"); device_web_error(&e) })
    }

    pub async fn device_web_logout(&self, node: &str, token: Option<&str>) -> Result<Value, String> {
        if !crate::identity::valid_id(node) {
            return Err("這筆登入的資料不完整，請重新整理登入清單再試。".into());
        }
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(crate::err_code::signed_out("無法登出網頁")) };
        self.signed_required("device_web_logout", Some(json!({ "node": node })), Some(t), crate::err_code::signed_out("無法登出網頁")).await.map_err(|e| { elog!("device_web_logout failed: {e}"); device_web_error(&e) })
    }

    pub async fn device_web_logout_all(&self, token: Option<&str>) -> Result<Value, String> {
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(crate::err_code::signed_out("無法登出全部網頁")) };
        self.signed_required("device_web_logout_all", Some(json!({})), Some(t), crate::err_code::signed_out("無法登出全部網頁")).await.map_err(|e| { elog!("device_web_logout_all failed: {e}"); device_web_error(&e) })
    }

    pub async fn device_web_pin_set(&self, pin: &str, token: Option<&str>) -> Result<Value, String> {
        if pin.len() != 6 || !pin.bytes().all(|b| b.is_ascii_digit()) {
            return Err("PIN 要是 6 位數字。".into());
        }
        let Some(t) = token.filter(|t| !t.is_empty()) else { return Err(crate::err_code::signed_out("無法設網頁的 PIN")) };
        self.signed_required("device_web_pin_set", Some(json!({ "pin": pin })), Some(t), crate::err_code::signed_out("無法設網頁的 PIN")).await.map_err(|e| { elog!("device_web_pin_set failed: {e}"); web_pin_error(&e) })
    }

    pub async fn launch_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_launch_body(body)?;
        self.signed_required("launch", Some(b), token, crate::err_code::signed_out("無法替電腦開新夥伴")).await
    }

    pub async fn launchers_signed(&self, ids: Option<&[String]>, token: Option<&str>) -> Result<Value, String> {
        let b = build_launchers_body(ids)?;
        self.signed_required("launchers", Some(b), token, crate::err_code::signed_out("無法查詢電腦的啟動設定")).await
    }

    pub async fn launch_cancel_signed(&self, id: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_launch_cancel_body(id)?;
        self.signed_required("launch_cancel", Some(b), token, crate::err_code::signed_out("無法取消這次開窗")).await
    }

    pub async fn partner_op_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_op_body(body)?;
        self.signed_required("partner_op", Some(b), token, crate::err_code::signed_out("無法管理夥伴視窗")).await
    }

    pub async fn partner_archive_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_archive_body(body)?;
        self.signed_required("partner_archive", Some(b), token, crate::err_code::signed_out("無法封存夥伴")).await
    }

    pub async fn partner_usage_since_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_usage_since_body(body)?;
        self.signed_required("partner_usage_since", Some(b), token, crate::err_code::signed_out("無法重新起算用量")).await
    }

    pub async fn read_sync_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_read_sync_body(body)?;
        self.signed_required("read_sync", Some(b), token, crate::err_code::signed_out("無法同步已讀")).await
    }

    pub async fn acct_list_signed(&self, node: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_list_body(node)?;
        self.signed_required("acct_list", Some(b), token, crate::err_code::signed_out("無法查看電腦的帳號")).await
    }

    pub async fn acct_ask_signed(&self, node: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_ask_body(node)?;
        if !self.link.is_on() {
            return Ok(Value::Null);
        }
        self.signed_required("acct_list", Some(b), token, crate::err_code::signed_out("無法查看電腦的帳號")).await
    }

    pub async fn acct_roster_signed(&self, token: Option<&str>) -> Result<Value, String> {
        self.signed_required("acct_roster", Some(json!({})), token, crate::err_code::signed_out("無法查看帳號列表")).await
    }

    pub async fn quota_share_signed(&self, create: bool, vendor: &str, account: &str, token: Option<&str>) -> Result<Value, String> {
        let action = if create { "acct_share_create" } else { "acct_share_revoke" };
        self.signed_required(action, Some(json!({ "vendor": vendor, "account": account })), token, crate::err_code::signed_out("無法變更查詢代碼")).await
    }

    pub async fn acct_switch_signed(&self, node: &str, vendor: &str, email: &str, client_id: Option<&str>, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_switch_body(node, vendor, email, client_id)?;
        self.signed_required("acct_switch", Some(b), token, crate::err_code::signed_out("無法切換電腦的帳號")).await
    }

    pub async fn acct_switch_status(&self, ids: &[String]) -> Result<Value, String> {
        self.api("acct_switch_status", Some(build_acct_status_body(ids)?)).await
    }

    pub async fn acct_switch_cancel(&self, id: &str) -> Result<Value, String> {
        self.api("acct_switch_cancel", Some(build_acct_cancel_body(id)?)).await
    }

    pub async fn partner_ops_signed(&self, ids: &[String], token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_ops_body(ids)?;
        self.signed_required("partner_ops", Some(b), token, crate::err_code::signed_out("無法查詢管理操作的進度")).await
    }

    pub async fn room_read(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool) -> Result<Value, String> {
        self.api(&build_room_read_action(room, agent, since, limit, mark, None)?, None).await
    }

    pub async fn room_read_as(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool, held_to: Option<u64>, token: Option<&str>) -> Result<Value, String> {
        self.signed_optional(&build_room_read_action(room, agent, since, limit, mark, held_to)?, None, token).await
    }

    pub async fn rooms_as(&self, token: Option<&str>) -> Result<Value, String> {
        self.signed_optional("room_list", None, token).await
    }

    pub async fn group_signed(&self, action: &str, raw: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_group_body(action, raw)?;
        self.signed_required(action, Some(b), token, crate::err_code::signed_out("無法使用群組")).await
    }

    pub async fn pair_signed(&self, action: &str, raw: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_pair_body(action, raw, &self.window_name())?;
        self.signed_required(action, Some(b), token, crate::err_code::signed_out("無法使用兩人對話")).await
    }

    pub async fn room_post_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_room_post_body(body)?;
        self.signed_required("room_post", Some(b), token, crate::err_code::signed_out("無法在群組發言")).await
    }

    pub async fn sent_status(&self, ids: &[String]) -> Result<Value, String> {
        let b = build_sent_status_body(ids)?;
        let v = self.api("sent_status", Some(b)).await?;
        Ok(v.get("status").cloned().unwrap_or(json!([])))
    }
}
