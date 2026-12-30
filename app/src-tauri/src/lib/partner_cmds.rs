use super::*;

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_launch_local(app: State<'_, App>, req: launch::LocalLaunchReq) -> Result<Value, String> {
    launch::partner_launch_local(app.node.clone(), app.work_dir.clone(), app.data_dir.clone(), req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn launch_cwd_candidates(app: State<'_, App>) -> Result<Vec<String>, String> {
    launch::launch_cwd_candidates(app.data_dir.clone()).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn launch_cwd_browse(app: State<'_, App>, handle: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let start = identity::home_dir();
    let browse_handle = handle.clone();
    let picked = tokio::task::spawn_blocking(move || {
        let mut b = browse_handle.dialog().file().set_title("選擇工作資料夾");
        if start.is_dir() {
            b = b.set_directory(&start);
        }
        b.blocking_pick_folder().and_then(|f| f.into_path().ok())
    })
    .await
    .map_err(|e| format!("背景工作失敗：{e}"))?;
    match picked {
        Some(p) => {
            let picked = p.to_string_lossy().into_owned();
            let mut root_consented = false;
            if launch::launch_cwd_needs_root_consent(&app.data_dir, &picked) {
                if !crate::input_consent::ask_disk_root_ok(&handle, &picked).await {
                    return Ok(None);
                }
                root_consented = true;
            }
            Ok(Some(launch::launch_cwd_add(app.data_dir.clone(), picked, root_consented).await?))
        }
        None => Ok(None),
    }
}

/// 本機視窗的即時狀態（不經後台），給名單上「這台電腦」的夥伴蓋過後台的舊值：每次自己讀 Claude 的工作階段記錄與外掛狀態檔。
/// 只回名字、狀態、說明、上下文百分比；讀不到就回錯誤（前端照舊用後台的名單，不把讀失敗當成視窗都關了）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn local_windows() -> Result<Value, String> {
    let home = identity::home_dir();
    let list = tokio::task::spawn_blocking(move || {
        // 和橋監看同一支讀法；比 ASN 高權限（系統管理員身分開的）的視窗會標出來：名單上顯示「收不到信」
        let dirs = crate::claude_dirs::session_dirs();
        // 前端把「本機沒有」當成已關閉：有資料夾讀不開時回讀不到，改用後台名單（asn#3061）
        if !crate::claude_dirs::complete(&dirs) {
            return None;
        }
        bridge::roster::read_local_all(dirs, &home.join(".asn").join("status"), heartbeat::session_alive, &*launch::integrity::real_checker(), heartbeat::now_ms())
    })
    .await
    .map_err(|e| e.to_string())?;
    // 讀不到要明說（回錯誤）：前端把「本機沒有這個視窗」當成已關閉，不能把讀失敗當成空清單
    let list = list.ok_or_else(|| "讀不到本機視窗清單".to_string())?;
    Ok(Value::Array(list.iter().map(|w| serde_json::json!({ "name": w.name, "status": w.status, "detail": w.detail, "context_pct": w.context_pct, "elevated": w.elevated })).collect()))
}

/// 訊息裡單獨的「#編號」要連到哪個 GitHub 倉庫（#1776）：給夥伴代號，回「擁有者/倉庫」；讀不到就回 null（前端當普通文字）。
/// 代號問目錄那一位現在的程序，再到本機視窗清單找這個程序的工作資料夾（同名的別位不會混進來）；
/// 前端不能給路徑；只讀 .git 設定檔，不碰網路。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_repo(m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId) -> Result<Option<String>, String> {
    // 這一位不在了、橋沒在跑：沒有倉庫可連，前端當普通文字（不算錯誤）
    let Ok(pid) = live_partner::live_pid(&m, &partner_id) else { return Ok(None) };
    tokio::task::spawn_blocking(move || partner_repo::lookup_pid(pid)).await.map_err(|e| e.to_string())
}

/// 工作管理員（0.2.21）：這台電腦上 ASN 管的程式清單。只讀，不結束任何程序；「停止」走既有的關閉流程
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn task_manager_list(app: State<'_, App>, m: State<'_, bridge::Manager>, terms: State<'_, Arc<launch::term::LiveTerms>>) -> Result<Value, String> {
    let (work_dir, data_dir, node) = (app.work_dir.clone(), app.data_dir.clone(), app.node.clone());
    let asn_window = app.relay.as_ref().map(|r| r.window_name()).unwrap_or_default();
    let term_rows: Vec<launch::taskmgr::TermIn> = terms.list().into_iter().map(|t| launch::taskmgr::TermIn { id: t.id, profile: t.profile, pid: t.pid, started_ms: t.started_ms, cwd: t.cwd, adopted: t.adopted }).collect();
    // 對照表裡的夥伴視窗：只用來找「卡在接回中」的（判斷全在 taskmgr::build）
    let partners = terms.partner_rows();
    let mux_expected = terms.mux_expected();
    let mut out = tokio::task::spawn_blocking(move || launch::taskmgr::collect(&work_dir, &data_dir, &node, &asn_window, term_rows, partners, mux_expected)).await.map_err(|e| e.to_string())??;
    // Claude 視窗的列補上夥伴代號（照對話編號問目錄）：畫面上要代號的按鈕（交接）靠它，不拿名字找
    let directory = m.partner_directory();
    live_partner::add_partner_ids(&mut out, &|s| directory.as_ref().and_then(|d| d.by_session(s)));
    Ok(out)
}

/// 工作管理員的「重啟 ASN」（#1860 F）：走共用的重新啟動（#2204）。成功回 Ok（本頁隨後會斷線，ASN 回來後重新載入）；
/// 失敗回白話字串，原始錯誤已由 relaunch_and_exit 寫進 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn task_manager_restart_asn(app: State<'_, App>, handle: AppHandle) -> Result<(), String> {
    // 和重啟終端服務共用一個記號：互斥，也防連點（第二次直接回「正在重啟」，不會 spawn 第二個新程序）
    let Some(mark) = launch::mux_restart::Restarting::begin_asn() else { return Err(launch::mux_restart::BUSY_TEXT.to_string()) };
    let res = relaunch::relaunch_and_exit(&handle, &app.work_dir, "工作管理員重啟 ASN", relaunch::EXIT_DELAY).await;
    if res.is_ok() {
        // 成功：程序稍後會結束。記號先扣住，到結束為止都不讓別的重啟插進來；萬一一直沒結束，過了寬限就放掉
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(launch::mux_restart::ASN_EXIT_GRACE).await;
            drop(mark);
        });
    }
    // 失敗（ASN 繼續跑）：mark 隨函式結束放掉
    res
}

