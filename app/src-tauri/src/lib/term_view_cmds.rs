//! 遠端看畫面的起點，以及本機看夥伴終端畫面的命令。
use super::*;

/// 看的那台的背景：每 15 秒回報一次（不簽章、不確認本人）；拿到對方的公鑰就導出金鑰、開接收頻道；結束就收掉、告訴畫面。
/// 接收頻道只收不送，收到的畫面經 view_remote::receive（解密、擋重放、再過濾）才交給畫面
#[cfg(all(desktop, feature = "gui"))]
#[allow(clippy::too_many_arguments)]
pub(super) fn start_remote_view(app: AppHandle, label: String, relay: Arc<Relay>, data_dir: std::path::PathBuf, views: Arc<view_remote::RemoteViews>, inputs: Arc<RemoteInputs>, url: String, topic: String, s: view_handshake::Session, eph: view_handshake::Eph, target: RemoteTarget) {
    tauri::async_runtime::spawn(async move {
        let id = s.id.clone();
        let mut eph = Some(eph);
        let mut stop_rx: Option<tokio::sync::oneshot::Sender<()>> = None;
        let frames_seen = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut failed_since: Option<u64> = None;
        let mut shaken = false;   // 握手走完（驗章過、記得住）：握手紀錄用（#1700）
        let mut why: &str = "";   // 握手停在哪一步的原因代號
        let began_ms = auth::now_ms();
        let reason = loop {
            let want = views.want(&id);
            let token = pair_token(app.state::<auth::AuthState>().inner()).await;
            let rep = match &token {
                Ok(t) => relay.api_signed("term_view_report", Some(serde_json::json!({ "id": id, "state": want.report_state() })), Some(t)).await,
                Err(e) => Err(e.clone()),
            };
            if want == view_remote::Want::Ended {
                break "viewer_ended".to_string();
            }
            let now_ms = auth::now_ms();
            match rep {
                Ok(v) => {
                    failed_since = None;
                    match view_remote::step_of(&v) {
                        view_remote::Step::Ended(r) => break r,
                        view_remote::Step::Accepted { t_eph, t_sig } if eph.is_some() => {
                            let Some(e) = eph.take() else { break "failed".to_string() };
                            // 打字：同一次握手另外導出送字的金鑰（只有打字的工作階段才有送出端）
                            let (mut rx, outbox) = match s.scope {
                                view_handshake::Scope::View => match view_remote::finish(&target.sign_pub, e, &s, &t_eph, &t_sig, (now_ms / 1000) as i64) {
                                    Ok(rx) => (rx, None),
                                    Err(_) => {
                                        why = "t_sig_invalid";
                                        break "rejected".to_string();
                                    }
                                },
                                view_handshake::Scope::Input => match view_input::d_finish(&target.sign_pub, e, &s, &t_eph, &t_sig, (now_ms / 1000) as i64) {
                                    Ok((rx, ob)) => (rx, Some(Arc::new(std::sync::Mutex::new(ob)))),
                                    Err(_) => {
                                        why = "t_sig_invalid";
                                        break "rejected".to_string();
                                    }
                                },
                            };
                            // 第一次看到這台：T 的簽章驗過才記住（first 通知只有 T 寄）；記不住就不看
                            if target.tofu == device_id::Tofu::New && !matches!(device_id::live::see(&data_dir, &target.node, &target.name, &target.sign_pub, now_ms), Ok(device_id::Tofu::New | device_id::Tofu::Same)) {
                                why = "see_failed";
                                break "failed".to_string();
                            }
                            shaken = true;
                            let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), "accepted", "-"))]);
                            let (tx, stop) = tokio::sync::oneshot::channel::<()>();
                            stop_rx = Some(tx);
                            // 打字才有送出端（要回條）；看畫面只收不送
                            let send = outbox.as_ref().map(|ob| {
                                let (otx, orx) = tokio::sync::mpsc::channel::<bell::Outbound>(16);
                                inputs.add(&id, ob.clone(), otx);
                                spawn_input_resend(views.clone(), inputs.clone(), id.clone());
                                orx
                            });
                            let ack_to = outbox.clone();
                            let (app2, label2, views2, id2, seen) = (app.clone(), label.clone(), views.clone(), id.clone(), frames_seen.clone());
                            tauri::async_runtime::spawn(bell::run_channel(url.clone(), topic.clone(), send.is_some(), send, async move { let _ = stop.await; }, move |e| {
                                let bell::Event::Broadcast { event, payload } = e else { return };
                                // 那台先說它結束了（#2518）：記下原因讓回報迴圈馬上收，畫面講白話
                                if let Some(code) = view_remote::receive_end(&mut rx, event, payload) {
                                    views2.set_end(&id2, &code);
                                    return;
                                }
                                let Some(w) = view_remote::frame_wire(event, payload) else { return };
                                match view_remote::receive(&mut rx, &w) {
                                    view_remote::Show::Frame(f) => {
                                        seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                        // 打字：那台已經交給窗格到第幾號，之前的不用再補送
                                        if let (Some(ob), Some(a)) = (&ack_to, f.ack) {
                                            ob.lock().unwrap_or_else(|e| e.into_inner()).ack(a);
                                        }
                                        if views2.want(&id2) == view_remote::Want::Watching {
                                            let _ = app2.emit_to(label2.as_str(), "term-view-remote-frame", serde_json::json!({ "id": id2, "text": f.text, "meta": { "cursor_x": f.cursor_x, "cursor_y": f.cursor_y, "cols": f.cols, "rows": f.rows, "keys_dropped": f.keys_dropped } }));
                                        }
                                    }
                                    view_remote::Show::Skip => {}
                                    view_remote::Show::End => views2.set(&id2, view_remote::Want::Ended),
                                }
                            }));
                        }
                        _ => {}
                    }
                }
                Err(_) => {
                    let since = *failed_since.get_or_insert(now_ms);
                    if now_ms.saturating_sub(since) > view_stream::LOST_AFTER_MS {
                        break "failed".to_string();
                    }
                }
            }
            if (now_ms / 1000) as i64 >= s.expires_s {
                break "expired".to_string();
            }
            // 等下一次回報；本人按結束或藏起來時早一點回報
            let before = views.want(&id);
            // 對方還沒接受時每秒回報一次：越早拿到公鑰、開始收，越不會漏掉對方先送的畫面
            let wait_s = view_remote::report_wait_s(eph.is_none(), auth::now_ms().saturating_sub(began_ms) / 1000);
            for _ in 0..wait_s {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                if views.want(&id) != before {
                    break;
                }
            }
        };
        if reason != "viewer_ended" {
            // 對方先結束、到期或出錯：照樣告訴後台這邊結束了（失敗也沒關係，後台到期會清）
            if let Ok(t) = pair_token(app.state::<auth::AuthState>().inner()).await {
                let _ = relay.api_signed("term_view_report", Some(serde_json::json!({ "id": id, "state": "ended" })), Some(&t)).await;
            }
        }
        drop(stop_rx.take());
        let frames = frames_seen.load(std::sync::atomic::Ordering::Relaxed);
        let peer_end = views.take_end(&id);
        views.remove(&id);
        // 打字的送出端停掉時是網路不穩：最後幾個字可能沒送到，要說清楚；否則那台自己說的結束原因比後台籠統的原因準（#2518）
        let reason = if inputs.remove(&id) { "input_stalled".to_string() } else { peer_end.unwrap_or(reason) };
        let _ = app.emit_to(label.as_str(), "term-view-remote-end", serde_json::json!({ "id": id, "text": view_remote::end_text(&reason) }));
        let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] remote-view end reason={reason} frames={frames}", quota_core::iso_secs(auth::now_ms() as i64))]);
        // 握手沒走完就結束：兩端的原因都在這一行（被拒絕、到期、本人取消、失敗）（#1700）
        if !shaken {
            let result = if reason == "viewer_ended" { "cancelled" } else { "rejected" };
            let end_reason = if why.is_empty() { reason.as_str() } else { why };
            let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), result, end_reason))]);
        }
    });
}

