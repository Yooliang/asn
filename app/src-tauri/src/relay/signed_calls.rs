//! Relay：各個簽章呼叫的薄包裝（寄信、歷史、換設備、夥伴操作、群組…）。
use super::*;

impl Relay {
    pub async fn send(&self, payload: &Value) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        // 後端不擋同節點寄信；與本機視窗聊天是這個程式的主要用途，所以放行（asn-cli 也放行同節點，只擋寄給自己這個視窗）
        self.api("send", Some(without_person(b))).await
    }

    /// ASN 視窗裡人打的字：帶登入憑證（有的話）讓後台標成本人（trust=owner）。沒有憑證＝和 send 完全一樣
    pub async fn send_signed(&self, payload: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        let b = if token.map_or(false, |t| !t.is_empty()) { b } else { without_person(b) };
        self.api_signed("send", Some(b), token).await
    }

    /// 往來記錄（#108）：一定要登入憑證（後台用簽章認人；節點金鑰 AI 也拿得到，不夠）。沒憑證直接回錯，不打後台
    /// before＝只要早於這個時間的（往上捲載入更舊的信）、limit＝筆數（後台上限 200）；都沒給就和從前一樣取最近的一批
    pub async fn chat_history(&self, node: &str, agent: &str, partner_id: Option<&str>, before: Option<&str>, limit: Option<u64>, token: Option<&str>) -> Result<Value, String> {
        let body = with_before(with_partner_id(build_history_body(node, agent, limit)?, partner_id), before);
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法取得雲端的往來記錄"))?;
        self.api_signed("chat_history", Some(body), Some(t)).await
    }

    /// 指定接班（#153）：一定要登入憑證（後台用簽章認人）。沒憑證直接回錯，不打後台
    pub async fn partner_succeed(&self, predecessor: &str, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let body = build_succeed_body(predecessor, node, name)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法指定接班"))?;
        self.api_signed("partner_succeed", Some(body), Some(t)).await
    }

    /// 設備改名（#1388）：本人替自己的任一台設備改名，一定要本人簽章（後台核對送請求的這台和要改的那台都是本人的）。
    /// 沒憑證直接回錯，不打後台。成功回 { ok, name, changed }；失敗回給人看的話
    pub async fn device_rename(&self, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_RENAME_LOGIN)?;
        self.api_signed("device_rename", Some(json!({ "node": node, "name": name })), Some(t)).await.map_err(|e| device_rename_error(&e))
    }

    /// 新設備第一次連上時「是不是取代舊的」要問的卡片（#1860 H）：要本人簽章。回 { cards: [{ node, name, platform, created_at, candidates: [{ node, name, last_seen }] }] }
    pub async fn device_replace_candidates(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace_candidates", Some(json!({})), Some(t)).await.map_err(|e| device_replace_error(&e))
    }

    /// 取代：舊設備移到「已移除的設備」，新設備沿用舊名字（#1860 H）。回 { ok, already, renamed }
    pub async fn device_replace(&self, new: &str, old: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace", Some(json!({ "new": new, "old": old })), Some(t)).await.map_err(|e| device_replace_error(&e))
    }

    /// 不取代、兩台都留（之後不再問這台新設備）（#1860 H）。回 { ok }
    pub async fn device_replace_dismiss(&self, new: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace_dismiss", Some(json!({ "new": new })), Some(t)).await.map_err(|e| device_replace_error(&e))
    }

    /// 可被接班的夥伴清單（#153）：同樣要登入憑證
    pub async fn partner_list(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法取得夥伴清單"))?;
        self.api_signed("partner_list", Some(json!({})), Some(t)).await
    }

    /// 遠端開新夥伴（手機用，#158）：一定要本人簽章（後台用簽章證明這個節點是本人的才准下令）。沒憑證直接回錯，不打後台
    pub async fn launch_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_launch_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法替電腦開新夥伴"))?;
        self.api_signed("launch", Some(b), Some(t)).await
    }

    pub async fn launchers_signed(&self, ids: Option<&[String]>, token: Option<&str>) -> Result<Value, String> {
        let b = build_launchers_body(ids)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法查詢電腦的啟動設定"))?;
        self.api_signed("launchers", Some(b), Some(t)).await
    }

    pub async fn launch_cancel_signed(&self, id: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_launch_cancel_body(id)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法取消這次開窗"))?;
        self.api_signed("launch_cancel", Some(b), Some(t)).await
    }

    pub async fn partner_op_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_op_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法管理夥伴視窗"))?;
        self.api_signed("partner_op", Some(b), Some(t)).await
    }

    /// 封存／取消封存夥伴（電腦與手機共用，記在帳號層）：要本人簽章；沒憑證在打後台之前就回錯。回 { ok, archived }
    pub async fn partner_archive_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_archive_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法封存夥伴"))?;
        self.api_signed("partner_archive", Some(b), Some(t)).await
    }

    /// 用量列「重新起算」（電腦與手機共用，起算點記在後台、以夥伴為單位）：要本人簽章；沒憑證在打後台之前就回錯。回 { ok, since_at, since_total }
    pub async fn partner_usage_since_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_usage_since_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法重新起算用量"))?;
        self.api_signed("partner_usage_since", Some(b), Some(t)).await
    }

    /// 已讀多端同步（電腦與手機共用）：要本人簽章；沒憑證在打後台之前就回錯。送出 marks（可空，只取回），回 { ok, marks }
    pub async fn read_sync_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_read_sync_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法同步已讀"))?;
        self.api_signed("read_sync", Some(b), Some(t)).await
    }

    /// 遠端切換 Claude 帳號（手機用，#227；設計見 acct_remote.rs，後台同一組動作）：看某台電腦回報的帳號清單。要本人簽章；沒憑證在打後台之前就回錯
    pub async fn acct_list_signed(&self, node: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_list_body(node)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法查看電腦的帳號"))?;
        self.api_signed("acct_list", Some(b), Some(t)).await
    }

    /// 帳號列表（#374，電腦與手機共用）：本人所有設備回報的帳號與額度。一定要本人簽章（後台沒簽章回 forbidden）；沒憑證在打後台之前就回錯
    pub async fn acct_roster_signed(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法查看帳號列表"))?;
        self.api_signed("acct_roster", Some(json!({})), Some(t)).await
    }

    /// 額度查詢代碼（todo-next-193）：開或撤。要本人簽章；開的時候回 { code }，只有這一次拿得到
    pub async fn quota_share_signed(&self, create: bool, vendor: &str, account: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法變更查詢代碼"))?;
        let action = if create { "acct_share_create" } else { "acct_share_revoke" };
        self.api_signed(action, Some(json!({ "vendor": vendor, "account": account })), Some(t)).await
    }

    /// 送出「切換帳號」指令（只帶目標 email）。要本人簽章；回 { id }
    pub async fn acct_switch_signed(&self, node: &str, email: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_switch_body(node, email)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法切換電腦的帳號"))?;
        self.api_signed("acct_switch", Some(b), Some(t)).await
    }

    /// 查切換指令的結果。後台只看得到「自己送出的」指令，所以用節點金鑰即可（不需要簽章）。回 { switches: [...] }
    pub async fn acct_switch_status(&self, ids: &[String]) -> Result<Value, String> {
        self.api("acct_switch_status", Some(build_acct_status_body(ids)?)).await
    }

    pub async fn acct_switch_cancel(&self, id: &str) -> Result<Value, String> {
        self.api("acct_switch_cancel", Some(build_acct_cancel_body(id)?)).await
    }

    /// 查管理操作的進度（手機用）：同樣要本人簽章。回 { ops: [...] }
    pub async fn partner_ops_signed(&self, ids: &[String], token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_ops_body(ids)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法查詢管理操作的進度"))?;
        self.api_signed("partner_ops", Some(b), Some(t)).await
    }

    /// 讀群組訊息（手機用）：和電腦版同一條路（節點金鑰，限成員）。回 { messages, last_seq }
    pub async fn room_read(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool) -> Result<Value, String> {
        self.api(&build_room_read_action(room, agent, since, limit, mark)?, None).await
    }

    /// 讀群組訊息（電腦與手機）：有登入憑證就帶上（本人在跨租戶群組用 ~u:<帳號> 的身分才讀得到）；沒憑證＝照舊用節點金鑰
    pub async fn room_read_as(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool, token: Option<&str>) -> Result<Value, String> {
        let a = build_room_read_action(room, agent, since, limit, mark)?;
        match token.filter(|t| !t.is_empty()) {
            Some(t) => self.api_signed(&a, None, Some(t)).await,
            None => self.api(&a, None).await,
        }
    }

    /// 群組列表（電腦與手機）：有登入憑證就帶上，後台才會把「本人是成員」的跨租戶群組一起列出（含 external、is_host）
    pub async fn rooms_as(&self, token: Option<&str>) -> Result<Value, String> {
        match token.filter(|t| !t.is_empty()) {
            Some(t) => self.api_signed("room_list", None, Some(t)).await,
            None => self.api("room_list", None).await,
        }
    }

    /// 真人的群組動作（建群組、邀請、接受邀請、退出、帶自己的 AI、主持人確認…）：一定要本人簽章；沒憑證在打後台之前就回錯。動作與內容先整理、格式擋在前面
    pub async fn group_signed(&self, action: &str, raw: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_group_body(action, raw)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法使用群組"))?;
        self.api_signed(action, Some(b), Some(t)).await
    }    /// 群組發言（手機用）：一定要本人簽章（後台才會標成本人發言）。沒憑證在打後台之前就回錯

    pub async fn room_post_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_room_post_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out("無法在群組發言"))?;
        self.api_signed("room_post", Some(b), Some(t)).await
    }

    pub async fn sent_status(&self, ids: &[String]) -> Result<Value, String> {
        let b = build_sent_status_body(ids)?;
        let v = self.api("sent_status", Some(b)).await?;
        Ok(v.get("status").cloned().unwrap_or(json!([])))
    }
}
