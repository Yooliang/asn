//! 看別台終端的埠實作與輪詢、遠端看畫面的入口命令。
use super::*;

/// 桌面端的外殼：Tauri 的執行緒、「正在被看」紅條、ui.log。畫面、打字、開關檢查在共用的 `live_port::LiveTPort`
#[cfg(all(desktop, feature = "gui"))]
pub(super) struct DesktopShell {
    app: AppHandle,
}

#[cfg(all(desktop, feature = "gui"))]
impl live_port::PortShell for DesktopShell {
    fn block_on<F: std::future::Future>(&self, f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }
    fn set_watching(&self, on: bool, id: &str, entry: live_port::Watch) {
        let views = self.app.state::<Arc<BeingViewed>>();
        {
            let mut open = views.open.lock().unwrap_or_else(|e| e.into_inner());
            if on {
                open.insert(id.to_string(), entry);
            } else {
                open.remove(id);
            }
        }
        views.publish(&self.app);
    }
    fn log(&self, line: &str) {
        // 寫到機器資料夾的 ui.log（和其他紀錄、設定頁「開啟記錄」同一份），不寫 data_dir（#961）
        let _ = ui_log::append(&self.app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(auth::now_ms() as i64))]);
    }
}

/// 桌面端接上共用輪詢主體（`view_poll`）的 Tauri 部分：紅條、ui.log、即時頻道網址、組 `LiveTPort`。判斷與流程都在 `view_poll`
#[cfg(all(desktop, feature = "gui"))]
struct DesktopPollHost {
    app: AppHandle,
    relay: Arc<Relay>,
    terms: Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
}

#[cfg(all(desktop, feature = "gui"))]
impl view_poll::ViewPollHost for DesktopPollHost {
    type Port = live_port::LiveTPort<DesktopShell>;
    fn log_line(&self, line: &str) {
        let _ = ui_log::append(&self.app.state::<App>().work_dir, &[line.to_string()]);
    }
    fn view_net_url(&self) -> Option<String> {
        self.app.state::<ViewNet>().0.clone()
    }
    fn who_label(&self, known: &device_id::KnownPeers, d_node: &str, dev_label: &str, from_pub: &str, tofu: device_id::Tofu) -> String {
        let asker = input_consent::who_of(known, d_node, dev_label, from_pub, tofu);
        input_consent::bar_label(&asker)
    }
    fn make_port(&self, a: view_poll::PortArgs) -> Self::Port {
        live_port::LiveTPort::new(DesktopShell { app: self.app.clone() }, self.relay.clone(), self.terms.clone(), self.data_dir.clone(), a)
    }
}

/// 別台要看這台：有人可以看這台才查。全部驗過才接受，否則拒絕。Hello 接上之前一律拒絕。
/// 輪詢主體在 `view_poll::run_view_poller`（不掛 gui，無視窗橋共用）；這裡只備好桌面端的接口、交給 Tauri 的執行緒跑。
/// 這台還不能被看（Linux：設備私鑰還沒有系統金鑰庫保護）就不查別台的觀看請求：判斷是 `device_id::can_be_viewed_here`
#[cfg(all(desktop, feature = "gui"))]
pub(super) fn start_view_poller(app: AppHandle, relay: Arc<Relay>, terms: Arc<launch::term::LiveTerms>, data_dir: std::path::PathBuf, me_node: String, wake: Arc<tokio::sync::Notify>) {
    let host = Arc::new(DesktopPollHost { app, relay: relay.clone(), terms, data_dir: data_dir.clone() });
    tauri::async_runtime::spawn(view_poll::run_view_poller(host, relay, data_dir, me_node, wake, view_poll::from_bool(device_id::can_be_viewed_here)));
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
    if let Some(why) = view_remote::remote_off(&app.data_dir) {
        return Err(why.into());
    }
    let machine = view_d::clean_machine(machine);
    // 看畫面或打字（0.2.10）。沒帶是看畫面；其他字一律不收
    // 打字同時只能一個：view_d 發起時占位（滿了就不發起），失敗會放掉
    let scope = view_d::parse_scope(scope.as_deref())?;
    let relay = relay_of(&app)?;
    let backend = LiveBackend { app: window.app_handle().clone(), relay: relay.clone(), data_dir: app.data_dir.clone() };
    let view_d::Begun { id, session: s, eph, topic, target } = view_d::begin(&backend, views.inner(), inputs.inner(), &app.node, to_node, partner, machine, scope, auth::now_ms()).await?;
    let (open, viewing) = (views.inner().clone(), id.clone());
    window.on_window_event(move |ev| {
        if let tauri::WindowEvent::Destroyed = ev { open.set(&viewing, view_remote::Want::Ended); }
    });
    start_remote_view(window.app_handle().clone(), window.label().to_string(), relay, app.data_dir.clone(), views.inner().clone(), inputs.inner().clone(), url, topic, s.clone(), eph, target);
    Ok(view_d::started_json(&id, s.expires_s, scope))
}

/// 本人在打字的畫面上打的字（0.2.10）：只有這個入口。字先過按鍵規則，編序號、加密，送到那台；那台確認之前會補送。
/// 視窗要在前景、要是開著的打字工作階段；太快、太多回錯（字沒有收，畫面要告訴本人）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn term_view_remote_input(window: tauri::WebviewWindow, inputs: State<'_, Arc<RemoteInputs>>, id: String, data: String, paste: Option<bool>) -> Result<(), String> {
    if !crate::window_front::window_in_front(&window) {
        return Err("視窗不在前景，不送".into());
    }
    view_d_input::send(inputs.inner(), &id, &data, paste.unwrap_or(false), auth::now_ms()).await
}

/// 進行中的打字（看的那台）：電腦與手機共用（view_d_input）
#[cfg(all(desktop, feature = "gui"))]
pub(super) type RemoteInputs = view_d_input::RemoteInputs;

/// 打字的補送：每 300 毫秒看一次，那台沒確認的再送；最舊的一幅 5 秒還沒確認就停下（不跳過缺的字），結束這次打字
#[cfg(all(desktop, feature = "gui"))]
pub(super) fn spawn_input_resend(views: Arc<view_remote::RemoteViews>, inputs: Arc<RemoteInputs>, id: String) {
    tauri::async_runtime::spawn(view_d_input::resend_loop(views, inputs, id));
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
