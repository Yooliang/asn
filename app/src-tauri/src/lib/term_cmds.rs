//! 夥伴終端的命令：提醒、許可提示、狀態、代答、遠端許可輪詢、認領。
use super::*;

/// 重開自動接回的結果（#767）：已接回幾位、接不回來的名字與原因，不含對話內容，只給本機畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn auto_resume_status(app: State<'_, App>) -> serde_json::Value {
    launch::auto_resume::read_status(&app.data_dir)
}

/// 夥伴卡住的本機提醒：只有視窗名與固定代號（todo-next-162），只給本機畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn partner_notices() -> Vec<launch::term::PartnerNotice> {
    launch::term::partner_notices()
}

/// 讀畫面這次實際有沒有在跑（給逾時後決定要不要切前台）；非 Windows 沒設環境變數就是沒跑
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn partner_notices_active() -> bool {
    launch::term::screen_watch_active()
}

/// 權限詢問的文字，給本機畫面確認（只有權限詢問才有）。畫面帶夥伴代號，入口問目錄那一位現在的視窗；
/// 下游找活視窗還比現名，同名的兩位下游會拒絕（不會送錯人）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_permission_prompt(m: State<'_, bridge::Manager>, terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: partner::id::PartnerId) -> Result<launch::term::PermissionPrompt, String> {
    let shown = live_partner::live_window_name(&m, &partner_id)?;
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_prompt(&terms, &shown)).await
}

/// 本人在本機畫面按了允許或拒絕；送之前全部重查，文字要和顯示的相同
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_permission_answer(m: State<'_, bridge::Manager>, terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: partner::id::PartnerId, hash: String, allow: bool) -> Result<(), String> {
    let shown = live_partner::live_window_name(&m, &partner_id)?;
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_answer(&terms, &shown, &hash, allow)).await
}

/// 本人在本機畫面按了框裡的某個選項（照原本的選項顯示）；送之前全部重查
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_permission_choose(m: State<'_, bridge::Manager>, terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: partner::id::PartnerId, hash: String, n: u32) -> Result<(), String> {
    let shown = live_partner::live_window_name(&m, &partner_id)?;
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_choose(&terms, &shown, &hash, n)).await
}

/// 目前自己開著的終端：編號、profile、程序編號、啟動時記下的建立時間。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_list(terms: State<'_, Arc<launch::term::LiveTerms>>) -> Vec<launch::term::TermListed> {
    terms.list()
}

/// 夥伴清單上的提醒：共用終端服務（mux）開著、而且使用者環境變數裡有看起來像金鑰的變數時回一句話，否則回空。只讀變數名字。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_env_notice() -> Option<String> {
    launch::term::mux_env_notice()
}

/// 結束自己開的終端。只收編號；後端用對照表裡的視窗核對建立時間後才結束。成功後編號失效。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_stop(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermStopReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    // 工作管理員停「卡在接回中」的夥伴視窗：帶了對話編號才走這條窄路，後端先把四個條件再驗一次（見 launch::stuck_resume），
    // 成立才呼叫既有的 stop_partner／stop_gui；其他一律照舊
    if let Some(sid) = req.resuming_sid.clone() {
        return launch::blocking_timeout(move || launch::stuck_resume::stop_real(&terms, &req.id, &sid)).await;
    }
    // 工作管理員停「視窗開著、在等你按確認」的視窗：帶了夥伴名才走這條窄路，同樣先把條件再驗一次（見 launch::awaiting）
    if let Some(name) = req.awaiting_name.clone() {
        return launch::blocking_timeout(move || launch::awaiting::stop_real(&terms, &req.id, &name)).await;
    }
    launch::blocking_timeout(move || terms.stop(&req.id)).await
}

/// 自己開的終端現在忙還是閒。只有 grok 有規則；判斷不了回 unknown，不猜。等人回答時是 waiting_user，並附上 prompt，不代答。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_status(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermStatusReq) -> Result<launch::term::TermStatus, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.status(&req.id)).await
}

/// 改自己開的終端分頁標題。只收編號與標題，長度與字元由後端檢查。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_rename(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermRenameReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.rename(&req.id, &req.title)).await
}

/// 使用者在 UI 提示框按了第 n 個選項後，前端才呼叫。這個命令本身證明不了有按確認。
/// UI 的提示框必須是唯一入口；後端其他路徑不得呼叫。只收編號、提示種類與選項編號。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_answer(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAnswerReq) -> Result<launch::term::TermAnswered, String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    let pt = req.prompt_text.clone();
    let opts = req.options.clone();
    term_remote::local_confirm_answer(relay.as_ref(), &terms, &data_dir, &req, &pt, &opts).await
}

/// #312 接點：使用者在本機按「確認送字」前先呼叫，建立手機遠端確認請求（與本機確認互斥，誰先誰算）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_remote_offer_send(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermSendReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::offer_send(relay.as_ref(), &terms, &data_dir, &req.id, &req.text, req.enter).await.map(|_| ())
}

