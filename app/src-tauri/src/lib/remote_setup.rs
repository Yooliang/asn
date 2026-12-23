//! 遠端要求的安裝、重新登入與裝置登入流程。
use super::*;

/// 手機要求「替這台登入 Claude」、而 Claude 顯示已登入時，這台本機有沒有登入已經失效的證據（#1512 C）。
/// 只認對話紀錄的失效判定（login_watch，要是新的判定）。讀畫面的結果只拿來顯示入口與標籤，不當放行的證據。
/// 回的原因只進 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn claude_relogin_evidence() -> Option<&'static str> {
    login_watch::failed_recently(heartbeat::now_ms() as i64).then_some("對話紀錄判定登入失效")
}

/// 這台本機的 Claude 是不是剛被判定登入失效（只讀，#1645）：和手機要求重新登入時看的是同一個判定（login_watch，要是新的判定）。
/// 給電腦版設備頁決定要不要出現本機的「重新登入 Claude」；沒判定過、太舊、沒失效都回 false
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn claude_login_failed() -> bool {
    claude_relogin_evidence().is_some()
}

/// 讀畫面（背景工作最新的判斷）有沒有夥伴視窗停在「要重新登入」（Please run /login）
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn claude_screen_says_login() -> bool {
    let login = launch::claude_screen::status_code(launch::claude_screen::ClaudeScreenKind::Login);
    launch::term::partner_notices().iter().any(|n| n.code == login)
}

/// 手機觸發的安裝並登入（presence 回應帶來的請求）：本機三道把關過了才開始，開始時跳出看得見的通知（附取消），結果回報到手機
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn run_remote_setup(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::remote::{gate, Gate};
    if ask.mode == relay::LOGIN_WINDOW_MODE {
        let allowed = agent_setup::switch::remote_allowed(&handle.state::<App>().data_dir);
        let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
        return launch::pi_login::answer(&relay, &ask, allowed, token.as_deref(), launch::pi_login::open_real).await;
    }
    if ask.mode == "relogin" {
        return run_remote_relogin(handle, relay, ask).await;
    }
    if ask.mode != "install" {
        elog!("手機要求的模式不認得，已拒絕");
        relay.report_setup_result(false, agent_setup::remote::REFUSE_BAD_REQUEST, None).await;
        return;
    }
    // #933：別家的裝置碼型登入走另一條路（同樣先過本機把關）
    if ask.kind != "claude" {
        return run_remote_device_login(handle, relay, ask).await;
    }
    let requested_by = ask.by;
    let app = handle.state::<App>();
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    if let Gate::Refuse(why) = gate(agent_setup::switch::remote_allowed(&app.data_dir), token.as_deref(), &requested_by) {
        elog!("手機要求安裝並登入被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    // 已經有一輪在跑：直接回報，不去動那一輪的小窗
    if agent_setup::setup::is_busy() {
        relay.report_setup_result(false, "這台電腦正在安裝並登入，請稍後再試", None).await;
        return;
    }
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消，是不跳本機確認窗的前提。開不起來就不開始，回報手機
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不開始安裝：{e}");
            relay.report_setup_result(false, "這台電腦無法顯示進度，沒有開始安裝", None).await;
            return;
        }
    };
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": "正在依你手機的要求安裝並登入 Claude Code", "cancellable": true }));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude(
        relay.clone(),
        agent_setup_token_fn(&handle),
        // 已登入時要不要重新登入（#1512 C）：只看這台本機的失效證據，手機的請求裡沒有、也不能有這個選項
        Arc::new(claude_relogin_evidence),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |d| {
            let _ = tx.send(d);
        },
    );
    if let Err(e) = started {
        relay.report_setup_result(false, &e, None).await;
        wins::close_setup_progress(&handle, round);
        return;
    }
    match rx.await {
        Ok(d) => {
            wins::progress_emit(&h2, d.to_json());
            let (ok, text, replaced) = d.report_fields();
            relay.report_setup_result(ok, &text, replaced.as_deref()).await;
        }
        Err(_) => {
            wins::progress_emit(&h2, serde_json::json!({ "phase": "done", "ok": false, "text": "安裝並登入中途中斷" }));
            relay.report_setup_result(false, "安裝並登入中途中斷", None).await
        }
    }
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// 手機請求（重新登入）的紀錄寫進 ui.log（和其他紀錄、設定頁「開啟記錄」同一份）。只寫固定句型與原因類別，不寫網址、授權碼、帳號
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn remote_setup_log(handle: &AppHandle, line: &str) {
    let _ = ui_log::append(&handle.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
}

/// 重新登入的結果回報到手機；回報沒送到也寫一行到 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn report_relogin(handle: &AppHandle, relay: &Relay, ok: bool, text: &str) {
    if relay.try_report_setup_result(ok, text, None).await {
        remote_setup_log(handle, if ok { "手機要求重新登入 Claude：已回報成功" } else { "手機要求重新登入 Claude：已回報失敗" });
    } else {
        remote_setup_log(handle, "手機要求重新登入 Claude：回報沒有送到");
    }
}

