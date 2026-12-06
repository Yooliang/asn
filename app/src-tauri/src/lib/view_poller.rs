//! 看別台終端的埠實作與輪詢、遠端看畫面的入口命令。
use super::*;

/// T（被看／被打字的那台）的外部動作：讀窗格畫面、經即時頻道把加密的畫面送給 D、查控制面和本機「允許其他設備替這台開新視窗」、打字時把字交給窗格。
/// 沒有即時頻道（`out` 是 None）時畫面送不出去，T 超過時限會自己停
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) struct LiveTPort {
    pub(super) app: AppHandle,
    pub(super) relay: Arc<Relay>,
    pub(super) terms: Arc<launch::term::LiveTerms>,
    pub(super) data_dir: std::path::PathBuf,
    pub(super) id: String,
    pub(super) who: String,
    pub(super) window: String,
    /// 被看的夥伴代號（後台那一筆記的；舊列沒有就是 None）：只給畫面認是哪位夥伴，不參與任何判斷
    pub(super) partner_id: Option<partner::id::PartnerId>,
    pub(super) stop: Arc<std::sync::atomic::AtomicBool>,
    /// 送畫面的頻道（要回條）。丟掉它頻道就收掉；沒有即時頻道時是 None，一律送不出去
    pub(super) out: Option<tokio::sync::mpsc::Sender<bell::Outbound>>,
    /// 打字（0.2.10）：頻道收到的字先放這裡排好順序；看畫面時是 None
    pub(super) input: Option<Arc<std::sync::Mutex<view_input::TInput>>>,
    /// 這次一共交給窗格幾個字（只記數量，內容不記）
    pub(super) typed: u64,
    /// 看的那台是移動設備（後台登記的平台）：本機關掉「允許移動設備查看終端」時，進行中的也要結束
    pub(super) mobile: bool,
    /// 上一段一般的字交給窗格的時間：緊接著的 Enter 要隔 ENTER_GAP_MS 再交（#1512 B）
    pub(super) last_text_at: Option<u64>,
    /// 這次打字有幾批按鍵因為畫面需要人確認而被拿掉（跟著畫面幀告訴 D，#1512 B）
    pub(super) keys_dropped: u64,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl view_stream::TPort for LiveTPort {
    fn window_ok(&mut self) -> bool {
        self.terms.partner_term_id(&self.window).and_then(|id| self.terms.view_meta(&id)).is_ok()
    }
    fn notify(&mut self) -> Result<(), String> {
        let v = tauri::async_runtime::block_on(self.relay.api("term_view_notice", Some(serde_json::json!({ "id": self.id }))))?;
        match v.get("notify").and_then(Value::as_str) {
            Some("sent") => Ok(()),
            _ => Err("通知沒有送出".into()),
        }
    }
    fn set_watching(&mut self, on: bool) {
        let views = self.app.state::<Arc<BeingViewed>>();
        {
            let mut open = views.open.lock().unwrap_or_else(|e| e.into_inner());
            if on {
                open.insert(self.id.clone(), (self.who.clone(), self.window.clone(), self.stop.clone(), self.input.is_some(), self.partner_id.clone()));
            } else {
                open.remove(&self.id);
            }
        }
        views.publish(&self.app);
    }
    fn frame(&mut self) -> Result<view_stream::Frame, String> {
        let id = self.terms.partner_term_id(&self.window)?;
        let text = self.terms.view_text(&id)?;
        let m = self.terms.view_meta_cached(&id, launch::term::REMOTE_META_MAX_AGE)?;
        Ok(view_stream::Frame { text, cursor_x: m.cursor_x, cursor_y: m.cursor_y, cols: m.cols, rows: m.rows, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<view_stream::Ctl, String> {
        let v = tauri::async_runtime::block_on(self.relay.api("term_view_pending", Some(serde_json::json!({}))))?;
        let active = v.get("active").and_then(Value::as_array).ok_or("後台回的資料不對")?;
        Ok(view_stream::ctl_from_active(active, &self.id))
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        tauri::async_runtime::block_on(bell::send_via(tx, "frame", serde_json::json!({ "w": wire })))
    }
    fn send_end(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        tauri::async_runtime::block_on(bell::send_via(tx, view_frame::END_NOTICE_EVENT, serde_json::json!({ "w": wire })))
    }
    fn stop_requested(&mut self) -> bool {
        self.stop.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn allowed(&mut self) -> bool {
        // 本人在這台關掉「允許其他設備替這台開新視窗」，或（看的是移動設備時）關掉「允許移動設備查看終端」：進行中的觀看也要結束。
        // 打字的工作階段另外看「允許遠端在這台打字」（#1745）：關掉就結束，看畫面的不受影響
        let st = bridge::read_settings(&self.data_dir);
        st.view_allowed(self.mobile) && (self.input.is_none() || st.input_allowed())
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn log(&mut self, line: &str) {
        // 寫到機器資料夾的 ui.log（和其他紀錄、設定頁「開啟記錄」同一份），不寫 data_dir（#961）
        let _ = ui_log::append(&self.app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(auth::now_ms() as i64))]);
    }
    fn keys_dropped(&mut self) -> Option<u64> {
        (self.keys_dropped > 0).then_some(self.keys_dropped)
    }
    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {
        let Some(inp) = self.input.clone() else { return Ok(None) };
        let taken = inp.lock().unwrap_or_else(|e| e.into_inner()).take(now_ms);
        let keys = match taken {
            Ok(k) => k,
            Err(e) => {
                let line = format!("view {}: input end {} typed={}", self.id, e.label(), self.typed);
                view_stream::TPort::log(self, &line);
                return Err(e.end());
            }
        };
        if !keys.is_empty() {
            // 本人在這台關掉「允許其他設備替這台開新視窗」或「允許遠端在這台打字」：字不再交給窗格，馬上結束（不等下一次查控制面）
            let st = bridge::read_settings(&self.data_dir);
            if !st.view_allowed(self.mobile) || !st.input_allowed() {
                let line = format!("view {}: input end not_allowed typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::NotAllowed);
            }
            // 和本機看畫面打字同一個入口：按鍵規則、貼上清理、接手的窗格不給、資料夾要有授權
            let pane = self.terms.partner_term_id(&self.window).map_err(|_| view_stream::End::Failed)?;
            // #1254：交之前重讀畫面。停在外來訊息的確認框就結束（一個字都不交）；Claude 停在認不出的選單只交文字
            let guard = self.terms.remote_input_guard(&pane);
            if guard == launch::term::RemoteGuard::HeldPrompt {
                let line = format!("view {}: input end held_prompt typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::HeldPrompt);
            }
            let mut stripped = false;
            for k in &keys {
                let only;
                let d = if guard == launch::term::RemoteGuard::TextOnly {
                    only = launch::term::text_only(&k.d);
                    stripped |= only != k.d;
                    if only.is_empty() {
                        continue;
                    }
                    only.as_str()
                } else {
                    k.d.as_str()
                };
                // 手機遠端打字的貼上：結尾的換行拿掉（#1512 B）。放在貼上模式裡不會送出，只會留在輸入欄；要送出另外按 Enter。
                // 只動手機這條路（#1561 asn真 審查必修②）：電腦看別台、電腦本機看終端的貼上照原樣
                let tail_trimmed;
                let d = if k.p && self.mobile {
                    tail_trimmed = launch::term_view::trim_paste_tail(d);
                    if tail_trimmed.is_empty() {
                        continue;
                    }
                    tail_trimmed
                } else {
                    d
                };
                // 一段字和緊接著的 Enter 分開交：同一輪收進來的字會一口氣交出去，間隔由這頭補（#1512 B）
                if !k.p && launch::term_view::is_enter_key(d) {
                    let wait = launch::term_view::enter_wait_ms(self.last_text_at, auth::now_ms());
                    if wait > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(wait));
                    }
                }
                if self.terms.view_input(&pane, d, k.p).is_err() {
                    let line = format!("view {}: input refused typed={}", self.id, self.typed);
                    view_stream::TPort::log(self, &line);
                    return Err(view_stream::End::InputStopped);
                }
                self.typed += d.chars().count() as u64;
                if k.p || launch::term_view::is_text_key(d) {
                    self.last_text_at = Some(auth::now_ms());
                }
            }
            if stripped {
                self.keys_dropped += 1;
                let line = format!("view {}: input text_only (認不出的選單：只交文字，不交 Enter 和方向鍵)", self.id);
                view_stream::TPort::log(self, &line);
            }
        }
        let applied = inp.lock().unwrap_or_else(|e| e.into_inner()).applied();
        Ok(Some(applied))
    }
}

/// 別台要看這台：有人可以看這台才查。全部驗過才接受，否則拒絕。Hello 接上之前一律拒絕
#[cfg(all(desktop, feature = "gui"))]
pub(super) fn start_view_poller(app: AppHandle, relay: Arc<Relay>, terms: Arc<launch::term::LiveTerms>, data_dir: std::path::PathBuf, me_node: String, wake: Arc<tokio::sync::Notify>) {
    // 這台還不能被看（Linux：設備私鑰還沒有系統金鑰庫保護）就不查別台的觀看請求
    if !device_id::can_be_viewed_here(&data_dir) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            // 門鈴一響（後台建了看畫面／打字的要求會敲這台的門鈴）就馬上查；門鈴斷了或沒響，每 30 秒照常查（#1762、#2161 3b）
            let _ = view_wake::wait_next(std::time::Duration::from_secs(view_wake::POLL_INTERVAL_SECS), &wake).await;
            // 放行條件：本機的「允許其他設備替這台開新視窗」開著（兩台是同一個本人，由後台擋）
            let settings = bridge::read_settings(&data_dir);
            if !settings.allow_remote_launch {
                continue;
            }
            // 移動設備另外看「允許移動設備查看終端」（每一輪都重讀，不用快取）
            let allow_mobile = !settings.mobile_view_off;
            // 「允許遠端在這台打字」（每一輪都重讀）：關著時，要打字的請求驗章通過後馬上拒絕，不等、不跳框（#1745）
            let allow_input = settings.input_allowed();
            let Ok(known) = device_id::live::known(&data_dir) else { continue };
            let Ok(v) = relay.api("term_view_pending", Some(serde_json::json!({}))).await else { continue };
            let Ok(key) = device_id::live::key_async(&data_dir).await else { continue };
            for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
                let Some(id) = row.get("id").and_then(Value::as_str).map(str::to_string) else { continue };
                let now_s = (auth::now_ms() / 1000) as i64;
                // 握手紀錄（#1700）：被看的一端每筆請求記一行結果（誰、TOFU、範圍、接受或拒絕與原因代號；只有雜湊前 6 碼，不記公鑰與內容）
                let peer_pub = row.get("from_pub").and_then(Value::as_str).unwrap_or("").to_string();
                let row_scope = row.get("scope").and_then(Value::as_str).and_then(view_handshake::Scope::parse).unwrap_or(view_handshake::Scope::View);
                let row_tofu = row.get("from_node").and_then(Value::as_str).filter(|_| !peer_pub.is_empty()).map(|n| known.check(n, &peer_pub));
                let own_pub = key.public_b64();
                let hs = |tofu: Option<device_id::Tofu>, result: &str, reason: &str| {
                    let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line(view_log::Side::Target, &id, row_scope, &own_pub, &peer_pub, tofu, result, reason))]);
                };
                let mut rej: &str = "rejected_other";
                // 同一筆只能接受一次：驗章前先查，驗過、回覆接受前先記下；記不下來就拒絕（見 view_seen）
                // D 的設備公鑰先和本機記住的比（TOFU）：換了就拒絕並通知本人；第一次看到的驗章通過才記住，並通知本人（只有 T 寄）
                let verified = match view_seen::check_unseen(&data_dir, &id, now_s) {
                    Err(e) => {
                        rej = "replay_or_seen";
                        Err(e)
                    }
                    Ok(()) => match view_stream::accept_request_with(&row, &me_node, &known, &key, now_s, allow_mobile, allow_input) {
                        Err(view_stream::Refused::KeyChanged { node, sign_pub }) => {
                            rej = "key_changed";
                            if let Err(e) = device_id::live::mark_blocked(&data_dir, &node, &sign_pub) {
                                elog!("[ASN] 記不下被擋下的設備：{e}");
                            }
                            device_id::live::alert(&relay, &node, "changed", &sign_pub).await;
                            Err(device_id::KEY_CHANGED.to_string())
                        }
                        Err(view_stream::Refused::Bad(e)) => {
                            // 後台回的資料格式不對，或簽章／握手驗不過：兩種分開記（訊息是自己的固定句子，不進 log）
                            rej = if e == "後台回的資料不對" { "bad_row" } else { "verify_failed" };
                            Err(e)
                        }
                        Err(view_stream::Refused::MobileOff) => {
                            rej = "mobile_off";
                            Err(view_stream::MOBILE_OFF.to_string())
                        }
                        Err(view_stream::Refused::InputOff) => {
                            rej = "input_off";
                            Err(view_stream::INPUT_OFF.to_string())
                        }
                        Ok(a) => match view_seen::record(&data_dir, &id, a.session.expires_s, now_s) {
                            Ok(()) => Ok(a),
                            Err(e) => {
                                rej = "record_failed";
                                Err(e)
                            }
                        },
                    },
                };
                match verified {
                    Err(e) => {
                        hs(row_tofu, "rejected", rej);
                        // 這台不允許移動設備查看：回報固定原因，手機那邊看到一句清楚的話；沒開始看，不跳紅條、不寄通知信
                        let reason = if e == view_stream::MOBILE_OFF { view_stream::MOBILE_OFF } else if e == view_stream::INPUT_OFF { view_stream::INPUT_OFF } else { "rejected" };
                        let r = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))).await;
                        // 舊後台還不認得 input_off：改用 rejected 結束，不能讓這次掛著
                        if reason == view_stream::INPUT_OFF && view_stream::stop_refused(&r) {
                            let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                        }
                    }
                    Ok(a) => {
                        if a.tofu == device_id::Tofu::New {
                            if device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms()).is_err() {
                                hs(Some(a.tofu), "rejected", "see_failed");
                                let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                                continue;
                            }
                            device_id::live::alert(&relay, &a.session.d_node, "first", &a.from_pub).await;
                        } else if a.tofu == device_id::Tofu::Same && !a.from_name.trim().is_empty() {
                            // #1388：記下後台現在的設備名（本人在任一台改名後，這台的設定頁跟著換）；只換名字，失敗不影響這次
                            let _ = device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms());
                        }
                        // 框上和紅條上的「誰」：後台的設備名（#1388，每台只有一個名字）＋指紋前 8 碼；名字不可信，像指紋的當未命名；第一次連線標示
                        let asker = input_consent::who_of(&known, &a.session.d_node, &a.from_name, &a.from_pub, a.tofu);
                        let who = input_consent::bar_label(&asker);
                        // 打字（#1745）：同一個帳號底下的設備，本機「允許遠端在這台打字」開著（預設）就直接可以打，不問、不等；
                        // 關著的在 accept_request_with 驗章之後就拒絕了。握手的驗章、公鑰比對（TOFU）、金鑰變了的處理都照舊。紅條照樣顯示誰在打字、有「結束」
                        let mobile = a.mobile;
                        let tofu_a = a.tofu;
                        let view_stream::Accepted { session, t_eph, t_sig, key: session_key, .. } = a;
                        let input = match session.scope {
                            view_handshake::Scope::View => None,
                            view_handshake::Scope::Input => match view_input::input_key(&session_key) {
                                Ok(k) => Some(Arc::new(std::sync::Mutex::new(view_input::TInput::new(k, &id, auth::now_ms())))),
                                Err(_) => {
                                    hs(Some(tofu_a), "rejected", "input_key_failed");
                                    let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))).await;
                                    continue;
                                }
                            },
                        };
                        if relay.api("term_view_accept", Some(serde_json::json!({ "id": id, "t_eph_pub": t_eph, "t_sig": t_sig }))).await.is_err() {
                            hs(Some(tofu_a), "rejected", "accept_api_failed");
                            continue;
                        }
                        hs(Some(tofu_a), "accepted", "-");
                        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
                        // 送畫面的頻道，每幅等伺服器回條；這次觀看結束、port 丟掉時一起收掉。
                        // 看畫面：只送不收（收到的一律丟掉）。打字：另外只收 event=input 的字，排進 TInput（解密、排序、上限都在那裡）
                        let out = match (app.state::<ViewNet>().0.clone(), row.get("topic").and_then(Value::as_str)) {
                            (Some(url), Some(topic)) => {
                                let (tx, rx) = tokio::sync::mpsc::channel(4);
                                let inbox = input.clone();
                                tauri::async_runtime::spawn(bell::run_channel(url, topic.to_string(), true, Some(rx), std::future::pending::<()>(), move |e| {
                                    let (Some(inbox), bell::Event::Broadcast { event, payload }) = (&inbox, e) else { return };
                                    if let Some(w) = view_input::wire_of(event, payload) {
                                        inbox.lock().unwrap_or_else(|e| e.into_inner()).push(&w, auth::now_ms());
                                    }
                                }));
                                Some(tx)
                            }
                            _ => None,
                        };
                        let partner_id = row.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<partner::id::PartnerId>().ok());
                        let mut port = LiveTPort { app: app.clone(), relay: relay.clone(), terms: terms.clone(), data_dir: data_dir.clone(), id: id.clone(), who, window: session.window.clone(), partner_id, stop, out, input, typed: 0, mobile, last_text_at: None, keys_dropped: 0 };
                        let relay2 = relay.clone();
                        std::thread::spawn(move || {
                            let end = view_stream::run_t(&session, session_key, &mut port);
                            if let Some(reason) = end.reason() {
                                let r = tauri::async_runtime::block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))));
                                // 舊後台不認得 held_prompt：改用 failed 結束，不能讓這次觀看掛著
                                if reason == view_stream::HELD_PROMPT && view_stream::stop_refused(&r) {
                                    let _ = tauri::async_runtime::block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))));
                                }
                            }
                        });
                    }
                }
            }
        }
    });
}