/// 開著的觀看（#597）：編號 → 狀態。全部只在本機
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[derive(Default)]
pub(super) struct TermViews {
    pub(super) next: std::sync::atomic::AtomicU64,
    pub(super) open: std::sync::Mutex<std::collections::HashMap<u64, (String, String, Arc<launch::term_view::ViewState>)>>,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) struct WindowViewPort {
    pub(super) app: AppHandle,
    pub(super) label: String,
    pub(super) id: String,
    pub(super) terms: Arc<launch::term::LiveTerms>,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl launch::term_view::ViewPort for WindowViewPort {
    fn text(&mut self) -> Result<String, String> {
        self.terms.view_text(&self.id)
    }
    fn meta(&mut self) -> Result<launch::term_view::ViewMeta, String> {
        self.terms.view_meta_cached(&self.id, launch::term::LOCAL_META_MAX_AGE)
    }
    fn visible(&mut self) -> Option<bool> {
        let w = self.app.get_webview_window(&self.label)?;
        Some(w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
    }
    fn emit(&mut self, frame: launch::term_view::ViewFrame) -> bool {
        self.app.emit_to(self.label.as_str(), "term-view-frame", frame).is_ok()
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep(&mut self, d: std::time::Duration) {
        std::thread::sleep(d);
    }
}

/// 開始看一個窗格（#597）：畫面送到開它的視窗，不經過後台。同一個視窗同一個窗格只留一個。回觀看編號
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_open(window: tauri::WebviewWindow, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, id: Option<String>, partner_id: Option<partner::id::PartnerId>) -> Result<u64, String> {
    use std::sync::atomic::Ordering;
    let label = window.label().to_string();
    // 給編號（自己開的終端）或夥伴代號（夥伴視窗）；沒有編號也沒有代號照「看不到畫面」回。開之前先確認窗格認得，錯誤馬上回給畫面
    let id = {
        let terms = terms.inner().clone();
        launch::blocking_timeout(move || {
            let id = match (id, partner_id) {
                (Some(id), None) => id,
                (None, partner) => terms.term_id_of_partner(partner.as_ref())?,
                _ => return Err("要指定一個窗格".to_string()),
            };
            terms.view_meta(&id)?;
            Ok(id)
        })
        .await?
    };
    let state = Arc::new(launch::term_view::ViewState::default());
    let view_id = views.next.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        open.retain(|_, (l, i, st)| {
            let same = *l == label && *i == id;
            if same {
                st.stop.store(true, Ordering::SeqCst);
            }
            !same
        });
        open.insert(view_id, (label.clone(), id.clone(), state.clone()));
    }
    let app = window.app_handle().clone();
    let (terms, views) = (terms.inner().clone(), views.inner().clone());
    // 打字（#597 D）：一支專門送字的執行緒，一次一支、積壓合併。送不出去（窗格換了、授權沒了）就停下，並告訴畫面沒送出幾位元組
    {
        let (st, terms, app, label, id) = (state.clone(), terms.clone(), app.clone(), label.clone(), id.clone());
        std::thread::Builder::new()
            .name("asn-term-input".into())
            .spawn(move || {
                while !st.stop.load(Ordering::SeqCst) {
                    let Some((paste, text)) = st.input.next_batch(launch::term_view::INPUT_CHUNK_BYTES, std::time::Duration::from_millis(200)) else { continue };
                    let guard = terms.remote_input_guard(&id);
                    if guard == launch::term::RemoteGuard::HeldPrompt {
                        let _ = app.emit_to(label.as_str(), "term-view-input-error", serde_json::json!({ "view_id": view_id, "message": launch::term::HELD_LOCAL_REFUSED, "lost_bytes": text.len() }));
                        continue;
                    }
                    if guard == launch::term::RemoteGuard::SwitchModelPrompt && launch::term::input_would_answer_switch_model(&text) {
                        let _ = app.emit_to(label.as_str(), "term-view-input-error", serde_json::json!({ "view_id": view_id, "message": launch::term::SWITCH_LOCAL_REFUSED, "lost_bytes": text.len() }));
                        continue;
                    }
                    match terms.view_input(&id, &text, paste) {
                        Ok(()) => {
                            st.sent_chars.fetch_add(text.chars().count() as u64, Ordering::SeqCst);
                        }
                        Err(e) => {
                            let lost = st.input.close() + text.len();
                            let _ = app.emit_to(label.as_str(), "term-view-input-error", serde_json::json!({ "view_id": view_id, "message": e, "lost_bytes": lost }));
                            break;
                        }
                    }
                }
                let n = st.sent_chars.load(Ordering::SeqCst);
                if n > 0 {
                    elog!("終端畫面輸入結束：共 {n} 字（內容不記）");
                }
                // 打字紀錄（#956）：結束時把還沒寫的寫出
                let now = auth::now_ms();
                if let Some(line) = st.tally.lock().unwrap_or_else(|e| e.into_inner()).take(now) {
                    let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now as i64))]);
                }
            })
            .map_err(|e| e.to_string())?;
    }
    std::thread::Builder::new()
        .name("asn-term-view".into())
        .spawn(move || {
            let mut port = WindowViewPort { app: app.clone(), label: label.clone(), id, terms };
            let reason = launch::term_view::run_view(view_id, &state, &mut port);
            state.input.close();
            state.stop.store(true, Ordering::SeqCst);
            views.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&view_id);
            if let Some(r) = reason {
                let _ = app.emit_to(label.as_str(), "term-view-closed", serde_json::json!({ "view_id": view_id, "reason": r }));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(view_id)
}

/// 這位夥伴的終端畫面是不是開著、而且看得到（視窗沒有隱藏或縮小）。開著時本機的同意框先不跳，
/// 本人直接在畫面按鍵回答，兩邊不搶按鍵。查不到一律回 false，照原本的方式跳框
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_active(app: AppHandle, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> Result<bool, String> {
    let terms = terms.inner().clone();
    let Ok(id) = launch::blocking_timeout(move || terms.term_id_of_partner(partner_id.as_ref())).await else { return Ok(false) };
    let labels: Vec<String> = views.open.lock().unwrap_or_else(|e| e.into_inner()).values().filter(|(_, i, _)| *i == id).map(|(l, _, _)| l.clone()).collect();
    Ok(labels.iter().any(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))))
}

