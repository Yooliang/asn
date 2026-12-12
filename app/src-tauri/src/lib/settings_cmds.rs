//! 設定、回報、語音與橋的各種開關命令。
use super::*;

/// 前端的狀態下拉與個人訊息：記在 Rust 端，由回報迴圈每 60 秒送出；改了就立刻回報一次
/// 「顯示正在聽的歌」開關（預設關）。關著不讀系統媒體、不送；開了才讀。回傳目前的歌（沒在聽＝空字串）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn set_now_playing(app: State<'_, App>, on: bool) -> Result<String, String> {
    let r = relay_of(&app)?;
    let changed = r.now_playing.set_enabled(on);
    let _ = app.now_wake.send(());
    if changed {
        r.presence_wake.notify_one();
    }
    Ok(r.now_playing.current())
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn set_presence(app: State<'_, App>, status: String, psm: String) -> Result<(), String> {
    relay_of(&app)?.set_presence(&status, &psm);
    Ok(())
}

/// 手機版：App 進前景／進背景（外殼與網頁告知）。狀態有變就立刻回報一次在線（#1281：推播只看前景）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn set_foreground(app: State<'_, App>, foreground: bool) -> Result<(), String> {
    let relay = relay_of(&app)?;
    relay.set_foreground(foreground);
    let dir = app.work_dir.clone();
    let reports = relay.reports_foreground();
    let reporter = report::global(relay, Arc::new(move |line| ui_log::log_info(&dir, line)));
    if report::follow_foreground(&reporter, reports, foreground) {
        crate::rt::spawn(async move { reporter.tick().await });
    }
    Ok(())
}

/// 後台改名成功後（電腦的 device_rename、手機的 android_known_rename 共用）：改的是這台自己，本機視窗名跟著換成後台那一份（#1803）。
/// 設備名稱只有一份（後台的 nodes.name），本機視窗名只是它的影子；沒有別的入口能改。
/// 回的 JSON 多帶 self_renamed（本機視窗名有換）與 window_name，畫面據此就地更新；視窗名規則擋下時只記 log（後台那份已經改好）
pub(crate) fn follow_self_rename(app: &App, relay: &Relay, node: &str, mut v: Value) -> Value {
    let Some(n) = v.get("name").and_then(Value::as_str).map(String::from) else { return v };
    match names::follow_device_rename(relay, &app.data_dir, &app.work_dir, node, &n, heartbeat::now_ms()) {
        Ok(Some(w)) => {
            v["self_renamed"] = Value::Bool(true);
            v["window_name"] = Value::String(w);
        }
        Ok(None) => {}
        Err(e) => {
            // 後台那份已經改好、本機視窗名被規則擋下（例如系統保留字）：寫進 log，並讓畫面看得到原因（window_rename_failed），不能靜默
            elog!("設備改名後本機視窗名沒換：{e}");
            v["window_rename_failed"] = Value::String(e);
        }
    }
    v
}

/// 啟動時把這台的視窗名和後台的設備名對齊一次（#1803，以後台為準；規則見 names::align_with_backend）。
/// 回 { state: "ok" | "adopted" | "failed" | "pushed" | "later", name?, reason? }：failed＝想換成後台的名字但本機規則擋下（reason 是給人看的原因）；adopted＝本機換成後台的名字（畫面要就地更新並說一句話）；
/// pushed＝後台名字不能用，用本機本人取過的名字送了一次改名；later＝要送但沒登入簽章或送不出去，下次啟動再試。失敗不影響其他功能
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn device_name_align(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let list = r.list().await?;
    let backend = list
        .get("members")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(r.node.as_str())))
        .and_then(|m| m.get("name").and_then(Value::as_str).map(String::from));
    let Some(backend) = backend else { return Ok(serde_json::json!({ "state": "ok" })) };   // 名單裡還沒有這台：不動
    let custom = read_settings_name(&app.data_dir).is_some();
    let ok = device_id::display_name_ok(&backend);
    match names::align_with_backend(&r.window_name(), custom, &backend, ok) {
        names::Align::Keep => Ok(serde_json::json!({ "state": "ok" })),
        names::Align::UseBackend(n) => match names::rename(r.as_ref(), &app.data_dir, &app.work_dir, &n, heartbeat::now_ms()) {
            Ok(w) => Ok(serde_json::json!({ "state": "adopted", "name": w })),
            Err(e) => {
                // 本機視窗名被規則擋下、換不成後台的名字：回 failed 與原因，畫面要說出來（不能靜默）
                elog!("對齊後台設備名沒成功：{e}");
                Ok(serde_json::json!({ "state": "failed", "name": n, "reason": e }))
            }
        },
        names::Align::PushLocal(n) => {
            let token = account::signing_token(&auth).await;
            match r.device_rename(&r.node, &n, token.as_deref()).await {
                Ok(_) => Ok(serde_json::json!({ "state": "pushed" })),
                Err(e) => {
                    elog!("用本機名字補送設備改名沒成功：{e}");
                    Ok(serde_json::json!({ "state": "later" }))
                }
            }
        }
    }
}

