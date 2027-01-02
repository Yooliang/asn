//! 啟動階段（Tauri 的 setup）：邀請連結、系統匣、背景輪詢、內建收發室橋、心跳、門鈴等一次性的啟動工作。
//! 從 run() 搬出來的原樣內容，只把原本閉包吃進去的變數換成 SetupCtx 的欄位。
use super::*;

/// run() 交給啟動階段的東西（原本是 setup 閉包吃進去的變數）
pub(super) struct SetupCtx {
    #[cfg(desktop)]
    pub(super) frame_data_dir: PathBuf,
    #[cfg(desktop)]
    pub(super) background: bool,
    #[cfg(any(windows, target_os = "linux"))]
    pub(super) is_shot: bool,
    #[cfg(desktop)]
    pub(super) auto_acct_dir: PathBuf,
    #[cfg(desktop)]
    pub(super) now_wake_rx: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    pub(super) relay_obj: Option<Arc<Relay>>,
    pub(super) work_dir: PathBuf,
    pub(super) anon_url: Option<String>,
}

/// 建主視窗之前做的事（#3080）：先啟動內建收發室橋，再記一行。lib.rs 在建 Tauri 之前呼叫。
/// 畫面引擎沒回應時主執行緒會停在建視窗，啟動步驟（下面的 setup）跑不到；橋放在啟動步驟裡的話信就沒人轉交。
/// 呼叫位置的兩個前提：在「同一個視窗名只留一個」之後（不然兩支橋、信轉兩次）、在開機接回讀完存檔之後。
/// 橋拿不到主視窗，畫面卡住不會拖住它（test/rust/bridge-before-window-3080.test.mjs 守）。--shot 截圖模式不啟動
#[cfg(desktop)]
pub(super) fn before_window(bridge_mgr: &bridge::Manager, is_shot: bool) {
    if !is_shot {
        bridge_mgr.start_if_enabled();
    }
    elog!("啟動：開始建主視窗");   // 和 setup 開頭那一行成對：只有這行、沒有下一行，就是停在建主視窗
}