/// 使用者在本機按「返回」、關掉送字框或換終端時呼叫：撤回該終端等手機確認的請求（#329）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_remote_withdraw(app: State<'_, App>, id: String) -> Result<(), String> {
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::withdraw(relay.as_ref(), &data_dir, &id).await;
    Ok(())
}

/// 畫面上出現 waiting_user 提示時呼叫一次，建立代答的遠端確認請求。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_remote_offer_answer(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAnswerReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::offer_answer(
        relay.as_ref(),
        &terms,
        &data_dir,
        &req.id,
        &req.prompt_kind,
        &req.prompt_text,
        &req.options,
    )
    .await
    .map(|_| ())
}

/// 本機進行中的遠端確認（給桌面 UI 顯示倒數；不含內容）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn term_remote_pending() -> Vec<term_remote::PendingView> {
    term_remote::pending_views()
}

/// 手機回答權限框（#853）的背景工作
#[cfg(all(desktop, feature = "gui"))]
pub(super) fn start_perm_remote_poller(
    app: tauri::AppHandle,
    relay: std::sync::Arc<Relay>,
    terms: std::sync::Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
    perm_wake: std::sync::Arc<tokio::sync::Notify>,
) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        let mut tracker = perm_remote::Tracker::default();
        // 掃描與建立／撤回維持每 TICK_SECS 一輪；領取手機決定（perm_req_take）有進行中的請求才發：
        // 保底每 TAKE_FALLBACK_SECS 一次，後台敲門鈴（perm_wake）就立刻發一次。叫醒只領取，不多跑掃描（寬限以輪計）
        // 注意：保底是在每 TICK_SECS（3 秒）一輪的 tick 上檢查，所以門鈴漏接時最壞約 12 秒（保底 10 秒，落在 3 秒一輪的下一個檢查點）才領到
        let tick_every = std::time::Duration::from_secs(perm_remote::TICK_SECS);
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + tick_every, tick_every);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_take = std::time::Instant::now();
        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if app.state::<auth::AuthState>().status().signed_in {
                        let take_due = perm_remote::should_take(true, last_take.elapsed().as_secs(), false);
                        if perm_remote::tick(relay.as_ref(), &terms, &data_dir, &mut tracker, take_due).await {
                            last_take = std::time::Instant::now();
                        }
                    }
                }
                _ = perm_wake.notified() => {
                    if app.state::<auth::AuthState>().status().signed_in && perm_remote::should_take(tracker.has_active(), last_take.elapsed().as_secs(), true) {
                        // 成功才更新 last_take（失敗就不把保底往後推；和上面一般輪的做法一致）
                        elog!("權限框：門鈴叫醒，立刻領取手機的決定");
                        if perm_remote::take_step(relay.as_ref(), &terms, &data_dir, &mut tracker).await {
                            last_take = std::time::Instant::now();
                        } else {
                            elog!("權限框：領取手機的決定失敗，等保底再試");
                        }
                    }
                }
            }
        }
    });
}

#[cfg(all(desktop, feature = "gui"))]
pub(super) fn start_term_remote_poller(
    app: tauri::AppHandle,
    relay: std::sync::Arc<Relay>,
    terms: std::sync::Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
    wake: std::sync::Arc<tokio::sync::Notify>,
) {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        loop {
            if app.state::<auth::AuthState>().status().signed_in {
                term_remote::poll_once(relay.as_ref(), terms.as_ref(), &data_dir).await;
                let _ = app.emit("term-req-update", term_remote::pending_views());
            }
            // 有待處理請求才 2 秒輪詢，閒置 60 秒；新請求註冊時立刻叫醒（#2161 3c）
            let gap = term_remote::next_poll_gap(term_remote::has_pending());
            tokio::select! {
                _ = tokio::time::sleep(gap) => {}
                _ = wake.notified() => {}
                _ = term_remote::new_req_notify().notified() => {}
            }
        }
    });
}

/// 可接手的 WezTerm 窗格（只列前景為已知 CLI 者；不在白名單的標示為未授權）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_adopt_candidates(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>) -> Result<Vec<launch::term::TermAdoptCandidate>, String> {
    let terms = terms.inner().clone();
    let data_dir = app.data_dir.clone();
    launch::blocking_timeout(move || launch::term::adopt_candidates_live(&terms, &data_dir)).await
}

/// 使用者在桌面按「接手」後呼叫。接手紀錄只存記憶體，ASN 重啟後清空。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_adopt(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAdoptReq) -> Result<launch::term::TermStarted, String> {
    let terms = terms.inner().clone();
    let data_dir = app.data_dir.clone();
    launch::blocking_timeout(move || launch::term::adopt_live(&terms, req, &data_dir)).await
}

/// 在本機桌面解鎖接手窗格的代答／代送（預設關；遠端指令不能呼叫這條）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_adopt_unlock(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAdoptUnlockReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.unlock_adopted(&req.id, req.allow_answer, req.allow_send)).await
}

/// 設定頁「移除」：從本機白名單拿掉一筆，回傳移除後的清單。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn launch_cwd_remove(app: State<'_, App>, cwd: String) -> Result<Vec<String>, String> {
    launch::launch_cwd_remove(app.data_dir.clone(), cwd).await
}