/// 手機要這台重新登入 Claude（#1592）：不受「允許從手機安裝並登入」的開關限制，改確認是本人（這台登入著同一個 ASN 帳號）；
/// 只重新登入，不裝、不更新、不下載任何東西（Claude Code 沒裝好就擋下）。登入網址走既有的「要你確認」請求送到本人的設備。
/// 收到、把關結果、回報結果、回報失敗各寫一行固定句子到 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn run_remote_relogin(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::remote::{gate_relogin, refuse_tag, Gate, REFUSE_BAD_REQUEST};
    remote_setup_log(&handle, "手機要求重新登入 Claude：電腦已收到");
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    let verdict = if ask.kind == "claude" { gate_relogin(token.as_deref(), &ask.by) } else { Gate::Refuse(REFUSE_BAD_REQUEST) };
    if let Gate::Refuse(why) = verdict {
        elog!("手機要求重新登入被拒絕：{why}");
        remote_setup_log(&handle, &format!("手機要求重新登入 Claude：把關擋下（{}）", refuse_tag(why)));
        report_relogin(&handle, &relay, false, why).await;
        return;
    }
    remote_setup_log(&handle, "手機要求重新登入 Claude：把關通過，開始確認");
    if agent_setup::setup::is_busy() {
        remote_setup_log(&handle, "手機要求重新登入 Claude：這台電腦正在處理別的登入，沒有動作");
        report_relogin(&handle, &relay, false, "這台電腦正在安裝或登入，請稍後再試").await;
        return;
    }
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消。開不起來就不開始，回報手機
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不重新登入：{e}");
            remote_setup_log(&handle, "手機要求重新登入 Claude：無法顯示進度，沒有動作");
            report_relogin(&handle, &relay, false, "這台電腦無法顯示進度，沒有開始重新登入").await;
            return;
        }
    };
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": "正在依你手機的要求重新登入 Claude", "cancellable": true }));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude_relogin(
        relay.clone(),
        agent_setup_token_fn(&handle),
        // 登入看起來正常時要不要重新登入：只看這台本機的失效證據，手機的請求裡沒有、也不能有這個選項
        Arc::new(claude_relogin_evidence),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |d| {
            let _ = tx.send(d);
        },
    );
    if let Err(e) = started {
        elog!("重新登入無法開始：{e}");
        remote_setup_log(&handle, "手機要求重新登入 Claude：沒有開始（已經有別的登入在進行）");
        report_relogin(&handle, &relay, false, &e).await;
        wins::close_setup_progress(&handle, round);
        return;
    }
    match rx.await {
        Ok(d) => {
            wins::progress_emit(&h2, d.to_json());
            let (ok, text, _) = d.report_fields();
            remote_setup_log(&handle, &format!("手機要求重新登入 Claude：結果 {}", d.finish.tag()));
            report_relogin(&handle, &relay, ok, &text).await;
        }
        Err(_) => {
            wins::progress_emit(&h2, serde_json::json!({ "phase": "done", "ok": false, "text": "重新登入中途中斷" }));
            remote_setup_log(&handle, "手機要求重新登入 Claude：中途中斷");
            report_relogin(&handle, &relay, false, "重新登入中途中斷").await;
        }
    }
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// #933 PR-5b：手機要這台登入裝置碼型 CLI（Codex、Grok）。依序：本機把關（開關、同一個人）→ 檢查請求（本機認得的手機、
/// 簽章、欄位、到期、沒處理過）→ 有驗證過的執行檔 → 開進度小窗（看得到、能取消）→ 跑登入，網址＋代碼加密後放回後台給那支手機
/// → 回報結果（固定句子，不帶網址或代碼）。任何一步不過就不跑登入、不送任何東西
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn run_remote_device_login(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::device_remote as dr;
    use agent_setup::remote::{gate, Gate};
    let app = handle.state::<App>();
    let name = dr::vendor_name(&ask.kind);
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    if let Gate::Refuse(why) = gate(agent_setup::switch::remote_allowed(&app.data_dir), token.as_deref(), &ask.by) {
        elog!("手機要求登入 {name} 被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    let Some(d) = ask.device.as_ref() else {
        relay.report_setup_result(false, "要求的格式不對", None).await;
        return;
    };
    let now_s = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs() as i64).unwrap_or(0);
    let now = now_s();
    // 同一筆只處理一次：驗章前先查存檔的紀錄（重開 ASN 也擋得住）；讀不到紀錄也不接受
    match view_seen::check_unseen_in(&app.data_dir, dr::LOGIN_SEEN_FILE, &d.rid, now) {
        Ok(()) => {}
        Err(e) if e == view_seen::ALREADY_SEEN => {
            relay.report_setup_result(false, device_relay::Refuse::Replayed.text(), None).await;
            return;
        }
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到處理紀錄：{e}");
            relay.report_setup_result(false, "這台電腦讀不到處理紀錄，沒有開始登入", None).await;
            return;
        }
    }
    if let Some(pk) = device_relay::signed_key_to_record(d, &ask.kind, &relay.node, now) {
        if let Err(e) = device_id::trust_signed_request(&app.data_dir, &d.p_node, pk, &d.payload, &d.sig, crate::auth::now_ms()) {
            elog!("手機要求登入 {name}：記不下帶本人證明的設備：{e}");
        }
    }
    let known = match device_id::live::known(&app.data_dir) {
        Ok(k) => k,
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到認得的設備：{e}");
            relay.report_setup_result(false, "這台電腦讀不到認得的設備紀錄，沒有開始登入", None).await;
            return;
        }
    };
    let checked = device_relay::verify_request(&d.payload, &d.sig, &ask.kind, &relay.node, &d.p_node, d.p_sign_pub.as_deref(), &known, now);
    let req = match checked {
        Ok(r) if r.rid == d.rid => r,
        Ok(_) => {
            relay.report_setup_result(false, "要求的格式不對", None).await;
            return;
        }
        Err(r) => {
            // log 記真正的原因（不認得／金鑰變了／沒允許），回給手機的是同一句
            elog!("手機要求登入 {name} 被拒絕：{r:?}");
            relay.report_setup_result(false, r.text(), None).await;
            return;
        }
    };
    // 驗過就先記下並存檔，存不進去就不開始。rid 在這裡就算用掉了：之後任何一步沒過（例如沒裝 Codex、正在忙），手機都要重新發起
    if let Err(e) = view_seen::record_in(&app.data_dir, dr::LOGIN_SEEN_FILE, &req.rid, req.exp, now) {
        elog!("手機要求登入 {name}：記不下這次要求：{e}");
        relay.report_setup_result(false, "這台電腦記不下這次要求，沒有開始登入", None).await;
        return;
    }
    let eng = match dr::engine_here(&ask.kind) {
        Ok(e) => e,
        Err(e) => {
            relay.report_setup_result(false, &e, None).await;
            return;
        }
    };
    // 和安裝並登入 Claude Code 同一把鎖：正在跑就不開始、不去動那一輪的小窗
    let lock = match agent_setup::setup::begin_remote_round() {
        Ok(g) => g,
        Err(_) => {
            relay.report_setup_result(false, "這台電腦正在安裝或登入，請稍後再試", None).await;
            return;
        }
    };
    let key = match device_id::live::key_async(&app.data_dir).await {
        Ok(k) => k,
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到設備金鑰：{e}");
            relay.report_setup_result(false, "這台電腦讀不到設備金鑰，沒有開始登入", None).await;
            return;
        }
    };
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消。開不起來就不開始
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不開始登入：{e}");
            relay.report_setup_result(false, "這台電腦無法顯示進度，沒有開始登入", None).await;
            return;
        }
    };
    let text = format!("你的手機正在替這台登入 {name}。登入網址和代碼只會出現在那支手機上");
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": text, "cancellable": true }));
    wins::progress_emit(&handle, serde_json::json!({ "phase": "login", "text": text }));
    // 登入程序的上限：請求到期和 15 分鐘取較早的；代碼過了這個時間一定用不了。前面可能等過金鑰庫、開小窗，開始前重取時間
    let started = now_s();
    let total = std::time::Duration::from_secs((req.exp - started).clamp(1, device_relay::MAX_LIFETIME_SECS) as u64);
    let lim = agent_setup::device_login::Limits { total, ..Default::default() };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<device_relay::Sealed>();
    let stop: dr::StopWhy = Default::default();
    let show = dr::RemoteShow { req: req.clone(), key, code_exp: started + total.as_secs() as i64, tx, stop: stop.clone(), cancelled: agent_setup::setup::cancel_requested };
    let h = handle.clone();
    let login = tokio::task::spawn_blocking(move || {
        let _lock = lock;
        let sp = agent_setup::proc::RealSpawner { pid_file: Some(identity::relay_home().join("setup").join("device_login.pid")), env: vec![] };
        agent_setup::device_login::run_device_login(eng.as_ref(), &sp, &show, &lim, &|step| wins::progress_emit(&h, dr::step_json(step)))
    });
    // 讀到的網址＋代碼（已加密）放回後台，其他錯誤最多試 3 次。
    // 第一次就 404＝這筆已經不在（過期、被新的請求蓋掉）：請登入程序停下，不重試。
    // 重試時才 404：多半是前一次其實已經放進去、只是回應沒收到（後台只收一次），當成已送達，讓本人繼續授權
    let (r2, stop2, rid) = (relay.clone(), stop.clone(), req.rid.clone());
    let sender = tokio::spawn(async move {
        while let Some(s) = rx.recv().await {
            for tries in 1..=3 {
                match r2.setup_code_put(&rid, &s).await {
                    Ok(()) => break,
                    Err(relay::CodePutErr::Gone) if tries == 1 => {
                        dr::stop_with(&stop2, dr::STOP_GONE);
                        return;
                    }
                    Err(relay::CodePutErr::Gone) => break,
                    Err(relay::CodePutErr::Other(e)) => {
                        elog!("登入資料放回失敗（第 {tries} 次）：{e}");
                        if tries == 3 {
                            dr::stop_with(&stop2, dr::STOP_UNSENT);
                            return;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    }
                }
            }
        }
    });
    let outcome = login.await.unwrap_or_else(|_| agent_setup::device_login::Outcome::Failed("登入中途中斷".to_string()));
    let _ = sender.await;
    let why = *stop.lock().unwrap_or_else(|e| e.into_inner());
    let (ok, text) = dr::report_of(&outcome, &ask.kind, why);
    wins::progress_emit(&handle, serde_json::json!({ "phase": "done", "ok": ok, "text": text }));
    relay.report_setup_result(ok, &text, None).await;
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// 本人在這台電腦上按「安裝並登入 Claude Code」。本人簽章不在這裡取好帶著走：安裝要好幾分鐘，權杖可能中途過期，
/// 所以建一個「取權杖的函式」交給流程，登入網址送出前才取（來源仍只有視窗程式的記憶體）。
/// 沒登入帳號就不開始（登入網址要靠本人簽章才送得到手機）；已經有一個在跑，直接回錯；
/// 進度與結果用事件 `agent-setup` 送給畫面，立刻回來。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn agent_setup_start(app: State<'_, App>, auth: State<'_, auth::AuthState>, handle: AppHandle, confirmed: bool) -> Result<(), String> {
    // 本機確認：畫面要先把 agent_setup_plan 的文字給本人看，本人按了才帶 confirmed = true。沒確認就不開始（不能只有按鈕沒有確認窗）
    if !confirmed {
        return Err("需要你先確認才能開始".to_string());
    }
    let relay = relay_of(&app)?;
    account::signing_token(&auth).await.filter(|t| !t.is_empty()).ok_or("請先登入你的帳號，才能把登入網址送到手機")?;
    let token = agent_setup_token_fn(&handle);
    // 已經有一輪在跑（可能是手機要求的）：直接回錯，不去動那一輪的小窗
    if agent_setup::setup::is_busy() {
        return Err("這台電腦正在安裝並登入，請等它做完".to_string());
    }
    // 人就在電腦前：右下角的進度小窗跟手機要求時是同一個（開不起來也沒關係，設備頁裡也看得到進度）
    let round = wins::open_setup_progress(&handle).map_err(|e| elog!("開進度小窗失敗：{e}")).ok();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude(
        relay,
        token,
        // 本人在這台電腦前按的：照舊（已登入就不動）
        Arc::new(|| None),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |r| {
            wins::progress_emit(&h2, r.to_json());
            // 結果留在畫面上幾秒再關（編號不是這一輪就不關）
            if let Some(round) = round {
                let h = h2.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS));
                    wins::close_setup_progress(&h, round);
                });
            }
        },
    );
    if started.is_err() {
        if let Some(round) = round {
            wins::close_setup_progress(&handle, round);
        }
    }
    started
}