/// 這位夥伴在不在共用終端服務裡（#900）：在才能在 ASN 裡看它的終端（聊天頁第 2 格放「終端」）；
/// 更新前開的夥伴回 false（畫面改放前台／後台並請本人重新開一次）。只讀對照表，不讀畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_available(terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> bool {
    terms.in_service_of_partner(partner_id.as_ref())
}

/// 這位夥伴的終端狀態（#2424 C）：已登記（ok）／暫時接不回（waiting，重試中，不用重開）／確定不在（gone，才提示重開）。
/// 前台／後台鈕、詳情共用這一份；只讀記憶體裡的對照表，不讀畫面。reason 只給 console，不直接顯示
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_state(terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> launch::term::TermStateInfo {
    terms.partner_term_state(partner_id.as_ref())
}

/// 開窗中的暫時列（給打的名字）或 codex「僅顯示」列（給程序編號）要打開哪個窗格（#3113）。
/// 還沒有、不是 ASN 開的、認不準＝null；認窗規則見 `launch/term/open_wait.rs`
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_pane(terms: State<'_, Arc<launch::term::LiveTerms>>, typed: Option<String>, pid: Option<u32>) -> Result<Option<launch::term::OpenPane>, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || match (typed, pid) {
        (Some(typed), None) => terms.launch_pane(&typed),
        (None, Some(pid)) => {
            #[cfg(windows)]
            let os = launch::switch::RealOs;
            #[cfg(not(windows))]
            let os = launch::term::term_ident::ProcOs::new();
            terms.process_pane(&os, pid)
        }
        _ => Err("要指定名字或程序".to_string()),
    })
    .await
}