/// 本人在被看的這台按「結束」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_viewed_stop(views: State<'_, Arc<BeingViewed>>, id: String) {
    if let Some((_, _, stop, _, _)) = views.open.lock().unwrap_or_else(|e| e.into_inner()).get(&id) {
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 別台看畫面用的即時頻道網址（含 anon 金鑰，只在 Rust）。沒有 anon 金鑰就沒有，看畫面也不能用
#[cfg(feature = "gui")]
pub(super) struct ViewNet(pub(super) Option<String>);

/// 這台能不能看那台的畫面：已配對而且我可以看對方、有即時頻道。不跳提示
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_remote_available(app: State<'_, App>, net: State<'_, ViewNet>, node: String) -> Result<bool, String> {
    // 這台能不能發起：連得上即時頻道、不是這台、這台的設備金鑰有系統保護。兩台是不是同一個本人由後台擋，那台允不允許由那台決定
    Ok(net.0.is_some() && node != app.node && device_id::can_be_viewed_here(&app.data_dir))
}

/// 本人按「終端」：直接用設備金鑰簽、向後台發起。**不跳本人確認**（11-08 擁有者決定拿掉 Windows Hello 與確認框，守門測試在 presence）；
/// 被看的那台照舊：打字要那邊的人允許，有紅條、通知信。
/// 後台回那台的設備公鑰：和本機記住的不同就不開始並通知本人。回（觀看編號, 到期時間秒）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(super) async fn term_view_remote_start(window: tauri::WebviewWindow, app: State<'_, App>, views: State<'_, Arc<view_remote::RemoteViews>>, inputs: State<'_, Arc<RemoteInputs>>, net: State<'_, ViewNet>, to_node: String, partner: String, machine: Option<String>, scope: Option<String>) -> Result<Value, String> {
    let url = net.0.clone().ok_or("這台現在連不上即時頻道，不能看畫面")?;
    if !device_id::can_be_viewed_here(&app.data_dir) {
        return Err(device_id::NOT_VIEWABLE_HERE.into());
    }
    let machine = view_d::clean_machine(machine);
    // 看畫面或打字（0.2.10）。沒帶是看畫面；其他字一律不收
    // 打字同時只能一個：view_d 發起時占位（滿了就不發起），失敗會放掉
    let scope = view_d::parse_scope(scope.as_deref())?;
    let relay = relay_of(&app)?;
    let backend = LiveBackend { app: window.app_handle().clone(), relay: relay.clone(), data_dir: app.data_dir.clone() };
    let view_d::Begun { id, session: s, eph, topic, target } = view_d::begin(&backend, views.inner(), inputs.inner(), &app.node, to_node, partner, machine, scope, auth::now_ms()).await?;
    start_remote_view(window.app_handle().clone(), window.label().to_string(), relay, app.data_dir.clone(), views.inner().clone(), inputs.inner().clone(), url, topic, s.clone(), eph, target);
    Ok(view_d::started_json(&id, s.expires_s, scope))
}

