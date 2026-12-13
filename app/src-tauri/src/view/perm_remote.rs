//! 手機回答 Claude 夥伴的權限框（#853，0.2.6）。電腦發現權限框就建請求，手機（本人簽章）按一個選項，
//! 電腦領到後全部重查（`partner_phone_answer`），才送那個數字鍵。後台見 supabase/functions/_shared/perm_request.ts。
//!
//! 也涵蓋 AI 用選項框問的問題（AskUserQuestion）：單選能按，多選和一次多題看得到但不能按。
//!
//! 夥伴畫面原本不離開電腦，這裡是唯一的例外：只有權限框和選項框的文字與選項，只有 Claude 夥伴，只有這一個入口。
//! `term_remote` 拒絕夥伴視窗的規則不動。內容經後台、只給本人，沒有端對端加密（擁有者定，設備金鑰放 0.2.7）。
use std::collections::HashMap;

/// 本人在這台電腦的對話裡回答自己夥伴的框（#2439）：同一份內容、同一支送鍵，只給本機畫面
#[cfg(feature = "gui")] #[path = "ask_local.rs"]
pub(crate) mod ask_local;

/// 和後台 migration 的 expires_at 相同：到了就當這筆結束，框還在就重發
const REQ_TTL_MS: u64 = 600_000;
/// 同一個框最多發幾次（10 分鐘一次，共一小時），之後只留本機提示
const MAX_SENDS: u32 = 6;
/// 建立失敗後隔多久再試（後台還沒部署、連不上、這扇視窗還有舊的一筆）
const RETRY_MS: u64 = 60_000;
pub const TICK_SECS: u64 = 3;
/// 領取手機決定（perm_req_take）的保底間隔：後台決定後會敲門鈴叫醒（#2161 3d），門鈴漏了最久等這麼久。
/// 掃描與建立／撤回仍每 [`TICK_SECS`] 一輪（寬限與穩定輪數以輪計，不能因叫醒多跑）
pub const TAKE_FALLBACK_SECS: u64 = 10;
/// 連續幾輪（每輪 3 秒）都看不到框才撤回：游標移開再移回、畫面重畫的空檔不算框不見了（#921）
const ABSENT_GRACE: u32 = 3;
/// 同一扇視窗出現新的內容，要連續幾輪都是同一個才算換了一個框：換題的過渡畫面每輪都在變，湊不滿（#921）
const SWITCH_STABLE: u32 = 2;

// 使用者關掉了「權限框傳到其他設備」（存在 bridge.json 的 perm_phone_off）
user_off_switch!();

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Create { name: String, hash: String },
    Cancel { id: String },
}

#[derive(Debug)]
struct Track {
    hash: String,
    id: Option<String>,
    sends: u32,
    next_try_ms: u64,
    /// 連續幾輪沒有看到這個框
    absent: u32,
    /// 換題的候選：（新內容的雜湊, 連續看到幾輪）
    cand: Option<(String, u32)>,
}

impl Track {
    fn new(hash: &str) -> Self {
        Track { hash: hash.to_string(), id: None, sends: 0, next_try_ms: 0, absent: 0, cand: None }
    }
}

/// 每扇視窗的請求狀態。純邏輯，不碰網路
#[derive(Debug, Default)]
pub struct Tracker {
    tracks: HashMap<String, Track>,
}

impl Tracker {
    /// offers＝現在畫面上的權限框（視窗名, 雜湊）。回這一輪要做的事
    pub fn plan(&mut self, offers: &[(String, String)], now_ms: u64) -> Vec<Action> {
        let mut out = Vec::new();
        let missing: Vec<String> = self.tracks.keys().filter(|k| !offers.iter().any(|(n, _)| n == *k)).cloned().collect();
        for name in missing {
            // 撤回寬限：連續 ABSENT_GRACE 輪都沒有框才撤回；寬限期間視同請求還在
            let Some(track) = self.tracks.get_mut(&name) else { continue };
            track.absent += 1;
            track.cand = None;
            if track.absent >= ABSENT_GRACE {
                if let Some(id) = self.tracks.remove(&name).and_then(|t| t.id) {
                    out.push(Action::Cancel { id });
                }
            }
        }
        for (name, hash) in offers {
            let track = self.tracks.entry(name.clone()).or_insert_with(|| Track::new(hash));
            track.absent = 0;
            if track.hash == *hash {
                track.cand = None;
            } else {
                // 同一扇視窗出現不一樣的內容：新內容連續 SWITCH_STABLE 輪都一樣才算換了一個框
                let seen = match &track.cand {
                    Some((h, n)) if h == hash => n + 1,
                    _ => 1,
                };
                if seen < SWITCH_STABLE {
                    track.cand = Some((hash.clone(), seen));
                    continue; // 還在過渡：舊的那筆照舊，也不建新的
                }
                // 換定了：舊的那筆不能再用
                if let Some(id) = track.id.take() {
                    out.push(Action::Cancel { id });
                }
                *track = Track::new(hash);
            }
            if track.id.is_some() && now_ms >= track.next_try_ms {
                track.id = None; // 到期了，後台那筆已經過期
            }
            if track.id.is_none() && track.sends < MAX_SENDS && now_ms >= track.next_try_ms {
                out.push(Action::Create { name: name.clone(), hash: hash.clone() });
            }
        }
        out
    }

