use super::*;
use crate::link_uplink::Answer;

const CALL_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy)]
pub(super) struct RoomLimits {
    pub connect: Duration,
    pub total: Duration,
}

pub(super) const ROOM_LIMITS: RoomLimits = RoomLimits { connect: Duration::from_secs(15), total: CALL_TIMEOUT };
const TEST_ROOM_LIMITS: RoomLimits = RoomLimits { connect: Duration::from_secs(1), total: Duration::from_secs(3) };

pub(super) const OFFLINE_REQUEST_TIMEOUT: Duration = Duration::from_secs(3);
pub(super) const OFFLINE_GRACE: Duration = Duration::from_secs(2);

impl Relay {
    pub fn new(base: String, key: String, node: String, window: String) -> Relay {
        Relay {
            client: reqwest::Client::new(), room_client: Default::default(), room_limits: if cfg!(test) { TEST_ROOM_LIMITS } else { ROOM_LIMITS }, base, entry: entry::global(), key: std::sync::RwLock::new(key), node, window: Mutex::new(window), old: Mutex::new(vec![]), ack_agent: Mutex::new(HashMap::new()), unaddressed: Mutex::new(vec![]), unaddressed_acked: Mutex::new(vec![]), bridge_on: AtomicBool::new(false), connect_retry_ms: if cfg!(test) { &[][..] } else { &CONNECT_RETRY_MS[..] }, gateway_retry_ms: if cfg!(test) { &[][..] } else { &GATEWAY_RETRY_MS[..] }, log_sink: Mutex::new(None), owner_dir: Mutex::new(None),
            presence: Mutex::new(("online".into(), String::new())), presence_slow: AtomicBool::new(false), presence_ok: AtomicBool::new(false), presence_closed: AtomicBool::new(false), update_requested: AtomicBool::new(false), setup_requested: Mutex::new(None), caps_sources: Mutex::new(Vec::new()),
            presence_wake: tokio::sync::Notify::new(), link: Default::default(), foreground_ms: AtomicU64::new(0), reports_foreground: cfg!(target_os = "android"), now_playing: Default::default(),
            ui_inbox_ms: AtomicU64::new(0), started_ms: crate::heartbeat::now_ms(), spool: Mutex::new(vec![]), presence_kind: std::sync::OnceLock::new(), trouble: Mutex::new(None), presence_live_ms: AtomicU64::new(0), presence_live_on: super::presence_loop::SETUP_UPDATE_BY_LINK, roster_names: Mutex::new(None), roster_kept_at: Mutex::new(None), presence_riding: Mutex::new(None), presence_covered_at: Mutex::new(None), mail_riding: AtomicBool::new(false),
            #[cfg(desktop)]
            presence_link: Default::default(),
            #[cfg(desktop)]
            update_handed: crate::handed::Handed::of(None),
            #[cfg(desktop)]
            update_unsure: AtomicBool::new(false),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_entry(mut self, e: &'static Entry) -> Relay {
        self.entry = e;
        self
    }

    #[cfg(test)]
    pub(super) fn with_room_limits(mut self, limits: RoomLimits) -> Relay {
        self.room_limits = limits;
        self
    }

    #[cfg(test)]
    pub(crate) fn with_gateway_retry(mut self, ms: &'static [u64]) -> Relay {
        self.gateway_retry_ms = ms;
        self
    }

    /// 5xx 時把動作名、狀態碼與回應內容前 200 字寫進 ui.log（工作資料夾還沒設就只印 stderr）
    pub(super) fn log_server_error(&self, name: &str, status: u16, attempt: usize, body: &str) {
        self.log_line(&server_error_line(name, status, attempt, body));
    }

    fn log_not_backend(&self, action: &str, status: u16, attempt: usize, body: &str) {
        let shown = if body.trim_start().starts_with('<') { body } else { "（不是網頁，內容不記）" };
        self.log_server_error(action, status, attempt, shown);
    }

    pub(crate) fn log_line(&self, line: &str) {
        elog!("{line}");
        let sink = self.log_sink.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(f) = sink {
            f(line);
        }
    }

    /// 接上 5xx 記錄的去處（電腦版：寫進 ui.log）
    pub fn set_log_sink(&self, f: std::sync::Arc<dyn Fn(&str) + Send + Sync>) {
        *self.log_sink.lock().unwrap_or_else(|p| p.into_inner()) = Some(f);
    }

    /// 測試用：打開連線階段的重試（單元測試預設不重試）
    #[cfg(test)]
    pub(crate) fn with_connect_retry(mut self, ms: &'static [u64]) -> Relay {
        self.connect_retry_ms = ms;
        self
    }

    /// 前端改了狀態或個人訊息：記下來並叫醒回報迴圈立刻回報
    pub fn set_presence(&self, status: &str, psm: &str) {
        *self.presence.lock().unwrap() = (normalize_presence_status(status).to_string(), clean_presence_psm(psm));
        self.presence_wake.notify_one();
    }

    pub fn set_foreground(&self, fg: bool) {
        self.set_foreground_at(fg, crate::heartbeat::now_ms());
    }

    pub(crate) fn set_foreground_at(&self, fg: bool, now_ms: u64) {
        let turned = self.link.turn_foreground(|| {
            let was = self.foreground_at(now_ms);
            self.foreground_ms.store(if fg { now_ms.max(1) } else { 0 }, Ordering::SeqCst);
            #[cfg(test)]
            crate::link_run::Rings::hold(&self.link.mid_turn);
            was != fg
        });
        if turned {
            self.presence_wake.notify_one();
        }
    }

    pub(crate) fn foreground_left(&self) -> Option<Duration> {
        if !self.reports_foreground {
            return None;
        }
        let left = match self.foreground_ms.load(Ordering::SeqCst) {
            0 => 0,
            t => (t + FG_TTL_MS + 1).saturating_sub(crate::heartbeat::now_ms()).min(FG_TTL_MS + 1),
        };
        Some(Duration::from_millis(left))
    }

    pub(super) async fn foreground_gone(&self) {
        while let Some(left) = self.foreground_left().filter(|d| !d.is_zero()) {
            tokio::time::sleep(left).await;
        }
    }

    pub(super) fn foreground_at(&self, now_ms: u64) -> bool {
        let t = self.foreground_ms.load(Ordering::SeqCst);
        t != 0 && now_ms.saturating_sub(t) <= FG_TTL_MS
    }

    pub(super) fn presence_foreground(&self) -> Option<bool> {
        self.presence_foreground_at(crate::heartbeat::now_ms())
    }

    pub(super) fn presence_foreground_at(&self, now_ms: u64) -> Option<bool> {
        if self.reports_foreground { Some(self.foreground_at(now_ms)) } else { None }
    }

    /// 測試用：讓電腦上的測試也走手機版的 foreground 回報
    #[cfg(test)]
    pub(crate) fn with_foreground_report(mut self) -> Relay {
        self.reports_foreground = true;
        self
    }

    pub async fn report_presence(&self, version: &str, timeout: Duration) -> bool {
        let Some(ask) = self.presence_ask(version) else {
            return false;
        };
        let got = self.api_with("asn_presence", Some(ask.body.clone()), timeout).await;
        self.presence_answered(&ask, got);
        true
    }

    fn presence_ask(&self, version: &str) -> Option<PresenceAsk> {
        if self.presence_closed.load(Ordering::Relaxed) {
            return None;
        }
        let (status, psm) = self.presence.lock().unwrap().clone();
        let psm = crate::nowplaying::compose_psm(&psm, &self.now_playing.current());
        let mut body = build_presence_body_fg(&self.window_name(), version, &status, &psm, self.presence_foreground());
        let live_wanted = self.presence_live_wanted();
        if live_wanted {
            body["next_within"] = json!(super::presence_loop::PRESENCE_LIVE_S);
        }
        if let Some(caps) = self.caps() {
            body["caps"] = caps;
        }
        if let Some(kind) = self.presence_kind.get() {
            body["kind"] = json!(kind);
        }
        #[cfg(desktop)]
        let ready = self.presence_ready_field();
        #[cfg(desktop)]
        if let Some(r) = ready {
            body["presence_ready"] = json!(r);
        }
        #[cfg(desktop)]
        let asked = crate::handed::asking();
        #[cfg(desktop)]
        {
            body["again"] = json!(true);
        }
        Some(PresenceAsk {
            body,
            live_wanted,
            #[cfg(desktop)]
            ready,
            #[cfg(desktop)]
            asked,
        })
    }

    fn presence_answered(&self, ask: &PresenceAsk, got: Result<Value, String>) {
        match got {
            Ok(v) => {
                self.presence_live_ms.store(if ask.live_wanted { super::presence_loop::live_ms_of(&v) } else { 0 }, Ordering::Relaxed);
                self.presence_ok.store(true, Ordering::Relaxed);
                self.note_trouble(None);
                #[cfg(desktop)]
                self.presence_ready_sent(ask.ready);
                if self.presence_slow.swap(false, Ordering::Relaxed) {
                    self.log_line("asn_presence recovered: back to normal interval");
                }
                if v.get("update_requested").and_then(Value::as_bool) == Some(true) {
                    #[cfg(desktop)]
                    self.note_update(v.get("update_request"), ask.asked);
                    #[cfg(not(desktop))]
                    self.update_requested.store(true, Ordering::SeqCst);
                }
                if let Some(setup) = setup_ask_of(&v) {
                    *self.setup_requested.lock().unwrap() = Some(setup);
                }
            }
            Err(e) if set_name_unsupported(&e) => {
                self.presence_live_ms.store(0, Ordering::Relaxed);
                if !self.presence_slow.swap(true, Ordering::Relaxed) {
                    self.log_line(&format!("asn_presence rejected, retrying slowly: {e}"));
                }
            }
            Err(e) => {
                self.presence_live_ms.store(0, Ordering::Relaxed);
                self.note_trouble(Some(&e));
            }
        }
    }

    pub(super) fn presence_live_wanted(&self) -> bool {
        match self.presence_foreground() {
            Some(true) => false,
            Some(false) => !self.remote_asked(),
            None => self.presence_live_on && !self.remote_asked() && self.link.polls.watch().is_slow(),
        }
    }

    pub(super) fn presence_front_calm(&self) -> bool {
        self.presence_foreground() == Some(true) && !self.remote_asked() && self.link.polls.watch().is_slow() && self.trouble.lock().unwrap().is_none()
    }

    #[cfg(test)]
    pub(crate) fn live_for_test(&self, ms: u64) {
        self.presence_live_ms.store(ms, Ordering::Relaxed);
    }

    pub(crate) fn note_roster_names(&self, names: Vec<String>) {
        *self.roster_names.lock().unwrap() = Some(names);
    }

    pub(crate) fn forget_roster_names(&self) {
        *self.roster_names.lock().unwrap() = None;
    }

    pub(crate) fn roster_names(&self) -> Option<Vec<String>> {
        self.roster_names.lock().unwrap().clone()
    }

    pub(crate) fn note_roster_kept(&self, kept: Option<bool>) {
        *self.roster_kept_at.lock().unwrap() = (kept == Some(true)).then(tokio::time::Instant::now);
    }

    pub(crate) fn roster_may_rest(&self) -> bool {
        let kept = self.roster_kept_at.lock().unwrap().is_some_and(|at| at.elapsed() < crate::poll_pace::RESUME_EVERY * 2);
        kept && self.link.polls.watch().is_slow() && self.presence_live_wait().is_some()
    }

    pub(crate) fn resume_asking(&self, action: &str, body: Option<Value>) -> Option<Value> {
        let (Some(mut b), "resume") = (body.clone(), action) else { return body };
        if let Some(names) = self.roster_names().filter(|_| self.presence_live_wait().is_some()) {
            b["roster_names"] = json!(names);
        }
        let ride = self.bridge_on.load(Ordering::Relaxed);
        if let (true, Some(o)) = (ride, b.as_object_mut()) {
            o.remove("only_marks");
            if let Some(c) = o.get_mut("cursor").and_then(Value::as_object_mut) {
                c.insert("mail".into(), Value::Null);
            }
        }
        self.mail_riding.store(ride, Ordering::Relaxed);
        let mine: Vec<String> = self.active_names().into_iter().filter(|n| !n.is_empty() && !n.contains(',')).collect();
        if !mine.is_empty() {
            b["exclude"] = json!(mine.join(","));
        }
        let ask = self.presence_live_wait().and_then(|_| self.presence_ask(env!("CARGO_PKG_VERSION")));
        if let Some(ask) = &ask {
            b["presence"] = ask.body.clone();
        }
        *self.presence_riding.lock().unwrap() = ask;
        Some(b)
    }

    pub(crate) fn resume_heard(&self, action: &str, got: &Result<Value, String>) {
        if action != "resume" {
            return;
        }
        self.note_roster_kept(got.as_ref().ok().and_then(|v| v.get("roster_kept")).and_then(Value::as_bool));
        if self.mail_riding.swap(false, Ordering::Relaxed) {
            self.link.mail_from(action, got);
        } else {
            self.link.polls.mail_known(false);
        }
        let Some(ask) = self.presence_riding.lock().unwrap().take() else { return };
        let Some(answer) = got.as_ref().ok().and_then(|v| v.get("presence")).filter(|p| p.is_object() && p.get("error").is_none()) else { return };
        self.presence_answered(&ask, Ok(answer.clone()));
        *self.presence_covered_at.lock().unwrap() = Some(tokio::time::Instant::now());
        if self.remote_asked() {
            self.presence_wake.notify_one();
        }
    }

    pub(super) fn presence_covered_after(&self, at: tokio::time::Instant) -> Option<tokio::time::Instant> {
        self.presence_covered_at.lock().unwrap().filter(|c| *c > at)
    }

    fn remote_asked(&self) -> bool {
        self.update_requested.load(Ordering::SeqCst) || self.setup_requested.lock().unwrap().is_some() || self.update_unsure_now()
    }

    #[cfg(desktop)]
    fn update_unsure_now(&self) -> bool {
        self.update_unsure.load(Ordering::SeqCst)
    }

    #[cfg(not(desktop))]
    fn update_unsure_now(&self) -> bool {
        false
    }

    #[cfg(test)]
    pub(crate) fn with_presence_live(mut self) -> Relay {
        self.presence_live_on = true;
        self
    }

    pub(super) fn presence_live_wait(&self) -> Option<Duration> {
        match self.presence_live_ms.load(Ordering::Relaxed) {
            0 => None,
            _ if !self.presence_live_wanted() => None,
            ms => Some(Duration::from_millis(ms)),
        }
    }

    pub(super) fn presence_slowed(&self) -> bool {
        self.presence_slow.load(Ordering::Relaxed)
    }

    /// 這次啟動以來有沒有成功回報過在線（推播註冊的前提）
    pub fn presence_reported(&self) -> bool {
        self.presence_ok.load(Ordering::Relaxed)
    }

    /// 手機把 FCM 權杖交給後台（#797）。**要先有一次在線回報成功**（後台靠它知道這台是手機，沒有就會被拒），還沒有回 not_ready，畫面稍後再試。
    /// 權杖只在這裡經過：不寫 log，錯誤一律換成固定字串（不帶後台回應，也不帶權杖）。
    pub async fn push_register(&self, token: &str) -> Result<(), String> {
        if !push_token_ok(token) {
            return Err("bad_token".into());
        }
        if !self.presence_reported() {
            return Err("not_ready".into());
        }
        self.api("push_register", Some(json!({ "token": token }))).await.map(|_| ()).map_err(|_| "push_register_failed".to_string())
    }

    /// 登出、換帳號、移除裝置時先取消（連不上也沒關係，後台清除規則會補）
    pub async fn push_unregister(&self) -> Result<(), String> {
        // 逾時短一點（5 秒）：登出、關掉通知時按鈕不能卡 20 秒；沒取消成功也照樣刪 Firebase 權杖，後台靠失效回報或每天的清除收
        self.api_with("push_unregister", Some(json!({})), Duration::from_secs(5)).await.map(|_| ()).map_err(|_| "push_unregister_failed".to_string())
    }

    #[cfg(desktop)]
    fn note_update(&self, request: Option<&Value>, asked: Duration) {
        use crate::handed::Got;
        let got = request.map_or(Got::Do, |r| self.update_handed.got(r, asked, &Default::default()));
        match got {
            Got::Do => self.update_requested.store(true, Ordering::SeqCst),
            Got::Refuse(_) => self.update_unsure.store(true, Ordering::SeqCst),
            Got::Had => {}
        }
    }

    #[cfg(desktop)]
    pub(super) async fn report_unsure_update(&self) {
        if self.update_unsure.load(Ordering::SeqCst) && self.try_report_update_result(false, crate::handed::UNSURE).await {
            self.update_unsure.store(false, Ordering::SeqCst);
        }
    }

    pub fn take_update_request(&self) -> bool {
        self.update_requested.swap(false, Ordering::SeqCst)
    }

    pub fn set_caps_source(&self, owner: &'static str, source: CapsSource) {
        let mut all = self.caps_sources.lock().unwrap_or_else(|p| p.into_inner());
        all.retain(|(o, _)| *o != owner);
        all.push((owner, source));
    }

    fn caps(&self) -> Option<Value> {
        let sources: Vec<CapsSource> = self.caps_sources.lock().unwrap_or_else(|p| p.into_inner()).iter().map(|(_, s)| s.clone()).collect();
        merge_caps(sources.iter().map(|s| s()))
    }

    pub fn take_setup_request_for_mode(&self, mode: &str) -> Option<SetupAsk> {
        let mut slot = self.setup_requested.lock().unwrap();
        if slot.as_ref().is_some_and(|a| a.mode == mode) {
            slot.take()
        } else {
            None
        }
    }

    /// 取走「手機要這台安裝並登入」的請求（有就回請求內容，並清掉，不會重複觸發）
    pub fn take_setup_request(&self) -> Option<SetupAsk> {
        self.setup_requested.lock().unwrap().take()
    }

    /// #933：裝置碼型登入，把加密後的網址＋代碼與這台的設備簽章放回後台（只能放自己節點那一筆、放一次）。
    /// 404＝這筆已經不在（過期、已放過、被新的請求蓋掉）：當成結束，不重試
    pub async fn setup_code_put(&self, rid: &str, s: &crate::device_relay::Sealed) -> Result<(), CodePutErr> {
        let body = json!({ "rid": rid, "t_eph_pub": s.t_eph_pub, "cipher": s.cipher, "t_sig": s.t_sig });
        match self.api_with("asn_setup_code_put", Some(body), Duration::from_secs(15)).await {
            Ok(_) => Ok(()),
            // api_inner 的錯誤固定是「動作名 HTTP 狀態碼 錯誤代碼」
            Err(e) if e == "asn_setup_code_put HTTP 404" || e.starts_with("asn_setup_code_put HTTP 404 ") => Err(CodePutErr::Gone),
            Err(e) => Err(CodePutErr::Other(e)),
        }
    }

    /// 安裝並登入的結果回報到手機：ok、固定句子的原因、重裝說明（後台各留前 200 字）。失敗只記 log
    pub async fn report_setup_result(&self, ok: bool, detail: &str, replaced: Option<&str>) {
        let _ = self.try_report_setup_result(ok, detail, replaced).await;
    }

    /// 同上，回報有沒有送到（#1592：重新登入要把「回報失敗」也寫進 ui.log）。失敗照樣記 log
    pub async fn try_report_setup_result(&self, ok: bool, detail: &str, replaced: Option<&str>) -> bool {
        let clean = |s: &str| s.chars().filter(|c| !c.is_control()).take(200).collect::<String>();
        let body = json!({ "ok": ok, "detail": clean(detail), "replaced": replaced.map(clean) });
        if let Err(e) = self.api_with("asn_setup_result", Some(body), Duration::from_secs(10)).await {
            elog!("asn_setup_result failed: {e}");
            return false;
        }
        true
    }

    /// 遠端更新的結果：ok＝不用更新（已是最新版）；失敗帶原因（後台只留前 200 字）。失敗只記 log
    pub async fn report_update_result(&self, ok: bool, detail: &str) {
        let _ = self.try_report_update_result(ok, detail).await;
    }

    /// 同上，回報有沒有送到（無視窗版換回舊版後要送到了才清掉記號，#2863）
    pub async fn try_report_update_result(&self, ok: bool, detail: &str) -> bool {
        let body = json!({ "ok": ok, "detail": detail.chars().filter(|c| !c.is_control()).take(200).collect::<String>() });
        if let Err(e) = self.api_with("asn_update_result", Some(body), Duration::from_secs(10)).await {
            elog!("asn_update_result failed: {e}");
            return false;
        }
        true
    }

    pub fn resume_presence(&self) {
        self.presence_closed.store(false, Ordering::Relaxed);
        self.presence_wake.notify_one();
    }

    pub fn report_offline_blocking(self: &std::sync::Arc<Self>, version: &str) {
        self.report_offline_within(version, OFFLINE_REQUEST_TIMEOUT, OFFLINE_REQUEST_TIMEOUT + OFFLINE_GRACE);
    }

    /// 同上，請求逾時與總共最多等的時間可以指定（測試用假網路永遠不回的情形）
    pub(crate) fn report_offline_within(self: &std::sync::Arc<Self>, version: &str, request_timeout: Duration, limit: Duration) {
        if self.presence_closed.swap(true, Ordering::Relaxed) {
            return;
        }
        let me = self.clone();
        let body = build_presence_body(&self.window_name(), version, "offline", "");
        let sent = crate::rt::run_bounded(limit, move || {
            crate::rt::block_on(async move {
                let _ = me.api_with("asn_presence", Some(body), request_timeout).await;
            });
        });
        if sent == Err(crate::rt::Unfinished::TooLong) {
            self.log_line(&format!("離線回報超過 {limit:?} 沒結束，不再等（不擋關閉）"));
        }
    }

    pub fn window_name(&self) -> String {
        self.window.lock().unwrap().clone()
    }

    pub fn old_names(&self) -> Vec<OldName> {
        self.old.lock().unwrap().clone()
    }

    pub fn set_old_names(&self, v: Vec<OldName>) {
        *self.old.lock().unwrap() = v;
    }

    /// 現在要收信（也要寫心跳）的名字：現用名在前，後面是還沒過期的舊名
    pub fn active_names_at(&self, now: u64) -> Vec<String> {
        let cur = self.window_name();
        let mut v = vec![cur.clone()];
        v.extend(prune(&self.old_names(), &cur, now).into_iter().map(|o| o.name));
        v
    }

    pub fn active_names(&self) -> Vec<String> {
        self.active_names_at(crate::heartbeat::now_ms())
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub(super) fn base_now(&self) -> String {
        self.entry.probe_if_due(&self.client);
        self.entry.current(&self.base)
    }

    fn entry_resend(&self, used: &str, op: &str, status: Option<u16>, body: &str, safe: bool, switched: &mut bool) -> bool {
        if entry::judge(status, body) == Verdict::Healthy {
            return false;
        }
        let why = status.map_or_else(|| format!("{op} 連不上"), |s| format!("{op} HTTP {s}"));
        if !self.entry.mark_broken(&self.base, &why) || *switched {
            return false;
        }
        if self.entry.current(&self.base) == used.split('?').next().unwrap_or(used) {
            return false;
        }
        *switched = true;
        safe
    }

    pub async fn api(&self, action: &str, body: Option<Value>) -> Result<Value, String> {
        self.api_with(action, body, CALL_TIMEOUT).await
    }

    pub async fn api_with(&self, action: &str, body: Option<Value>, timeout: Duration) -> Result<Value, String> {
        self.api_inner(action, body, timeout, None, false, false).await
    }

    pub async fn api_signed(&self, action: &str, body: Option<Value>, token: Option<&str>) -> Result<Value, String> {
        self.api_inner(action, body, CALL_TIMEOUT, token, false, false).await
    }

    pub async fn api_resend(&self, action: &str, body: Option<Value>, token: Option<&str>) -> Result<Value, String> {
        self.api_inner(action, body, CALL_TIMEOUT, token.filter(|t| !t.is_empty()), true, false).await
    }

    pub async fn post_room_tell_unsent(&self, body: Value) -> Result<Value, String> {
        self.api_inner("room_post", Some(body), self.room_limits.total, None, false, true).await
    }

    fn fresh_client(&self) -> &reqwest::Client {
        self.room_client.get_or_init(|| reqwest::Client::builder().connect_timeout(self.room_limits.connect).pool_max_idle_per_host(0).build().expect("開不了連線"))
    }

    pub fn send_backoff_ms(&self) -> &'static [u64] {
        self.connect_retry_ms
    }

    async fn by_link(&self, action: &str, body: Option<&Value>, timeout: Duration, user_token: Option<&str>) -> Option<Result<(u16, Value), String>> {
        let name = action.split('&').next().unwrap_or(action);
        match self.link.door.ask(action, body, user_token, timeout).await {
            Answer::Https => None,
            Answer::Lost => Some(Err(crate::err_code::connect_failed(name, crate::err_code::TIMED_OUT))),
            Answer::Done(status, v) => {
                if status >= 500 {
                    self.log_server_error(name, status, 1, &v.to_string());
                }
                Some(Ok((status, v)))
            }
        }
    }

    pub async fn api_status(&self, action: &str, body: Value) -> Result<(u16, Value), String> {
        if let Some(done) = self.by_link(action, Some(&body), CALL_TIMEOUT, None).await {
            return done;
        }
        self.call_with_key(&self.key(), action, Some(body)).await
    }

    pub async fn retire_unsaved_node(base: &str, id: &str, key: &str) -> Result<(), String> {
        let r = Relay::new(base.trim_end_matches('/').to_string(), key.to_string(), id.to_string(), String::new());
        match r.call_with_key(key, "leave", Some(json!({}))).await? {
            (200, _) => Ok(()),
            (status, v) => Err(format!("leave {status} {}", v.get("error").and_then(Value::as_str).unwrap_or(""))),
        }
    }

    /// 給擁有者的等待通知只走這一支（#3083）。帶了夥伴代號被退 400（後台不認得那個代號）就拿掉代號重送一次：
    /// 通知寄得到比能不能跳回對話重要。回（HTTP 狀態碼, 回應 JSON）
    pub async fn waiting_notice(&self, mut body: Value) -> Result<(u16, Value), String> {
        let first = self.api_status("waiting_notice", body.clone()).await?;
        if first.0 != 400 || body.as_object_mut().and_then(|o| o.remove("partner_id")).is_none() {
            return Ok(first);
        }
        self.api_status("waiting_notice", body).await
    }

    /// 同上，只把 200 當成功
    pub async fn waiting_notice_ok(&self, body: Value) -> Result<Value, String> {
        match self.waiting_notice(body).await? {
            (200, v) => Ok(v),
            (status, _) => Err(format!("waiting_notice HTTP {status}")),
        }
    }

    /// 目前使用的節點金鑰（複製一份；不要記進 log）
    pub(super) fn key(&self) -> String {
        self.key.read().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// 換上新的節點金鑰：之後的請求都帶新的（手機換鑰完成時呼叫，不必重啟）
    pub fn set_key(&self, new_key: String) {
        *self.key.write().unwrap_or_else(|p| p.into_inner()) = new_key;
    }

    pub async fn call_with_key(&self, key: &str, action: &str, body: Option<Value>) -> Result<(u16, Value), String> {
        let name = action.split('&').next().unwrap_or(action);
        let mut switched = false;
        let (status, text) = loop {
            let url = format!("{}?action={}", self.base_now(), action);
            let req = match &body {
                Some(b) => self.client.post(&url).json(b),
                None => self.client.get(&url),
            };
            let res = match req.header("x-relay-key", key).header(gz::HEADER, gz::ACCEPT).timeout(CALL_TIMEOUT).send().await {
                Ok(r) => r,
                Err(e) => {
                    if (e.is_connect() || e.is_timeout()) && self.entry_resend(&url, name, None, "", e.is_connect(), &mut switched) {
                        continue;
                    }
                    return Err(crate::err_code::connect_failed(name, &net_err(e)));
                }
            };
            let status = res.status().as_u16();
            let text = gz::text(res).await.ok();
            let seen = text.as_deref().unwrap_or("");
            if self.entry_resend(&url, name, Some(status), seen, entry::never_reached_backend(status, seen), &mut switched) {
                continue;
            }
            break (status, text);
        };
        if status >= 500 {
            self.log_server_error(name, status, 1, text.as_deref().unwrap_or(""));
        }
        let Some(text) = text else { return Ok((status, Value::Null)) };
        match reply_json(name, status, &text) {
            Some(v) => Ok((status, v)),
            None => {
                self.log_not_backend(name, status, 1, &text);
                Err(crate::err_code::connect_failed(name, crate::err_code::NOT_BACKEND))
            }
        }
    }

    pub(super) async fn api_inner(&self, action: &str, body: Option<Value>, timeout: Duration, user_token: Option<&str>, resend: bool, fresh: bool) -> Result<Value, String> {
        let name = action.split('&').next().unwrap_or(action);
        let (body, keyed) = with_client_id(name, body, self.link.door.is_open());
        let idem = keyed || resend;
        if let Some(done) = self.by_link(action, body.as_ref(), timeout, user_token).await {
            let (status, v) = done?;
            return api_result(name, status, v);
        }
        let client = if fresh { self.fresh_client() } else { &self.client };
        let mut attempt = 0;
        let mut gw_attempt = 0;
        let mut switched = false;
        let mut sent = false;
        let (status, v) = loop {
            let url = format!("{}?action={}", self.base_now(), action);
            let mut req = if let Some(b) = &body { client.post(&url).json(b) } else { client.get(&url) };
            if let Some(t) = user_token.filter(|t| !t.is_empty()) {
                req = req.header(SIGN_HEADER, format!("Bearer {t}"));
            }
            let wait = self.connect_retry_ms.get(attempt).copied();
            match req.header("x-relay-key", self.key()).header(gz::HEADER, gz::ACCEPT).timeout(timeout).send().await {
                Ok(r) => {
                    let status = r.status();
                    let mut pre_text: Option<Result<String, ()>> = None;
                    let mut r = Some(r);
                    if status.is_server_error() || status.as_u16() == 429 {
                        let t = gz::text(r.take().expect("剛放進去")).await;
                        if status.is_server_error() {
                            self.log_server_error(name, status.as_u16(), attempt + gw_attempt + 1, t.as_deref().unwrap_or(""));
                        }
                        pre_text = Some(t);
                    }
                    let seen = pre_text.as_ref().and_then(|t| t.as_deref().ok()).unwrap_or("");
                    sent |= !entry::never_reached_backend(status.as_u16(), seen);
                    if self.entry_resend(&url, name, Some(status.as_u16()), seen, idem || is_safe_read(name) || entry::never_reached_backend(status.as_u16(), seen), &mut switched) {
                        continue;
                    }
                    if idem && matches!(status.as_u16(), 502..=504) && wait.is_some() {
                        tokio::time::sleep(Duration::from_millis(wait.unwrap_or(0))).await;
                        attempt += 1;
                        continue;
                    }
                    // 唯讀動作：退避加抖動後重試，最多 gateway_retry_ms 的長度（#1778）；用完就照原本方式回報錯誤
                    if is_safe_read(name) && matches!(status.as_u16(), 502..=504) {
                        if let Some(base) = self.gateway_retry_ms.get(gw_attempt).copied() {
                            tokio::time::sleep(Duration::from_millis(jittered_ms(base, jitter_rand()))).await;
                            gw_attempt += 1;
                            continue;
                        }
                    }
                    let text_res = match pre_text {
                        Some(t) => t,
                        None => gz::text(r.take().expect("沒讀過內容")).await,
                    };
                    let status = status.as_u16();
                    let why = match text_res {
                        Ok(t) => match reply_json(name, status, &t) {
                            Some(v) => break (status, v),
                            None => {
                                self.log_not_backend(name, status, attempt + gw_attempt + 1, &t);
                                crate::err_code::NOT_BACKEND
                            }
                        },
                        Err(_) if idem => crate::err_code::READ_BROKEN,
                        Err(_) => break (status, Value::Null),
                    };
                    match wait {
                        Some(ms) if idem => {
                            tokio::time::sleep(Duration::from_millis(ms)).await;
                            attempt += 1;
                        }
                        _ => return Err(crate::err_code::connect_failed(name, why)),
                    }
                }
                Err(e) => {
                    let (unsent, late) = (e.is_connect(), e.is_timeout());
                    sent |= !unsent;
                    if (unsent || late) && self.entry_resend(&url, name, None, "", unsent || idem || is_safe_read(name), &mut switched) {
                        continue;
                    }
                    let again = if unsent { !(fresh && late) } else { idem };
                    match wait {
                        Some(ms) if again => {
                            tokio::time::sleep(Duration::from_millis(ms)).await;
                            attempt += 1;
                        }
                        _ => {
                            let why = net_err(e);
                            return Err(crate::err_code::connect_failed(name, &if unsent && sent { after_sent(&why) } else { why }));
                        }
                    }
                }
            }
        };
        api_result(name, status, v)
    }

    pub async fn api_bytes(&self, action: &str, body: Value, max: usize, timeout: Duration) -> Result<(Vec<u8>, String), String> {
        let url = format!("{}?action={}", self.base_now(), action);
        let name = action.split('&').next().unwrap_or(action);
        let res = self.client.post(&url).json(&body).header("x-relay-key", self.key()).timeout(timeout).send().await.map_err(|e| crate::err_code::connect_failed(name, &net_err(e)))?;
        let status = res.status();
        let mime = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = res.bytes().await.map_err(|e| format!("{name} 讀取失敗：{}", net_err(e)))?;
        if status.is_server_error() {
            self.log_server_error(name, status.as_u16(), 1, &String::from_utf8_lossy(&bytes));
        }
        if !status.is_success() {
            let data = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
            return Err(format!("{name} HTTP {} {}", status.as_u16(), code_of(status.as_u16(), &data)).trim().to_string());
        }
        if bytes.len() > max {
            return Err(format!("{name} 回應太大"));
        }
        Ok((bytes.to_vec(), mime))
    }
}

#[derive(serde::Deserialize)]
struct MustHaveTable {
    must_have: std::collections::BTreeMap<String, (String, String)>,
}

fn must_have() -> &'static std::collections::BTreeMap<String, (String, String)> {
    static TABLE: std::sync::OnceLock<MustHaveTable> = std::sync::OnceLock::new();
    &TABLE.get_or_init(|| serde_json::from_str(include_str!("../../../../supabase/functions/_shared/action_retry.json")).expect("action_retry.json")).must_have
}

fn from_backend(action: &str, v: &Value) -> bool {
    must_have().get(action).is_none_or(|(key, shape)| v.get(key).is_some_and(|got| match shape.as_str() {
        "string" => got.is_string(),
        "count" => got.is_u64(),
        "list" => got.is_array(),
        _ => false,
    }))
}

fn reply_json(action: &str, status: u16, text: &str) -> Option<Value> {
    let ok = (200..300).contains(&status);
    match serde_json::from_str(text) {
        Ok(v) if ok && !from_backend(action, &v) => None,
        Ok(v) => Some(v),
        Err(_) if ok => None,
        Err(_) => Some(Value::Null),
    }
}

fn api_result(action: &str, status: u16, data: Value) -> Result<Value, String> {
    if (200..300).contains(&status) {
        return Ok(data);
    }
    let err = code_of(status, &data);
    let err = match data.get("scope").and_then(Value::as_str).filter(|s| !s.is_empty() && !err.is_empty()) {
        Some(scope) => format!("{err}:{scope}"),
        None => err.to_string(),
    };
    Err(format!("{action} HTTP {status} {err}{}", revoked_note(status, &data)).trim().to_string())
}

pub(super) struct PresenceAsk {
    body: Value,
    live_wanted: bool,
    #[cfg(desktop)]
    ready: Option<bool>,
    #[cfg(desktop)]
    asked: Duration,
}