/// 工作管理員的「重啟終端服務」（#1860 F）：停、起新的、把重啟前的夥伴接回（原因「重啟」、不計冷卻）。
/// 接回很慢，所以起好新服務就回，接回在背景做。失敗回白話字串，原文寫 ui.log 與 mux.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn task_manager_restart_mux(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, confirmed: Option<bool>) -> Result<Option<String>, String> {
    let confirmed = confirmed.unwrap_or(false);
    let Some(mark) = launch::mux_restart::Restarting::begin() else { return Err(launch::mux_restart::BUSY_TEXT.to_string()) };
    let (work_dir, data_dir, terms) = (app.work_dir.clone(), app.data_dir.clone(), terms.inner().clone());
    let res = tokio::task::spawn_blocking(move || {
        let _mark = mark; // 做完（成功、失敗、當掉）一定放掉
        let (wd, dd) = (work_dir.clone(), data_dir);
        let down_dir = work_dir.clone();
        terms.restart_mux(
            confirmed,
            move |names| {
                if !launch::mux_watch::dispatch("asn-mux-restart-resume", move || launch::auto_resume::after_mux_restart(&wd, &dd, &names)) {
                    ui_log::log_info(&work_dir, "重啟終端服務後，接回夥伴的背景工作開不了");
                }
            },
            // 起不來、代理斷線：排通知給本人（走現有的接回結果通知）
            move |names| launch::mux_restart::notify_down(&down_dir, names, heartbeat::now_ms()),
        )
    })
    .await
    .map_err(|e| {
        ui_log::log_info(&app.work_dir, &format!("重啟終端服務的背景工作失敗：{e}"));
        launch::mux_restart::FAIL_TEXT.to_string()
    })?;
    // 終端服務沒有回應、數不出裡面的視窗：什麼都沒動，回確認框的字（Ok(Some)），畫面問過本人再帶 confirmed=true 呼叫
    if let Err(launch::mux_restart::RestartError::NeedConfirm(why)) = &res {
        ui_log::log_info(&app.work_dir, &format!("重啟終端服務還沒進行：核對時終端服務沒有回應（{why}），等本人確認"));
        return Ok(Some(launch::mux_restart::NEED_CONFIRM_TEXT.to_string()));
    }
    res.map(|()| None).map_err(|e| {
        match &e {
            launch::mux_restart::RestartError::NeedConfirm(_) => {}
            launch::mux_restart::RestartError::Failed(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務失敗：{why}")),
            launch::mux_restart::RestartError::Down(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有完成（舊的已停、新的起不來，代理斷線，名單已存）：{why}")),
            launch::mux_restart::RestartError::Unmanaged(n) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有進行：終端服務裡有 {n} 個視窗不在 ASN 的記錄上")),
            launch::mux_restart::RestartError::Busy(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有進行：核對時終端服務忙碌（{why}），不確定就不結束服務")),
            launch::mux_restart::RestartError::NoMux => {}
        }
        e.text().to_string()
    })
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn subagents_query(m: State<'_, bridge::Manager>, req: launch::SubagentsReq) -> Result<Value, String> {
    let req = req.addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    launch::subagents_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn tasks_query(m: State<'_, bridge::Manager>, req: launch::TasksReq) -> Result<Value, String> {
    let req = req.addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    launch::tasks_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn model_switch_query(m: State<'_, bridge::Manager>, req: launch::SwitchQueryReq) -> Result<Value, String> {
    let req = req.addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    let mut v = launch::model_switch_query(req).await?;
    if let (Some(ops), Some(sid), Some(pid)) = (m.partner_ops(), v.get("sessionId").and_then(Value::as_str).map(String::from), v.get("pid").and_then(Value::as_u64)) {
        if let Some(model) = ops.plugin_model(&sid, pid as u32) {
            v["viaPlugin"] = Value::Bool(true);
            if let Some(model) = model {
                v["model"] = Value::String(model);
            }
            v["effort"] = ops.plugin_effort(&sid, pid as u32).map_or(Value::Null, Value::String);
        }
    }
    Ok(v)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn model_switch_run(m: State<'_, bridge::Manager>, req: launch::SwitchRunReq) -> Result<Value, String> {
    let req = req.addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    let (model, effort) = (req.wanted_model().map(String::from), req.effort.clone());
    let ops = m.partner_ops();
    let guard = match ops.as_ref().map(|o| o.local_model_guard(&req.partner_id)).transpose() {
        Ok(g) => g,
        Err(busy) => return Ok(busy),
    };
    launch::model_switch_run(req, std::sync::Arc::new(move |t: &launch::SwitchTarget| {
        let _held = &guard;
        ops.as_ref().and_then(|o| o.switch_via_plugin(t, model.as_deref(), effort.as_deref()))
    })).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn claude_takeover_query(m: State<'_, bridge::Manager>, req: bridge::partner_ops::TakeoverLookReq) -> Result<Value, String> {
    let ops = m.partner_ops();
    tauri::async_runtime::spawn_blocking(move || bridge::partner_ops::takeover_look(ops, &req)).await.map_err(|e| {
        elog!("[接手] 查能不能接手時背景工作中斷：{e}");
        "查不到能不能接手，請稍後再試".to_string()
    })
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn claude_takeover_run(m: State<'_, bridge::Manager>, req: bridge::partner_ops::TakeoverReq) -> Result<Value, String> {
    let ops = m.partner_ops();
    tauri::async_runtime::spawn_blocking(move || bridge::partner_ops::takeover(ops, &req)).await.map_err(|e| {
        elog!("[接手] 背景工作中斷：{e}");
        "接手做到一半中斷了。請看那位夥伴還在不在；不在的話按「喚醒」接回".to_string()
    })
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_op_local(m: State<'_, bridge::Manager>, req: bridge::partner_ops::LocalOpReq) -> Result<Value, String> {
    let Some(ops) = m.partner_ops() else {
        return Err(crate::i18n::text("zh-Hant", "partner.local_room_down", &[]));
    };
    ops.local_op_start(req)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn partner_op_local_status(m: State<'_, bridge::Manager>, id: String) -> Result<Value, String> {
    let Some(ops) = m.partner_ops() else {
        return Err(crate::i18n::text("zh-Hant", "partner.local_room_down", &[]));
    };
    ops.local_op_status(&id)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn launch_prefs_get(app: State<'_, App>) -> Result<Value, String> {
    launch::launch_prefs_get(app.data_dir.clone()).await
}

/// 讓使用者自己開的 pi 也能跟 ASN 互通（#240 方案 A）：查狀態、安裝、移除。安裝與移除要使用者在畫面上同意才會被呼叫
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn pi_setup_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::status_real).await.map_err(|e| e.to_string())
}

/// 開新夥伴「經 pi」：pi 現在能列的模型（只含已設好憑證的提供者），以及各提供者有沒有登入（不讀憑證）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn pi_models(force: Option<bool>) -> Result<Vec<launch::pi_models::PiModel>, String> {
    let force = force == Some(true);
    tauri::async_runtime::spawn_blocking(move || launch::pi_models::models_real(force)).await.map_err(|e| e.to_string())
}

/// 本機各家 AI CLI 現在能選的型號（#2355 P2）。不帶 vendor＝四家；不帶 force＝只讀快取不等，帶 force＝真的重讀。
/// → `{ models: [{ vendor, status, code?, stale?, age_s?, models: [{ id, name }] }] }`（不含原因原文）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn agent_models(vendor: Option<String>, force: Option<bool>) -> Result<Value, String> {
    agent_tools::models::query::query(vendor.as_deref(), force == Some(true)).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn pi_providers(force: Option<bool>) -> Result<Value, String> {
    let force = force == Some(true);
    tauri::async_runtime::spawn_blocking(move || launch::pi_models::providers_real(force)).await.map_err(|e| e.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn pi_setup_install() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::install_real).await.map_err(|e| e.to_string())?
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn pi_setup_remove() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::remove_real).await.map_err(|e| e.to_string())?
}

/// 使用者在 UI 確認後才把文字送進自己開的終端。這個命令本身證明不了有按確認。
/// UI 的確認必須是唯一入口；後端其他路徑不得呼叫。只收編號、文字、是否換行。
/// 工作資料夾沒有授權記錄就拒絕，不送字。enter 為真時，文字送出後再另外送一次 Enter。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_send(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermSendReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::local_confirm_send(relay.as_ref(), &terms, &data_dir, &req).await
}

/// 讀自己開的終端。lines 對應 `--start-line=-lines`：從畫面頂端再往上（捲動紀錄）lines 行起，一直讀到畫面底部；超過上限會被拒絕。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_read(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermReadReq) -> Result<String, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.read(&req.id, req.lines)).await
}