    pub fn created(&mut self, name: &str, id: &str, now_ms: u64) {
        if let Some(t) = self.tracks.get_mut(name) {
            t.id = Some(id.to_string());
            t.sends += 1;
            t.next_try_ms = now_ms + REQ_TTL_MS;
        }
    }

    pub fn create_failed(&mut self, name: &str, now_ms: u64) {
        if let Some(t) = self.tracks.get_mut(name) {
            t.next_try_ms = now_ms + RETRY_MS;
        }
    }

    /// 手機決定了：拿走這筆（只能拿一次），回（視窗名, 雜湊）。同一個框不再發，換框或框不見才重來
    pub fn take(&mut self, id: &str) -> Option<(String, String)> {
        let (name, t) = self.tracks.iter_mut().find(|(_, t)| t.id.as_deref() == Some(id))?;
        t.id = None;
        t.sends = MAX_SENDS;
        Some((name.clone(), t.hash.clone()))
    }

    pub fn has_active(&self) -> bool {
        self.tracks.values().any(|t| t.id.is_some())
    }
}

/// 這一刻要不要發 perm_req_take：沒有進行中的請求絕不發；有的話，被門鈴叫醒就立刻發，否則等到距上次領取滿保底間隔
pub fn should_take(has_active: bool, secs_since_last_take: u64, woken: bool) -> bool {
    has_active && (woken || secs_since_last_take >= TAKE_FALLBACK_SECS)
}

/// 這一位的代號能不能報給後台。暫時代號（還沒向後台要到號）只在本機用，格式和正式的一樣，
/// 帶上去後台查不到會整筆不收，所以不帶；沒有目錄（橋沒在跑）也不帶
#[cfg(any(feature = "gui", test))]
fn reportable(directory: Option<&crate::partner::directory::PartnerDirectory>, id: &crate::partner::id::PartnerId) -> Option<String> {
    directory.filter(|d| !d.is_pending(id)).map(|_| id.to_string())
}

/// 送一筆 perm_req_create。有代號就帶上（手機靠它認是哪一位在問）。
/// 只有後台回 not_found 才不帶代號再送一次（剛要到的號，名字要等下一次名單同步才有），和沒帶代號的舊行為一樣；只重送這一次
#[cfg(any(feature = "gui", test))]
async fn send_create<F, Fut>(body: serde_json::Value, partner_id: Option<String>, mut send: F) -> Result<serde_json::Value, String>
where
    F: FnMut(serde_json::Value) -> Fut,
    Fut: std::future::Future<Output = Result<serde_json::Value, String>>,
{
    let Some(id) = partner_id else { return send(body).await };
    let mut named = body.clone();
    named["partner_id"] = serde_json::Value::String(id);
    match send(named).await {
        Err(e) if e.ends_with(" HTTP 404 not_found") => send(body).await,
        other => other,
    }
}

/// 詢問框按下「允許／拒絕」之後在那位的對話記一行（#3163）。回 true＝後台確實寄了；寄不成寫 log
#[cfg(any(feature = "gui", test))]
pub(crate) async fn note_answer(relay: &crate::relay::Relay, partner_id: &str, code: Option<&str>) -> bool {
    let Some(code) = code else { return false };
    let sent = crate::bridge::partner_ops::chat_note::send_chat_note(relay, partner_id, code).await;
    sent.map_err(|why| elog!("[ASN] chat-note {code}: {why}")).is_ok()
}

#[cfg(feature = "gui")]
mod live {
    use super::*;
    use crate::launch::term::{self, LiveTerms, PhoneOffer};
    use crate::relay::Relay;
    use serde_json::{json, Value};
    use std::path::Path;
    use std::sync::Arc;