// 存檔讀寫在背景執行緒跑，不佔畫面那條執行緒（todo-next-191）。存檔名稱白名單、8,000,000 位元組上限、每個檔一把鎖、
// 原子寫入與壞檔處理都在共用設定層（settings::raw，#2162 ⑥）；同一個存檔「後送的後落地」靠前端 store().save 一支寫完才送下一支。
#[cfg(feature = "gui")]
#[tauri::command(async)]
pub(super) fn store_load(app: State<'_, App>, name: String) -> Result<Option<String>, String> {
    Ok(settings::load_text(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?))
}

#[cfg(feature = "gui")]
#[tauri::command(async)]
pub(super) fn store_save(app: State<'_, App>, name: String, text: String) -> Result<(), String> {
    settings::save_text(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?, &text)
}

/// 欄位級合併：對頂層欄位逐一覆蓋，`null` 刪該欄，其餘保留（前端出口在 #2162 ⑦）
#[cfg(feature = "gui")]
#[tauri::command(async)]
pub(super) fn settings_patch(app: State<'_, App>, name: String, patch: serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    settings::patch_json(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?, patch)
}

/// 回報匯流排（#2161）的統一送出口：去重、保活、節流、退避都在 report.rs；錯誤文字固定白話，不含 payload。
/// 這個指令會等送出完成（最久約 20 秒），呼叫端不要 await，用 fire-and-forget
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn report_send(app: State<'_, App>, kind: String, data: serde_json::Value) -> Result<(), String> {
    let relay = relay_of(&app).map_err(|_| report::not_ready())?;
    let dir = app.work_dir.clone();
    report::global(relay, Arc::new(move |line| ui_log::log_info(&dir, line))).report(&kind, data).await
}

/// 讀別台的回報：kind 與節點數量先在這裡預檢（與後台規則一致）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn report_get(app: State<'_, App>, kind: String, nodes: Vec<String>) -> Result<serde_json::Value, String> {
    let relay = relay_of(&app).map_err(|_| report::not_ready())?;
    let dir = app.work_dir.clone();
    report::global(relay, Arc::new(move |line| ui_log::log_info(&dir, line))).get(&kind, &nodes).await
}

/// 語音設定（念出訊息的聲音與自動念、語音輸入的語言與模型）；存在資料夾的 voice.json
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn voice_cfg_get(app: State<'_, App>) -> voicecfg::VoiceCfg {
    voicecfg::load(&app.data_dir)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn voice_cfg_set(app: State<'_, App>, cfg: voicecfg::VoiceCfg) -> Result<(), String> {
    voicecfg::save(&app.data_dir, &cfg)
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn quit_app(app: AppHandle) {
    #[cfg(desktop)] // 自動接回只有電腦版有；launch 模組手機版沒編進去
    launch::auto_resume::note_user_quit(&app.state::<App>().work_dir);
    #[cfg(desktop)] // 同上：只有電腦版有 launch
    {
        // 監看狀態檔：先封存共用紀錄再刪檔，進行中那一輪的寫入不會把它寫回來（#2578 P1a-2）
        let ledger = app.try_state::<Arc<launch::term::LiveTerms>>().map(|t| t.watch_ledger());
        launch::mux_watch::note_user_quit(&app.state::<App>().work_dir, ledger.as_deref());
    }
    cleanup(&app);
    app.exit(0);
}

/// 命令列（asn-cli）的完整路徑與寄信範例（設定頁「寄信指令」用）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn cli_info() -> serde_json::Value {
    cli::info()
}

/// 內建收發室橋的狀態（設定頁用）。預設關閉
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_status(m: State<'_, bridge::Manager>) -> bridge::Status {
    m.status()
}

/// 打開／關閉「讓 ASN 負責這台的收發室」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_enabled(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_enabled(on)
}