/// 本人在打字的畫面上打的字（0.2.10）：只有這個入口。字先過按鍵規則，編序號、加密，送到那台；那台確認之前會補送。
/// 視窗要在前景、要是開著的打字工作階段；太快、太多回錯（字沒有收，畫面要告訴本人）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_remote_input(window: tauri::WebviewWindow, inputs: State<'_, Arc<RemoteInputs>>, id: String, data: String, paste: Option<bool>) -> Result<(), String> {
    if !window.is_focused().unwrap_or(false) {
        return Err("視窗不在前景，不送".into());
    }
    view_d_input::send(inputs.inner(), &id, &data, paste.unwrap_or(false), auth::now_ms()).await
}

/// 進行中的打字（看的那台）：電腦與手機共用（view_d_input）
#[cfg(all(desktop, feature = "gui"))]
pub(super) type RemoteInputs = view_d_input::RemoteInputs;

/// 打字的補送：每 300 毫秒看一次，那台沒確認的再送；最舊的一幅 5 秒還沒確認就停下（不跳過缺的字），結束這次打字
#[cfg(all(desktop, feature = "gui"))]
pub(super) fn spawn_input_resend(app: AppHandle, label: String, views: Arc<view_remote::RemoteViews>, inputs: Arc<RemoteInputs>, id: String) {
    let id2 = id.clone();
    tauri::async_runtime::spawn(view_d_input::resend_loop(views, inputs, id, move || {
        let _ = app.emit_to(label.as_str(), view_d_input::STALLED_EVENT, serde_json::json!({ "id": id2 }));
    }));
}

/// 看的那台要看的那台：節點、名字、設備公鑰，和本機記住的比過的結果
#[cfg(all(desktop, feature = "gui"))]
pub(super) type RemoteTarget = view_d::Target;

/// 本人把觀看畫面藏起來（暫停）或叫出來（繼續）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_remote_set(views: State<'_, Arc<view_remote::RemoteViews>>, id: String, paused: bool) {
    views.set(&id, if paused { view_remote::Want::Paused } else { view_remote::Want::Watching });
}

/// 本人按「結束」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_remote_stop(views: State<'_, Arc<view_remote::RemoteViews>>, id: String) {
    views.set(&id, view_remote::Want::Ended);
}