    /// 現在要傳到手機的權限框（連同是哪一位夥伴）。開關關著、讀不到都算沒有，已發的那筆會被撤回。
    /// 照提醒上的夥伴代號找；提醒上沒有代號（還沒認到是哪一位）的這一輪不傳，同名的兩扇視窗各算各的
    async fn current_offers(terms: &Arc<LiveTerms>) -> Vec<(crate::partner::id::PartnerId, PhoneOffer)> {
        if user_off() {
            return Vec::new();
        }
        let partners: Vec<crate::partner::id::PartnerId> = term::askable_partners();
        if partners.is_empty() {
            return Vec::new();
        }
        let terms = terms.clone();
        tokio::task::spawn_blocking(move || partners.into_iter().filter_map(|p| term::partner_phone_offer(&terms, &p).ok().map(|o| (p, o))).collect::<Vec<_>>()).await.unwrap_or_default()
    }

    #[allow(dead_code)]
    pub async fn current_window_offers(terms: &Arc<LiveTerms>) -> Vec<(term::PartnerNotice, PhoneOffer)> {
        if user_off() {
            return Vec::new();
        }
        let notices = term::askable_window_notices();
        if notices.is_empty() {
            return Vec::new();
        }
        let terms = terms.clone();
        tokio::task::spawn_blocking(move || notices.into_iter().filter_map(|n| term::window_phone_offer(&terms, &n).ok().map(|o| (n, o))).collect::<Vec<_>>()).await.unwrap_or_default()
    }

    #[allow(dead_code)]
    pub async fn answer_window(terms: &Arc<LiveTerms>, notice: term::PartnerNotice, hash: &str, n: u32) -> Result<(), String> {
        let (terms, hash) = (terms.clone(), hash.to_string());
        tokio::task::spawn_blocking(move || term::window_phone_answer(&terms, &notice, &hash, n)).await.unwrap_or_else(|e| Err(e.to_string()))
    }

    #[allow(dead_code)]
    pub fn window_offer_body(o: &PhoneOffer, launch_id: Option<&str>) -> Value {
        let mut body = offer_body(o);
        if let Some(id) = launch_id {
            body["launch_id"] = json!(id);
        }
        body
    }

    async fn result(relay: &Relay, data_dir: &Path, id: &str, status: &str, hash: &str, detail: &str) {
        let _ = relay.api("perm_req_result", Some(json!({ "id": id, "status": status, "detail": detail }))).await;
        crate::term_remote::log_event(data_dir, &format!("perm_{status}"), id, hash, 0, detail);
    }