pub(super) fn setup(app: &mut tauri::App, ctx: SetupCtx) -> Result<(), Box<dyn std::error::Error>> {
    let SetupCtx {
        #[cfg(desktop)]
        frame_data_dir,
        #[cfg(desktop)]
        background,
        #[cfg(any(windows, target_os = "linux"))]
        is_shot,
        #[cfg(desktop)]
        auto_acct_dir,
        #[cfg(desktop)]
        now_wake_rx,
        relay_obj,
        work_dir,
        anon_url,
    } = ctx;
    // Tauri 先建好主視窗才呼叫這裡
    #[cfg(desktop)]
    elog!("啟動：主視窗建好");
    let handle = app.handle().clone();
    let _ = AUTH_APP.set(handle.clone());
    {
        use tauri_plugin_deep_link::DeepLinkExt;
        let dl = handle.deep_link();
        let mut first: Vec<String> = dl.get_current().ok().flatten().map(|v| v.iter().map(|u| u.to_string()).collect()).unwrap_or_default();
        first.extend(std::env::args().skip(1));
        if let Some(link) = invite_link::invite_link_from_args(&first) {
            deliver_invite(&handle, link);
        }
        let h = handle.clone();
        dl.on_open_url(move |ev| {
            let urls: Vec<String> = ev.urls().iter().map(|u| u.to_string()).collect();
            if let Some(link) = invite_link::invite_link_from_args(&urls) {
                deliver_invite(&h, link);
            }
        });
        // 沒經過安裝程式（開發、綠色版）也讓 asn:// 指到這個程式；失敗不影響其他功能。
        // 截圖模式（--shot，測試、CI）不登記：它會改真實使用者的登錄檔，把 asn:// 指到測試用的執行檔
        #[cfg(any(windows, target_os = "linux"))]
        if !is_shot {
            let _ = dl.register("asn");
        }
    }
    #[cfg(desktop)]
    if handle.state::<App>().shot.is_none() {
        let h = handle.clone();
        let dir = handle.state::<App>().work_dir.clone();
        open_request::take(&dir);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                if let Some(link) = invite_link::take_from_inbox(&dir) {
                    deliver_invite(&h, link);
                }
                if open_request::take(&dir) {
                    wins::show_main(h.clone());
                }
            }
        });
    }
    #[cfg(desktop)]
    {
    let me_flags = settings::me_flags(&frame_data_dir);
    wins::init_frame(&handle, me_flags.native_frame);
    wins::ui_scale_cmds::init_ui_scale(&handle, settings::ui_scale::saved(&frame_data_dir));
    #[cfg(target_os = "linux")]
    wins::init_notes(&handle);
    tray::init(&handle, me_flags.close_to_tray);
    tray::build(&handle);
    if handle.state::<App>().shot.is_none() {
        let (h, dir) = (handle.clone(), work_dir.clone());
        let every = std::time::Duration::from_millis(env_ms("ASN_WINDOW_FALLBACK_MS", 30_000));
        let stale = std::time::Duration::from_millis(env_ms("ASN_WINDOW_STALE_MS", relay::UI_STALE_MS));
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                if launch::logout_list::stopped(&dir) {
                    continue;
                }
                let Some(r) = h.state::<App>().relay.clone() else { return };
                match r.fallback_tick(heartbeat::now_ms(), r.link.polls.screen_stale(stale).as_millis() as u64).await {
                    Ok(n) if n > 0 => {
                        elog!("window fallback: took {n} mail(s) for ASN window, spool={}", r.spool_len());
                        tray::set_tray_unread(h.clone(), r.spool_len() as u32);
                        let _ = h.emit("window-spool", r.spool_len());
                    }
                    Ok(_) => {}
                    Err(e) => elog!("window fallback failed: {e}"),
                }
            }
        });
    }
    // Claude 帳號自動加入／回存：啟動後 15 秒起每 60 秒一次（asn-me.json 的 autoAddClaude 開著才動，預設開）；--shot 截圖模式不動
    if handle.state::<App>().shot.is_none() {
        let h = handle.clone();
        tauri::async_runtime::spawn(claude_accounts::auto_loop(auto_acct_dir.clone(), claude_accounts::AUTO_FIRST, claude_accounts::auto_every(), move |o| {
            let _ = h.emit("claude-account-auto", o);
        }));
    }
    if handle.state::<App>().shot.is_none() {
        let h = handle.clone();
        tauri::async_runtime::spawn(grok_accounts::auto_loop(grok_accounts::AUTO_FIRST, grok_accounts::auto_every(), move |o| {
            let _ = h.emit("grok-account-auto", o);
        }, |line| elog!("{line}")));
    }
    if handle.state::<App>().shot.is_none() {
        let h = handle.clone();
        tauri::async_runtime::spawn(codex_library::keep_loop(std::time::Duration::from_secs(25), std::time::Duration::from_secs(60), move |o| {
            if let Err(e) = h.emit("codex-account-auto", o) {
                elog!("[Codex 帳號] 沒能通知畫面重讀帳號：{e}");
            }
        }));
    }
    if handle.state::<App>().shot.is_none() {
        tauri::async_runtime::spawn(doing_cmds::tell_windows(handle.clone()));
        tauri::async_runtime::spawn(minimax_accounts::keep_loop(std::time::Duration::from_secs(30), std::time::Duration::from_secs(60)));
    }
    if handle.state::<App>().shot.is_none() {
        tauri::async_runtime::spawn(async {
            if let Some(line) = launch::pi_setup::install_at_start().await {
                elog!("{line}");
            }
        });
    }
    if handle.state::<App>().shot.is_none() {
        cli::note::note_here();
        let h = handle.clone();
        let dir = auto_acct_dir.clone();
        tauri::async_runtime::spawn(async move {
            let rep = claude_mod::check_at_start(dir).await.report();
            let _ = h.emit("claude-mod-status", rep);
        });
    }
    if handle.state::<App>().shot.is_none() {
        std::thread::spawn(tray::repair_autostart);
        wins::quota_desk::open_if_kept(&handle);
    }
    if background {
        tray::start_hidden(&handle);
    }
    }
    if relay_obj.is_some() && handle.state::<auth::AuthState>().status().signed_in {
        let h = handle.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            account::switch::bind_at_startup(&h.state::<App>(), &h.state::<auth::AuthState>(), &h).await;
        });
    }
    #[cfg(desktop)]
    if let (Some(r), Some(gd), true) = (handle.state::<App>().relay.clone(), guard::guard_dir(), handle.state::<App>().shot.is_none()) {
        let wd = handle.state::<App>().work_dir.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            guard::crash_notice::send_via(&r, gd, |l| ui_log::log_info(&wd, l)).await;
        });
    }
    if let (Some(r), true) = (handle.state::<App>().relay.clone(), handle.state::<App>().shot.is_none()) {
        tauri::async_runtime::spawn(ledger_screen_cmds::keep_ledger(r));
    }
    #[cfg(target_os = "android")]
    if let Some(r) = handle.state::<App>().relay.clone() {
        let node = handle.state::<App>().node.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            node_rotate::run_live(r, identity::relay_home(), node).await;
        });
    }
    #[cfg(desktop)]
    {
    // 密碼小幫手的管道（git／ssh 的 askpass 請 ASN 跳窗收密碼）：--shot 截圖模式不啟動
    if handle.state::<App>().shot.is_none() {
        askpass::dialog::start(&handle);
    }
    // 內建收發室橋在建主視窗之前就啟動了（上面的 before_window）。這裡只留：啟動時舊版收發室橋在跑而讓步的話，
    // 舊橋一退出就自動接手（設定仍開著）；--shot 截圖模式不啟動
    if handle.state::<App>().shot.is_none() {
        let h2 = handle.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                h2.state::<bridge::Manager>().poll_handoff();
            }
        });
    }
    // 正在聽的歌：輪詢執行緒常駐，但開關預設關（前端交來開才讀）；--shot 截圖模式不啟動
    if let (Some(r), Some(rx)) = (relay_obj.clone(), now_wake_rx.lock().unwrap().take()) {
        if handle.state::<App>().shot.is_none() {
            let h = handle.clone();
            let r6 = r.clone();
            nowplaying::spawn_poller(r.now_playing.clone(), rx, move |v| {
                r6.presence_wake.notify_one();
                let _ = h.emit("asn:now-playing", v);
            });
        }
    }
    }
    if let Some(r) = relay_obj.clone() {
        let wd = work_dir.clone();
        let r2 = r.clone();
        let r3 = r.clone();
        tauri::async_runtime::spawn(async move { r3.sync_device_name().await });
        #[cfg(not(desktop))]
        start_device_key_publish(r.clone(), handle.state::<App>().data_dir.clone());
        #[cfg(not(desktop))]
        {
            let h = handle.clone();
            r.set_caps_source(ask_show_cap::ASK_SHOW_CAP, ask_show_cap::signed_in_source(move || h.state::<auth::AuthState>().status().signed_in));
        }
        #[cfg(desktop)]
        if handle.state::<App>().shot.is_none() {
            launch::codex_open::own_provider::tell_other_devices(&r);
            let (r6, r7, wd6, wd7) = (r.clone(), r.clone(), work_dir.clone(), work_dir.clone());
            let every = std::time::Duration::from_secs(300);
            tauri::async_runtime::spawn(acct_remote::report_loop(r.link.polls.watch(), std::time::Duration::from_secs(5), every, move || login_turned(r7.clone(), wd7.clone()), move || report_accounts(r6.clone(), wd6.clone())));
        }
        #[cfg(desktop)]
        for (cap, tool) in [("login_minimax", "mcode"), ("login_grok", "grok")] {
            r.set_caps_source(cap, Arc::new(move || agent_setup::kept::has_here(tool).then(|| serde_json::json!({ cap: 1 }))));
        }
        #[cfg(desktop)]
        if handle.state::<App>().shot.is_none() {
            start_acct_incoming(handle.clone(), r.clone(), handle.state::<App>().data_dir.clone(), work_dir.clone());
        }
        // 這台實際登入的 Claude 帳號：盯著 .claude.json 的變化（不輪詢），帳號一換就立刻回報、立刻重查額度（#1880）
        #[cfg(desktop)]
        if handle.state::<App>().shot.is_none() {
            claude_login::spawn_watch(claude_accounts::claude_home());
        }
        // Claude 額度：直接查這台目前登入的帳號（每 10 分鐘一次、切換後立刻一次）；先把舊版接在狀態列上的額度串接還原
        #[cfg(desktop)]
        if handle.state::<App>().shot.is_none() {
            let wd8 = work_dir.clone();
            let log8 = move |line: String| {
                let _ = ui_log::append(&wd8, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
            };
            tauri::async_runtime::spawn(async move {
                if let Some(line) = tauri::async_runtime::spawn_blocking(statusline_restore::restore_on_start).await.ok().flatten() {
                    log8(line);
                }
                // 壓縮窗：Claude 設定檔沒有明確寫就補寫（同一個檔，接在狀態列還原之後做，不同時改）；結果記一行
                if let Ok(line) = tauri::async_runtime::spawn_blocking(compact_window::init_on_start).await {
                    log8(line);
                }
                claude_quota::run_loop(claude_accounts::claude_home(), crate::claude_dirs::env_value(), log8).await
            });
        }
        #[cfg(desktop)]
        if handle.state::<App>().shot.is_none() {
            let wd7 = work_dir.clone();
            tauri::async_runtime::spawn(quota_readers::run_loop(identity::home_dir(), grok_accounts::grok_home(), launch::term::free_memory_bytes, move |line| {
                let _ = ui_log::append(&wd7, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
            }));
        }
        // 在線狀態與版本：啟動後（等前端把狀態交過來）與每 60 秒回報一次；前端改狀態會叫醒立刻回報。
        // 後台回 404／400 就放慢再試（#3025）；--shot 模式連的是本機假後端。
        let r4 = r.clone();
        let up_handle = handle.clone();
        tauri::async_runtime::spawn(async move {
            let every = std::time::Duration::from_millis(env_ms("ASN_PRESENCE_MS", relay::PRESENCE_EVERY_MS));
            // 迴圈本身與無視窗版共用（relay/presence_loop.rs）；這裡只接電腦版才有的更新與安裝請求
            relay::presence_loop(&r4, env!("CARGO_PKG_VERSION"), std::time::Duration::from_secs(2), every, || {
                let (r4, up_handle) = (r4.clone(), up_handle.clone());
                async move {
                    // 本人在別台按了「更新」：用內建更新器自己下載、驗簽、安裝、重開（失敗回報原因）。手機版沒有內建更新器（走應用程式商店）
                    #[cfg(desktop)]
                    if r4.take_update_request() {
                        let (h, r5) = (up_handle.clone(), r4.clone());
                        tauri::async_runtime::spawn(async move {
                            match updater::run_remote(&h).await {
                                Ok(updater::Remote::Latest) => r5.report_update_result(true, "已是最新版").await,
                                Ok(_) => {}
                                Err(e) => r5.report_update_result(false, &e).await,
                            }
                        });
                    }
                    // 本人在手機上要這台安裝並登入 Claude Code：本機三道把關（開關、已登入、同一個人）過了才做
                    #[cfg(desktop)]
                    if let Some(ask) = r4.take_setup_request() {
                        tauri::async_runtime::spawn(run_remote_setup(up_handle.clone(), r4.clone(), ask));
                    }
                }
            })
            .await;
        });
        let mut last: Vec<String> = vec![];
        tauri::async_runtime::spawn(async move {
            loop {
                // 現用名與還沒過期的舊名各寫一份心跳；掉出清單的清掉
                let names = r2.active_names();
                for gone in last.iter().filter(|n| !names.contains(n)) {
                    heartbeat::clear_heartbeat(&wd, gone, std::process::id());
                }
                for n in &names {
                    if let Err(e) = heartbeat::write_heartbeat(&wd, n, std::process::id(), heartbeat::now_ms()) {
                        elog!("heartbeat failed: {e}");
                    }
                }
                last = names;
                tokio::time::sleep(std::time::Duration::from_millis(heartbeat::heartbeat_ms())).await;
            }
        });
        // 遠端密碼請求（#26 第二期）的確認端：門鈴響或每 60 秒保底查一次待確認；沒登入就不打後台。--shot 截圖模式不啟動
        #[cfg(desktop)]
        let secret_wake = if handle.state::<App>().shot.is_none() { Some(secret_remote::desktop::start(&handle, r.clone())) } else { None };
        #[cfg(desktop)]
        let (term_wake, view_notify, perm_notify, fp_notify) = if handle.state::<App>().shot.is_none() {
            let w = Arc::new(tokio::sync::Notify::new());
            let vw = Arc::new(tokio::sync::Notify::new());
            let pw = Arc::new(tokio::sync::Notify::new());
            let fw = Arc::new(tokio::sync::Notify::new());
            // 手機要核對這台的指紋（#1863）：門鈴叫醒才領取，領到就跳出 QR Code 視窗
            fp_show::start(handle.clone(), r.clone(), fw.clone());
            start_perm_remote_poller(handle.clone(), r.clone(), handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(), handle.state::<App>().data_dir.clone(), pw.clone());
            start_device_key_publish(r.clone(), handle.state::<App>().data_dir.clone());
            start_view_poller(handle.clone(), r.clone(), handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(), handle.state::<App>().data_dir.clone(), handle.state::<App>().node.clone(), vw.clone());
            start_term_remote_poller(
                handle.clone(),
                r.clone(),
                handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(),
                handle.state::<App>().data_dir.clone(),
                w.clone(),
            );
            (Some(w), Some(vw), Some(pw), Some(fw))
        } else {
            (None, None, None, None)
        };
        if let Some(url) = anon_url.clone() {
            let h = handle.clone();
            #[cfg(desktop)]
            let term_wake_bell = term_wake.clone();
            #[cfg(desktop)]
            let view_wake_bell = view_notify.clone();
            #[cfg(desktop)]
            let perm_wake_bell = perm_notify.clone();
            #[cfg(desktop)]
            let fp_wake_bell = fp_notify.clone();
            let rings = r.link.subscribe();
            let tell = handle.clone();
            if handle.state::<App>().shot.is_none() {
                link_run::start(r.clone(), &handle.state::<App>().data_dir, move |on| {
                    if let Err(e) = tell.emit(link_run::REPLACED_EVENT, serde_json::json!({ "on": on })) {
                        elog!("link-replaced emit failed: {e}");
                    }
                });
                tauri::async_runtime::spawn(doing_watch::tell_windows_far(handle.clone(), r.clone()));
                let h = handle.clone();
                tauri::async_runtime::spawn(r.link.polls.watch().tell(move |pace| {
                    if let Err(e) = h.emit("relay-pace", pace) {
                        elog!("relay-pace emit failed: {e}");
                    }
                }));
                let (rc, hc) = (r.clone(), handle.clone());
                tauri::async_runtime::spawn(async move {
                    let call = |action: &'static str, body: Option<serde_json::Value>| {
                        let (r, h) = (rc.clone(), hc.clone());
                        async move {
                            let got = match account::signing_token_checked(&h.state::<auth::AuthState>()).await {
                                Ok(token) => r.signed_optional(action, r.resume_asking(action, body), Some(&token)).await,
                                Err(f) => Err(format!("no signing token: {f:?}")),
                            };
                            r.link.waiting_from(action, &got);
                            r.resume_heard(action, &got);
                            got
                        }
                    };
                    catch_up::run(&rc.link.polls, call, |line| elog!("{line}")).await
                });
            }
            tauri::async_runtime::spawn(async move {
                let topic = bell::await_topic(|| r.api("whoami", None), |_| {}).await;
                link_run::hear_with_bell(rings, url, topic, move |up| r.link.polls.bell(up), move |ring| {
                    for act in bell::ring_actions(ring) {
                        match act {
                            bell::BellAction::EmitBell(kind) => {
                                let _ = h.emit("relay-bell", serde_json::json!({ "kind": kind }));
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakeAcctSwitch => {
                                acct_remote::INCOMING_WAKE.notify_one();
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakeAcctReport => claude_login::wake_report(),
                            #[cfg(desktop)]
                            bell::BellAction::WakeScreenRead => launch::screen_reading::others::rang(),
                            #[cfg(desktop)]
                            bell::BellAction::WakeSecret => {
                                if let Some(w) = &secret_wake {
                                    w.notify_one();
                                }
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakePerm => {
                                if let Some(w) = &perm_wake_bell {
                                    w.notify_one();
                                }
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakeTerm => {
                                if let Some(w) = &term_wake_bell {
                                    w.notify_one();
                                }
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakeView => {
                                if let Some(w) = &view_wake_bell {
                                    w.notify_one();
                                }
                            }
                            #[cfg(desktop)]
                            bell::BellAction::WakeFpShow => {
                                if let Some(w) = &fp_wake_bell {
                                    w.notify_one();
                                }
                            }
                            #[cfg(not(desktop))]
                            _ => {}
                        }
                    }
                })
                .await;
            });
        }
        #[cfg(desktop)]
        if let (Some(url), Some(relay), true) = (anon_url, handle.state::<App>().relay.clone(), handle.state::<App>().shot.is_none()) {
            let h = handle.clone();
            presence_run::start(relay, url, handle.state::<App>().node.clone(), move |update| {
                if let Err(e) = h.emit("relay-presence", update.payload()) {
                    elog!("relay-presence emit failed: {e}");
                }
            });
        }
    }
    Ok(())
}