/// 打開／關閉「允許我的其他設備替這台開新視窗」（預設關）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_remote_launch(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_remote_launch(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_term_server(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    // 只存檔：啟動時讀一次，改了要重開 ASN 才生效；已開著的夥伴不受影響（#868）
    m.set_term_server(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_retry_term_fetch(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 設定頁的「重試」：在背景重新取得終端程式，不碰執行中的終端服務
    m.retry_term_fetch()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_retry_roster(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「名單傳不上去」的「重試」：要求橋馬上重傳一次名單（#2504）
    m.retry_roster()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_retry_sys_alert(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「系統告警寄不出去」的「重試」：要求橋馬上把寄不出去的告警再寄一次（#2440）
    m.retry_sys_alert()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_retry_partner_sync(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「夥伴資料同步不上」的「重試」：要求橋馬上再同步一次夥伴資料（#2559）
    m.retry_partner_sync()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_remove_keyless(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「舊的內建通道夥伴要重新建立」的「移除全部舊筆」：要求橋整批移除名冊裡缺固定編號的舊筆（#2479）
    m.remove_keyless()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn bridge_fill_keyless(m: State<'_, bridge::Manager>) -> Result<usize, String> {
    // 使用者確認後：替寫在設定檔、缺固定編號的夥伴補編號並讓它們回到名單（#2702）。回補了幾位；失敗回白話原因
    m.fill_keyless().await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_auto_resume(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_auto_resume(on)
}

/// 打開／關閉「壓縮 N 次自動交接」並設定次數（#1852，這台自己的設定）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_compact_handoff(m: State<'_, bridge::Manager>, on: bool, n: u32) -> Result<bridge::Status, String> {
    m.set_compact_handoff(on, n)
}

/// 工作管理員的「交接」鈕（#1852）：畫面帶夥伴代號，入口問目錄那一位現在的對話編號並記下（同名的別位不受影響），
/// 下一輪由內建收發室驗證後照現有的換班接手流程做（不查額度）。找不到這一位回白話錯誤。
/// 等巡檢答覆才回：`true`＝那位正在處理另一個操作，這次沒有交接（#2990）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn compact_handoff_request(m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId) -> Result<bool, String> {
    let session = live_partner::live_session(&m, &partner_id)?;
    let answer = bridge::compact::request_manual(&session);
    bridge::compact::manual_outcome(&session.to_string(), answer, bridge::compact::MANUAL_WAIT).await
}

/// 打開／關閉「權限框傳到其他設備」（#853）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_perm_phone(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    let s = m.set_perm_phone(on)?;
    perm_remote::set_user_off(!on);
    Ok(s)
}

/// 打開／關閉「允許移動設備查看終端」（預設開）。關掉後手機不能看這台
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_mobile_view(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_mobile_view(on)
}

/// 打開／關閉「允許遠端在這台打字」（預設開，#1745）。關掉後別台不能在這台打字；看畫面不受影響
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_remote_input(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_remote_input(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_screen_watch(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    let s = m.set_screen_watch(on)?;
    launch::term::screen_watch_set_user_off(!on);
    Ok(s)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn bridge_set_unaddressed_to(m: State<'_, bridge::Manager>, name: String) -> Result<bridge::Status, String> {
    m.set_unaddressed_to(&name)
}

/// 「改由 ASN 負責」：停掉舊版收發室橋（要使用者確認、要設定開關放行）再啟動內建橋
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn bridge_takeover(m: State<'_, bridge::Manager>, confirmed: bool) -> Result<bridge::Status, String> {
    m.takeover(confirmed).await
}