    async fn execute_taken(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, row: &Value) {
        let Some(id) = row.get("id").and_then(Value::as_str) else { return };
        // 追蹤表的鍵就是夥伴代號（見 `tick`）；認不出是哪一位就當沒有這個提示，不退回拿名字猜
        let Some((partner, hash)) = tracker.take(id).and_then(|(key, hash)| Some((key.parse::<crate::partner::id::PartnerId>().ok()?, hash))) else {
            result(relay, data_dir, id, "failed", "-", "電腦上已經沒有這個提示").await;
            return;
        };
        let body_hash = row.get("body_hash").and_then(Value::as_str).unwrap_or("");
        let Some(n) = row.get("choice_n").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()) else {
            result(relay, data_dir, id, "failed", &hash, "缺少選項").await;
            return;
        };
        if body_hash != hash {
            result(relay, data_dir, id, "failed", &hash, "內容已經變了，沒有送出").await;
            return;
        }
        let (terms, n2, hash2, who) = (terms.clone(), n, hash.clone(), partner.to_string());
        let sent = tokio::task::spawn_blocking(move || term::partner_phone_answer(&terms, &partner, &hash2, n2)).await.unwrap_or_else(|e| Err(e.to_string()));
        match sent {
            // `noted`＝對話小字已經由後台記了（#3163），按的那台看到它不再另寫
            Ok(code) => result(relay, data_dir, id, "done", &hash, if note_answer(relay, &who, code).await { "noted" } else { "" }).await,
            Err(e) => result(relay, data_dir, id, "failed", &hash, &e).await,
        }
    }

    /// 領取手機的決定並執行（只有進行中的請求才會呼叫）。回傳 true＝後台有回應
    pub async fn take_step(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker) -> bool {
        let Ok(v) = relay.api("perm_req_take", Some(json!({}))).await else { return false };
        for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
            execute_taken(relay, terms, data_dir, tracker, &row).await;
        }
        true
    }

    /// 一個框給畫面看的內容。傳到手機（`tick`）和這台電腦的對話（`ask_local`）用同一份
    pub(crate) fn offer_body(o: &PhoneOffer) -> Value {
        let options: Vec<Value> = o.options.iter().map(|x| json!({ "n": x.n, "label": x.label })).collect();
        let mut body = json!({ "window_name": o.name, "prompt_text": o.text, "complete": o.complete, "options": options, "hash": o.hash });
        // #1445：權限框另外帶完整選項、危險代碼、截斷前字數（舊後台不認得這幾欄，會照舊只收上面那些）
        if !o.options_full.is_empty() {
            let full: Vec<Value> = o.options_full.iter().map(|x| json!({ "n": x.n, "label": x.label, "kind": crate::launch::claude_screen::option_kind_code(x.kind) })).collect();
            body["options_full"] = json!(full);
            body["risk"] = json!({ "codes": o.risk.codes, "uncertain": o.risk.uncertain });
            body["full_len"] = json!(o.full_len);
        }
        body
    }

    /// 一般一輪（每 TICK_SECS）：掃描、建立／撤回；take_due＝這一輪該不該順便領取（由呼叫端用 should_take 決定）。回傳這輪有沒有領取
    pub async fn tick(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, take_due: bool) -> bool {
        let offers = current_offers(terms).await;
        // 追蹤表的鍵用夥伴代號：同名的兩扇視窗不會共用一筆請求
        let keys: Vec<(String, String)> = offers.iter().map(|(p, o)| (p.to_string(), o.hash.clone())).collect();
        let now = crate::auth::now_ms();
        for action in tracker.plan(&keys, now) {
            match action {
                Action::Cancel { id } => result(relay, data_dir, &id, "cancelled", "-", "提示已經不在了").await,
                Action::Create { name, hash } => {
                    let Some((p, o)) = offers.iter().find(|(p, o)| p.to_string() == name && o.hash == hash) else { continue };
                    let body = offer_body(o);
                    let partner_id = reportable(terms.directory().as_ref(), p);
                    let sent = send_create(body, partner_id, |b| relay.api("perm_req_create", Some(b))).await;
                    match sent.ok().and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string)) {
                        Some(id) => {
                            tracker.created(&name, &id, now);
                            crate::term_remote::log_event(data_dir, "perm_created", &id, &hash, o.text.len(), "");
                        }
                        None => tracker.create_failed(&name, now),
                    }
                }
            }
        }
        take_due && tracker.has_active() && take_step(relay, terms, data_dir, tracker).await
    }

}