/// 停止看
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_close(views: State<'_, Arc<TermViews>>, view_id: u64) {
    if let Some((_, _, st)) = views.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&view_id) {
        st.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        st.input.close();
    }
}

/// 分頁不在畫面上就暫停讀取窗格（連線和畫面留著），切回來再恢復；恢復後會補推最新的一幅。找不到這個觀看就什麼都不做
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_set(views: State<'_, Arc<TermViews>>, view_id: u64, paused: bool) {
    if let Some((_, _, st)) = views
        .open
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&view_id)
    {
        st.paused.store(paused, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 在畫面裡打字（#597 D）：只有開著的畫面、而且是開它的那個視窗、而且視窗在前景才收；字先過 `check_input`，
/// 排進佇列由送字的執行緒一次一支送出（積壓太多回錯，不丟字）。`paste` 為真＝貼上（讓終端依程式的模式處理）。
/// 只有這個 Tauri 命令一個入口：不接後台、不接 CLI，沒有任何 relay 動作碰得到（守門測試）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_view_input(window: tauri::WebviewWindow, app: State<'_, App>, views: State<'_, Arc<TermViews>>, view_id: u64, data: String, paste: Option<bool>, ime: Option<bool>) -> Result<(), String> {
    let label = window.label().to_string();
    let state = {
        let open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        match open.get(&view_id) {
            Some((l, _, st)) if *l == label => st.clone(),
            _ => return Err("這個畫面沒有開著，不送".into()),
        }
    };
    if !crate::window_front::window_in_front(&window) {
        return Err("視窗不在前景，不送".into());
    }
    launch::term_view::check_input(&data)?;
    state.input.push(&data, paste.unwrap_or(false))?;
    let now = auth::now_ms();
    state.last_input_ms.store(now, std::sync::atomic::Ordering::SeqCst);
    // 打字紀錄（#956）：只記數量，不記內容
    let line = state.tally.lock().unwrap_or_else(|e| e.into_inner()).add(now, data.chars().count(), paste.unwrap_or(false), ime.unwrap_or(false));
    if let Some(line) = line {
        let _ = ui_log::append(&app.work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now as i64))]);
    }
    Ok(())
}

/// 讀一次歷史（B3）：人往上捲時，畫面才向後端要一次往上 `lines`（預設 200，夾在 1..=1000）行的捲動紀錄，
/// 連同同一時刻的游標與大小。只有開著的畫面、而且是開它的那個視窗才行；文字過 `filter_frame`、超過 1 MiB 只留最後的整行。
/// 一次性呼叫，不碰每幅輪詢的狀態；只讀，不送任何字到窗格
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_history(window: tauri::WebviewWindow, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, view_id: u64, lines: Option<u32>) -> Result<launch::term_view::ViewHistory, String> {
    let label = window.label().to_string();
    let id = {
        let open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        launch::term_view::view_pane_for_window(&open, view_id, &label)?
    };
    let lines = launch::term_view::clamp_history_lines(lines);
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || {
        let (raw, meta) = terms.view_history(&id, lines)?;
        Ok(launch::term_view::finish_history(&raw, lines, meta))
    })
    .await
}