#[cfg(feature = "gui")]
pub(crate) use live::offer_body;
#[cfg(feature = "gui")]
pub use live::{answer_window, current_window_offers, take_step, tick, window_offer_body};

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000_000;
    fn offer(name: &str, hash: &str) -> (String, String) {
        (name.to_string(), hash.to_string())
    }
    fn create(name: &str, hash: &str) -> Action {
        Action::Create { name: name.into(), hash: hash.into() }
    }

    #[test]
    fn 領取判斷_真值表() {
        for secs in [0, 5, TAKE_FALLBACK_SECS, 999] {
            for woken in [false, true] {
                assert!(!should_take(false, secs, woken), "沒有進行中的請求絕不領取（{secs} 秒、叫醒={woken}）");
            }
        }
        assert!(!should_take(true, 0, false), "剛領過、沒叫醒：不領");
        assert!(!should_take(true, TAKE_FALLBACK_SECS - 1, false), "未到保底：不領");
        assert!(should_take(true, TAKE_FALLBACK_SECS, false), "到保底：領");
        assert!(should_take(true, TAKE_FALLBACK_SECS + 30, false));
        assert!(should_take(true, 0, true), "門鈴叫醒：立即領");
    }

    #[test]
    fn 領取保底_常數守門() {
        assert_eq!(TICK_SECS, 3, "golden 會寫進這個值");
        assert_eq!(TAKE_FALLBACK_SECS, 10);
        assert!(TAKE_FALLBACK_SECS > TICK_SECS, "保底比掃描輪慢才有意義");
        assert!(TAKE_FALLBACK_SECS * 12 <= 120, "手機決定有效期 120 秒內至少領 12 次");
    }

    #[test]
    fn 守門_輪詢叫醒只領取_不多跑掃描() {
        let lib = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs")).replace("\r\n", "\n");
        let start = lib.find("fn start_perm_remote_poller(").expect("找不到 start_perm_remote_poller");
        let body = &lib[start..];
        let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
        for need in ["perm_wake", "TAKE_FALLBACK_SECS", "should_take(", "take_step("] {
            assert!(body.contains(need), "start_perm_remote_poller 要用 {need}");
        }
        // 叫醒的分支裡不能呼叫 tick（掃描與寬限以輪計）
        let wake_arm = body.split("perm_wake.notified()").nth(1).expect("要等 perm_wake");
        assert!(!wake_arm.contains("perm_remote::tick("), "叫醒只領取，不跑掃描");
    }

    const PID: &str = "p_00000000000000000007";
    const NOT_FOUND: &str = "perm_req_create HTTP 404 not_found";

    /// 照 `replies` 的順序回應，記下每次實際送出的內容
    async fn sent_with(partner_id: Option<&str>, replies: &[Result<(), &str>]) -> (Vec<serde_json::Value>, bool) {
        let seen = std::sync::Mutex::new(Vec::new());
        let mut left = replies.iter();
        let out = send_create(serde_json::json!({ "window_name": "甲" }), partner_id.map(str::to_string), |b| {
            seen.lock().unwrap().push(b);
            let r = left.next().map_or(Err("多送了".to_string()), |r| (*r).map(|_| serde_json::json!({ "id": "r1" })).map_err(str::to_string));
            async move { r }
        })
        .await;
        (seen.into_inner().unwrap(), out.is_ok())
    }

    #[tokio::test]
    async fn 帶夥伴代號_收下就只送一次() {
        let (seen, ok) = sent_with(Some(PID), &[Ok(())]).await;
        assert!(ok);
        assert_eq!(seen, vec![serde_json::json!({ "window_name": "甲", "partner_id": PID })]);
    }

    #[tokio::test]
    async fn 後台查不到那一位_不帶代號重送() {
        let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Ok(())]).await;
        assert!(ok);
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[1], serde_json::json!({ "window_name": "甲" }), "第二次和以前一樣，只靠視窗名");
    }

    #[tokio::test]
    async fn 重送只有一次_沒帶代號的與別的錯都不重送() {
        let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Err(NOT_FOUND), Ok(())]).await;
        assert_eq!((seen.len(), ok), (2, false), "不帶代號還是被退就算了");
        let (seen, ok) = sent_with(None, &[Err(NOT_FOUND), Ok(())]).await;
        assert_eq!((seen.len(), ok), (1, false), "本來就沒帶代號");
        for e in ["perm_req_create HTTP 409 busy", "perm_req_create HTTP 400 bad_request", "perm_req_create HTTP 500", "perm_req_create 連線失敗：timed out"] {
            let (seen, ok) = sent_with(Some(PID), &[Err(e), Ok(())]).await;
            assert_eq!((seen.len(), ok), (1, false), "{e}");
        }
    }

    #[test]
    fn 暫時代號不帶_要到正式的才帶() {
        use crate::bridge::core::DirectoryToken;
        use crate::partner::directory::PartnerDirectory;
        use crate::partner::id::{PartnerId, SourceName};
        use crate::partner::record::{Engine, Observation, Presence};
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        d.load(&token, gen, work.path(), 0);
        let window = Observation { name: SourceName::from("甲".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: Some("sess-0001".parse().unwrap()), process: None, terminal: None, worker_id: None };
        let temp = d.ingest(&token, gen, vec![window], 10).expect("寫得進目錄").remove(0);
        assert!(d.is_pending(&temp), "前提：新視窗拿到的是暫時代號");
        assert_eq!(reportable(Some(&d), &temp), None);
        let real: PartnerId = PID.parse().unwrap();
        d.claimed(&token, gen, &temp, &real);
        assert!(!d.is_pending(&real));
        assert_eq!(reportable(Some(&d), &real).as_deref(), Some(PID));
        assert_eq!(reportable(None, &real), None, "沒有目錄就不帶");
    }

    #[test]
    fn 守門_建請求走代號篩選與重送出口() {
        let src = include_str!("perm_remote.rs").replace("\r\n", "\n");
        let tick = &src[src.find("pub async fn tick(").expect("找不到 tick")..];
        let tick = &tick[..tick.find("\n    }\n").expect("tick 的結尾")];
        assert!(tick.contains("reportable(terms.directory().as_ref(), p)"), "代號要先過暫時代號那一關");
        assert!(tick.contains("send_create(body, partner_id,"), "建請求走 send_create");
        assert!(!tick.contains(r#"relay.api("perm_req_create", Some(body))"#), "不能繞過去直接送");
    }

    #[test]
    fn 新的框建一筆_建好後不重複建() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        assert_eq!(t.plan(&o, NOW), vec![create("甲", "h1")]);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&o, NOW + 3000), vec![]);
        assert!(t.has_active());
    }

    #[test]
    fn 連續三輪沒有框才撤回() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[], NOW + 3000), vec![], "第 1 輪沒有框：寬限");
        assert_eq!(t.plan(&[], NOW + 6000), vec![], "第 2 輪沒有框：寬限");
        assert!(t.has_active(), "寬限期間視同請求還在");
        assert_eq!(t.plan(&[], NOW + 9000), vec![Action::Cancel { id: "r1".into() }], "第 3 輪才撤回");
        assert!(!t.has_active());
        assert_eq!(t.plan(&[], NOW + 12000), vec![]);
    }

    #[test]
    fn 框消失一兩輪又回來_不撤回也不重建() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.created("甲", "r1", NOW);
        // 消失一輪又回來
        assert_eq!(t.plan(&[], NOW + 3000), vec![]);
        assert_eq!(t.plan(&o, NOW + 6000), vec![]);
        // 消失兩輪又回來
        assert_eq!(t.plan(&[], NOW + 9000), vec![]);
        assert_eq!(t.plan(&[], NOW + 12000), vec![]);
        assert_eq!(t.plan(&o, NOW + 15000), vec![]);
        // 回來之後計數歸零：再空兩輪還是不撤回
        assert_eq!(t.plan(&[], NOW + 18000), vec![]);
        assert_eq!(t.plan(&[], NOW + 21000), vec![]);
        assert!(t.has_active());
        assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())), "還是原來那一筆");
    }

    #[test]
    fn 換題中間畫面每輪都變_不建() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        for (i, h) in ["x1", "x2", "x3", "x4"].iter().enumerate() {
            assert_eq!(t.plan(&[offer("甲", h)], NOW + 3000 * (i as u64 + 1)), vec![], "過渡畫面 {h}");
        }
        assert!(t.has_active(), "舊的那筆沒動");
        // 中間夾回原來的框：候選作廢，之後要重新數
        assert_eq!(t.plan(&[offer("甲", "h1")], NOW + 20000), vec![]);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 23000), vec![]);
    }

    #[test]
    fn 換了一個框_穩定兩輪才撤舊建新() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![], "第 1 輪：候選");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h2")], "第 2 輪：換定了");
    }

    #[test]
    fn 候選在過渡中改變就重數() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![]);
        assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 6000), vec![], "候選改了，從 1 重數");
        assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h3")]);
    }

    #[test]
    fn 過期了框還在就重發_最多六次() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        let mut now = NOW;
        for i in 0..MAX_SENDS {
            assert_eq!(t.plan(&o, now), vec![create("甲", "h1")], "第 {i} 次");
            t.created("甲", &format!("r{i}"), now);
            assert_eq!(t.plan(&o, now + REQ_TTL_MS - 1), vec![], "到期前不重發");
            now += REQ_TTL_MS;
        }
        assert_eq!(t.plan(&o, now), vec![], "六次之後不再發");
        assert!(!t.has_active());
        // 框結束後再出現同樣的內容，是新的一個框
        for i in 0..ABSENT_GRACE {
            assert_eq!(t.plan(&[], now + 1000 * u64::from(i)), vec![]);
        }
        assert_eq!(t.plan(&o, now + 5000), vec![create("甲", "h1")]);
    }

    #[test]
    fn 建立失敗隔一分鐘再試() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.create_failed("甲", NOW);
        assert_eq!(t.plan(&o, NOW + RETRY_MS - 1), vec![]);
        assert_eq!(t.plan(&o, NOW + RETRY_MS), vec![create("甲", "h1")]);
    }

    #[test]
    fn 決定只能拿一次_拿過後同一個框不再發() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.take("別的"), None);
        assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())));
        assert_eq!(t.take("r1"), None, "重放");
        assert_eq!(t.plan(&o, NOW + 3000), vec![], "框還沒消失也不再跳");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![], "新內容要穩定才建");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 9000), vec![create("甲", "h2")]);
    }

    #[test]
    fn 兩扇視窗各算各的() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1"), offer("乙", "h1")];
        assert_eq!(t.plan(&o, NOW).len(), 2);
        t.created("甲", "r1", NOW);
        t.created("乙", "r2", NOW);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 3000), vec![]);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 6000), vec![]);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }]);
    }
}
