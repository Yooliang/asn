//! 開新夥伴：本機啟動、遠端 launch API（全 Rust，不呼叫 Node）。

/// 產生 `fn host()`：畫面那一層交進來的自帶終端服務（`super::term` 的 `$getter`），轉成介面 `$iface`；沒有內建終端的建置（見 build.rs 的 term_host）、測試一律沒有（None）。
/// pi_term（經 pi 開）與 win_term（開窗點）各用自己的介面與取得函式，開窗前的判斷與退路都在各自那支檔
macro_rules! term_host_fn {
    ($iface:ident, $getter:ident) => {
        fn host() -> Option<std::sync::Arc<dyn $iface>> {
            #[cfg(all(desktop, term_host, not(test)))]
            {
                super::term::$getter()
            }
            #[cfg(not(all(desktop, term_host, not(test))))]
            {
                None
            }
        }
    };
}

pub(crate) mod config;
/// 終端服務的通用語意（trait 與小型別），不掛 desktop 也不掛 gui（#2863）
pub(crate) mod term_port;
pub(crate) mod console;
pub(crate) mod console_resolve;
pub(crate) mod cwds;
pub(crate) mod local;
pub(crate) mod pretrust;
pub(crate) mod pi;
pub(crate) mod pi_models;
pub(crate) mod pi_term;
pub(crate) mod pi_setup;
pub(crate) mod prefs;
pub(crate) mod profiles;
pub(crate) mod remote_control;
pub(crate) mod claude_screen;
#[cfg_attr(not(all(term_host, not(test))), allow(dead_code))]
pub(crate) mod auto_continue;
#[cfg(test)]
mod auto_continue_tests;
pub(crate) mod screen_catalog;
pub(crate) mod perm_risk;
#[cfg(desktop)]
pub(crate) mod screen_watch;
pub(crate) mod resume;
pub(crate) mod resume_name;
pub(crate) mod codex_open;
pub(crate) mod opening;
pub(crate) mod live_process;
pub(crate) mod integrity;
#[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]
pub(crate) mod stuck_resume;
pub(crate) mod stuck_notice;
/// 保底：畫面停在「Do you want to proceed?」加編號選項超過 5 分鐘（#2256）
#[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]
pub(crate) mod stuck_prompt;
#[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]
pub(crate) mod awaiting;
pub(crate) mod window_launch;
pub mod auto_resume;
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) mod exit_class;
pub mod mux_watch;
#[cfg(desktop)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub mod watch_ledger;
pub mod mux_heartbeat;
pub mod mux_round;
#[cfg(all(term_host, not(test)))]
pub use auto_resume::{boot_ms, probe_window};
mod subagents;
pub(crate) mod tasks;
pub(crate) mod switch;
pub(crate) mod old_window;
#[cfg(desktop)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) mod taskmgr;
pub(crate) mod win_term;
#[cfg(desktop)]
#[allow(dead_code)]
pub(crate) mod wezterm;
#[cfg(desktop)]
#[allow(dead_code)] // 呼叫點只在視窗版的 term::live，無畫面版編進來但不用
pub(crate) mod wezterm_fetch;
#[cfg(desktop)]
pub(crate) mod proc_tree;
/// 子程序輸出的收集：結束後最多再等一下管線，不被孫程序握著的管線卡住（#3232）
pub(crate) mod child_pipes;
#[cfg(test)]
mod child_pipes_tests;
#[cfg(desktop)]
pub(crate) mod cli_gate;
#[cfg(desktop)]
#[allow(dead_code)] // B2a 只放生命週期，呼叫點在 B2b 接上
pub(crate) mod mux;
#[cfg(desktop)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) mod mux_restart;
#[cfg(desktop)]
mod term_adopt;
#[cfg(desktop)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) mod term_view;
#[cfg(desktop)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) mod term;

use crate::relay::Relay;
use prefs::launch_prefs_get_sync;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

pub(crate) const IPC_TIMEOUT: Duration = Duration::from_secs(60);

pub(crate) async fn blocking_timeout<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::time::timeout(IPC_TIMEOUT, tokio::task::spawn_blocking(f))
        .await
        .map_err(|_| "操作逾時".to_string())?
        .map_err(|e| format!("背景工作失敗：{e}"))?
}

#[derive(Serialize, Deserialize)]
pub struct LocalLaunchReq {
    pub profile: String,
    pub name: String,
    pub cwd: String,
    #[serde(default)]
    pub display: String,
    /// 舊畫面送的「全新開始」：開新夥伴一律算新夥伴、不依名字接舊對話，所以這個欄位現在不影響結果（保留欄位免得舊畫面的請求解不開）
    #[serde(default)]
    pub fresh: bool,
    /// 第一句話（目前只有 pi 用：當成開場訊息帶進啟動參數）
    #[serde(default)]
    pub first_message: String,
    /// 經 pi 開時指定提供者與模型（兩個要一起給；只有 profile 是 pi 才收，其他 profile 給了就報錯，不悄悄忽略）
    #[serde(default)]
    pub pi_provider: String,
    #[serde(default)]
    pub pi_model: String,
    /// 開新夥伴選的型號（#539 之四，空＝不指定）：Claude 視窗帶 `--model`，內建通道啟動成功後記進 acp-model-choices.json；其他廠牌給了就報錯
    #[serde(default)]
    pub model: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct PartnerConsoleReq {
    pub engine: String,
    /// ASN 用的名字。畫面帶了夥伴代號的請求只拿它顯示、寫記錄
    pub name: String,
    /// 畫面指的是哪一位夥伴（#2479）：入口照它到目錄找那一位現在的程序
    #[serde(default)]
    pub partner_id: Option<crate::partner::id::PartnerId>,
    /// 剛開的新夥伴、名單上還沒有代號：照開窗時打的名字找
    #[serde(default)]
    pub launching: bool,
    #[serde(default)]
    pub visible: Option<bool>,
    /// 名單條目種類（kind）；「process」＝程序掃描列出的本機程式
    #[serde(default)]
    pub kind: Option<String>,
    /// 名單條目明確帶的 pid（選填；一定會再比對本機掃描結果才採用）
    #[serde(default)]
    pub pid: Option<u32>,
    /// 入口照代號認出的程序，或找不到的原因（見 console 的 `addressed`）；`None`＝這個請求照名字或程序編號找。不從前端收
    #[serde(skip)]
    pub window: Option<Result<u32, String>>,
}

pub async fn partner_launch_local(node: String, work_dir: PathBuf, data_dir: PathBuf, req: LocalLaunchReq) -> Result<Value, String> {
    blocking_timeout(move || local::partner_launch_local(&node, &work_dir, &data_dir, req)).await
}

/// 工作資料夾下拉的候選（白名單＋自動建議，最多 15 筆）。
pub async fn launch_cwd_candidates(data_dir: PathBuf) -> Result<Vec<String>, String> {
    blocking_timeout(move || {
        let allow = config::load_launch_config().map(|c| c.cwd_allow).unwrap_or_default();
        Ok(cwds::candidates(&crate::identity::home_dir(), &data_dir, &allow))
    })
    .await
}

/// 「瀏覽…」選好的資料夾：經 [`cwds::validate_cwd`] 驗證（存在、是資料夾、不超過上限）後寫進本機白名單；回傳正規化後的路徑。
/// 已經在清單裡的不算錯（開新夥伴對話框挑到舊資料夾照樣選得到）。
pub async fn launch_cwd_add(data_dir: PathBuf, cwd: String) -> Result<String, String> {
    blocking_timeout(move || match cwds::add_validated(&data_dir, &cwd) {
        Ok(p) => Ok(p),
        Err(cwds::CwdReject::Duplicate(p)) => Ok(p),
        Err(e) => {
            elog!("[launch] 加入工作資料夾被拒：{e:?}");
            Err(e.text())
        }
    })
    .await
}

/// 設定頁「移除」：依路徑從本機白名單拿掉一筆，回傳移除後的清單。
pub async fn launch_cwd_remove(data_dir: PathBuf, cwd: String) -> Result<Vec<String>, String> {
    blocking_timeout(move || {
        cwds::remove_from_prefs_allow(&data_dir, &cwd).inspect_err(|e| elog!("[launch] 移除工作資料夾失敗：{cwd}：{e}"))
    })
    .await
}

pub async fn partner_console_query(req: PartnerConsoleReq) -> Result<Value, String> {
    blocking_timeout(move || console::partner_console_query(req)).await
}

pub use subagents::SubagentsReq;
pub use tasks::TasksReq;
pub use switch::{SwitchQueryReq, SwitchRunReq};
pub(crate) use switch::Target as SwitchTarget;

pub async fn subagents_query(req: SubagentsReq) -> Result<Value, String> {
    blocking_timeout(move || subagents::subagents_query(req)).await
}

/// 這個 Claude 視窗正在跑哪些背景工作（只讀外掛寫的狀態檔，#539 之三）
pub async fn tasks_query(req: TasksReq) -> Result<Value, String> {
    blocking_timeout(move || tasks::tasks_query(req)).await
}

/// 讀這個夥伴 Claude 視窗的目前模型與是否閒置（只讀檔與讀程序命令列，不啟動子程序）
pub async fn model_switch_query(req: SwitchQueryReq) -> Result<Value, String> {
    blocking_timeout(move || switch::model_switch_query(req)).await
}

pub(crate) const MODEL_SWITCH_OUTER_SECS: u64 = 210;

pub async fn model_switch_run(req: SwitchRunReq, plugin: std::sync::Arc<switch::PluginSwitch>) -> Result<Value, String> {
    tokio::time::timeout(Duration::from_secs(MODEL_SWITCH_OUTER_SECS), tokio::task::spawn_blocking(move || switch::model_switch_run(req, plugin.as_ref())))
        .await
        .map_err(|_| "操作逾時".to_string())?
        .map_err(|e| format!("背景工作失敗：{e}"))?
}

pub async fn partner_console_set(req: PartnerConsoleReq) -> Result<Value, String> {
    blocking_timeout(move || console::partner_console_set(req)).await
}

/// 給設定頁讀：沒存過每小時上限時填上實際生效的那個值（launcher.json 寫的或 6），畫面跟真正擋的同一個來源（#1548）
pub async fn launch_prefs_get(data_dir: PathBuf) -> Result<Value, String> {
    blocking_timeout(move || {
        let prefs = launch_prefs_get_sync(&data_dir)?;
        Ok(with_effective_max(prefs, config::file_max_per_hour(&config::launcher_config_path())))
    })
    .await
}

/// 給畫面顯示的「目前生效值」另外放在 maxPerHourEffective（不碰存檔裡的任何欄位、不寫回檔案）
pub fn with_effective_max(prefs: Value, file: Option<u32>) -> Value {
    let mut p = if prefs.is_object() { prefs } else { serde_json::json!({}) };
    p["maxPerHourEffective"] = serde_json::json!(config::effective_max_per_hour(&p, file));
    p
}

pub async fn launch_prefs_set(data_dir: PathBuf, prefs: Value) -> Result<(), String> {
    blocking_timeout(move || launch_prefs_set_checked(&data_dir, prefs)).await
}

/// 設定頁整份存檔：只驗「新加入」的工作資料夾（舊存檔裡的原樣保留，含已不存在的），不合格整份拒絕；詳見 [`cwds::check_prefs_write`]。
pub fn launch_prefs_set_checked(data_dir: &std::path::Path, prefs: Value) -> Result<(), String> {
    prefs::check_prefs_shape(&prefs)?;
    // 檢查與存檔在同一把鎖裡：檢查看到的「目前存檔」就是被取代的那一份
    prefs::launch_prefs_try_update(data_dir, |current| {
        cwds::check_prefs_write(current, &prefs).inspect_err(|e| elog!("[launch] 啟動設定存檔被拒：{e}"))?;
        *current = prefs;
        Ok::<(), String>(())
    })?
}

/// 遠端開新夥伴。有登入就帶本人簽章（成員角色的電腦不帶，後台回 403 forbidden；跟 [`relay_launchers`] 一樣），沒登入照舊不帶。
/// 錯誤一律換成白話（[`launch_error_text`]），畫面不會看到動作名與 HTTP 字樣；原文（只有動作名、狀態碼、後台的錯誤代碼，不含金鑰與內文）先交給 `log` 留底，
/// 不然下次遇到不認得的錯誤，畫面只剩一句「沒成功」，也沒有任何地方能查
pub async fn relay_launch(relay: &Relay, body: Value, token: Option<&str>, log: &(dyn Fn(String) + Sync)) -> Result<Value, String> {
    let signed = token.is_some_and(|t| !t.is_empty());
    relay.api_signed("launch", Some(body), token).await.map_err(|e| {
        log(format!("開新夥伴失敗：{e}（{}）", if signed { "有帶本人簽章" } else { "沒登入，沒帶簽章" }));
        launch_error_text(&e, signed)
    })
}

/// 後台回的開窗錯誤（「launch HTTP 403 forbidden」這種）→ 給人看的話：講發生什麼事、要怎麼做。
/// 錯誤代碼對照 supabase/functions/_shared/launch.ts 的 ERROR_TEXT；不認得的代碼與狀態碼走最後一句，不把原字串秀出來
/// `signed`＝這次有沒有帶本人簽章：沒登入又被擋（forbidden），要請他先登入，不是「兩台不同帳號」
pub fn launch_error_text(e: &str, signed: bool) -> String {
    if crate::err_code::is_connect_failed(e) || e.contains(crate::err_code::READ_BROKEN) {
        return "連不上收發室，請確認網路後再試一次".into();
    }
    let code = e.split("HTTP").nth(1).map(|r| r.trim().splitn(2, ' ').nth(1).unwrap_or("").trim()).unwrap_or("");
    let status = e.split("HTTP").nth(1).map(|r| r.trim().split(' ').next().unwrap_or("")).unwrap_or("");
    match code {
        "forbidden" if !signed => "這台還沒登入帳號，請先登入後再試（要替別台開夥伴得先登入）",
        "forbidden" => "這台沒有權限替那台開夥伴，請確認兩台登入同一個帳號",
        "not_found" => "找不到那台電腦，它可能離線太久或已被移除",
        "no_launcher" => "那台電腦還沒開放遠端開新夥伴，請到那台的設定打開「允許我的其他設備替這台開新夥伴」",
        "bad_name" => concat!("夥伴名稱只能用英數、連字號與中文，1～", crate::names::partner_name_max!(), " 字，不能以連字號開頭"),
        "bad_profile" => "那台電腦沒有這個啟動設定，請換一個模型",
        "bad_cwd" => "工作資料夾不在那台電腦允許的清單裡，請換一個資料夾",
        "bad_first_message" => "第一句話太長了，最多 4000 字",
        "bad_pi_model" => "經 pi 的提供者和模型要一起選，請重新選一次",
        "bad_model" => "型號格式不對，或不能和 pi 的提供者、模型一起指定，請重新選一次",
        "model_unsupported" => "那台電腦的 ASN 版本還不支援指定型號，請先更新那台電腦的 ASN",
        "name_taken" => "那台電腦已經有同名的夥伴（或剛開過），請換個名字",
        "rate_limited" => "那台電腦這個小時開太多視窗了，請稍後再試",
        "bad_request" => crate::relay::BAD_REQUEST_TEXT,
        "internal" => "收發室發生錯誤，請稍後再試",
        _ if status == "401" => "登入過期了，請重新登入後再試",
        _ => "開新夥伴沒成功，請稍後再試",
    }
    .into()
}

pub async fn relay_launchers(relay: &Relay, ids: Option<Vec<String>>, token: Option<&str>) -> Result<Value, String> {
    let body = ids.map(|v| json!({ "ids": v }));
    relay.api_signed("launchers", body, token).await
}

pub async fn relay_launch_cancel(relay: &Relay, id: &str, token: Option<&str>, log: &(dyn Fn(String) + Sync)) -> Result<Value, String> {
    let signed = token.is_some_and(|t| !t.is_empty());
    let body = crate::relay::build_launch_cancel_body(id)?;
    relay.api_signed("launch_cancel", Some(body), token).await.map_err(|e| {
        log(format!("取消開窗失敗：{e}（{}）", if signed { "有帶本人簽章" } else { "沒登入，沒帶簽章" }));
        launch_cancel_error_text(&e, signed)
    })
}

pub fn launch_cancel_error_text(e: &str, signed: bool) -> String {
    if crate::err_code::is_connect_failed(e) || e.contains(crate::err_code::READ_BROKEN) {
        return "連不上收發室，請確認網路後再試一次".into();
    }
    let code = e.split("HTTP").nth(1).map(|r| r.trim().splitn(2, ' ').nth(1).unwrap_or("").trim()).unwrap_or("");
    let status = e.split("HTTP").nth(1).map(|r| r.trim().split(' ').next().unwrap_or("")).unwrap_or("");
    match code {
        "forbidden" if !signed => "這台還沒登入帳號，請先登入後再試（要取消別台的開窗得先登入）",
        "forbidden" => "這台沒有權限取消那次開窗，請確認兩台登入同一個帳號",
        "not_found" => "找不到這次開窗的紀錄，可能已經處理完了，請看名單確認",
        "rate_limited" => "這台設備這個小時取消太多次了，請稍後再試",
        "bad_request" => crate::relay::BAD_REQUEST_TEXT,
        "internal" => "收發室發生錯誤，請稍後再試",
        _ if status == "401" => "登入過期了，請重新登入後再試",
        _ => "取消沒送出，請稍後再試",
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::{launch_cancel_error_text, launch_error_text};
    use super::config::{canonical_launch_cwd, valid_partner_name};
    use super::with_effective_max;
    use serde_json::json;

    #[test]
    fn 開窗錯誤_全部換成白話_沒有動作名也沒有狀態碼字樣() {
        let all = [
            ("launch HTTP 403 forbidden", "這台沒有權限替那台開夥伴，請確認兩台登入同一個帳號"),
            ("launch HTTP 404 not_found", "找不到那台電腦，它可能離線太久或已被移除"),
            ("launch HTTP 409 no_launcher", "那台電腦還沒開放遠端開新夥伴，請到那台的設定打開「允許我的其他設備替這台開新夥伴」"),
            ("launch HTTP 400 bad_name", "夥伴名稱只能用英數、連字號與中文，1～60 字，不能以連字號開頭"),
            ("launch HTTP 400 bad_profile", "那台電腦沒有這個啟動設定，請換一個模型"),
            ("launch HTTP 400 bad_cwd", "工作資料夾不在那台電腦允許的清單裡，請換一個資料夾"),
            ("launch HTTP 400 bad_first_message", "第一句話太長了，最多 4000 字"),
            ("launch HTTP 400 bad_pi_model", "經 pi 的提供者和模型要一起選，請重新選一次"),
            ("launch HTTP 400 bad_model", "型號格式不對，或不能和 pi 的提供者、模型一起指定，請重新選一次"),
            ("launch HTTP 400 model_unsupported", "那台電腦的 ASN 版本還不支援指定型號，請先更新那台電腦的 ASN"),
            ("launch HTTP 409 name_taken","那台電腦已經有同名的夥伴（或剛開過），請換個名字"),
            ("launch HTTP 429 rate_limited", "那台電腦這個小時開太多視窗了，請稍後再試"),
            ("launch HTTP 400 bad_request", crate::relay::BAD_REQUEST_TEXT),
            ("launch HTTP 500 internal", "收發室發生錯誤，請稍後再試"),
            ("launch HTTP 401", "登入過期了，請重新登入後再試"),
            ("launch HTTP 502", "開新夥伴沒成功，請稍後再試"),
            ("launch HTTP 400 something_new", "開新夥伴沒成功，請稍後再試"),
            ("launch 連線失敗：timeout", "連不上收發室，請確認網路後再試一次"),
        ];
        for (raw, want) in all {
            let got = launch_error_text(raw, true);
            assert_eq!(got, want, "{raw}");
            assert!(!got.contains("HTTP") && !got.contains("launch") && !got.contains("forbidden"), "{raw} → {got}");
        }
    }

    #[test]
    fn 開窗錯誤_沒登入被擋_請他先登入_不說是帳號不同() {
        let t = launch_error_text("launch HTTP 403 forbidden", false);
        assert_eq!(t, "這台還沒登入帳號，請先登入後再試（要替別台開夥伴得先登入）");
        assert!(!t.contains("HTTP") && !t.contains("forbidden"));
        // 沒登入但是別的錯誤：照原本的白話
        assert_eq!(launch_error_text("launch HTTP 429 rate_limited", false), launch_error_text("launch HTTP 429 rate_limited", true));
    }

    #[test]
    fn _3891_取消開窗錯誤_全部換成白話() {
        let all = [
            ("launch_cancel HTTP 403 forbidden", true, "這台沒有權限取消那次開窗，請確認兩台登入同一個帳號"),
            ("launch_cancel HTTP 403 forbidden", false, "這台還沒登入帳號，請先登入後再試（要取消別台的開窗得先登入）"),
            ("launch_cancel HTTP 404 not_found", true, "找不到這次開窗的紀錄，可能已經處理完了，請看名單確認"),
            ("launch_cancel HTTP 429 rate_limited", true, "這台設備這個小時取消太多次了，請稍後再試"),
            ("launch_cancel HTTP 500 internal", true, "收發室發生錯誤，請稍後再試"),
            ("launch_cancel HTTP 401", true, "登入過期了，請重新登入後再試"),
            ("launch_cancel HTTP 502", true, "取消沒送出，請稍後再試"),
        ];
        for (raw, signed, want) in all {
            let got = launch_cancel_error_text(raw, signed);
            assert_eq!(got, want, "{raw}");
            assert!(!got.contains("HTTP") && !got.contains("launch_cancel"), "{raw} → {got}");
        }
    }

    #[test]
    fn 設定頁讀到的上限跟實際擋的同一個來源() {
        assert_eq!(with_effective_max(json!({ "cwdAllow": ["D:\\w"] }), Some(3)), json!({ "cwdAllow": ["D:\\w"], "maxPerHourEffective": 3 }));
        assert_eq!(with_effective_max(json!({}), None), json!({ "maxPerHourEffective": 6 }));
        assert_eq!(with_effective_max(serde_json::Value::Null, None), json!({ "maxPerHourEffective": 6 }));
        // 舊程式寫的 maxPerHour:6 不算：生效值是 launcher.json 的 10，舊欄位原樣留著（前端不再讀它）
        assert_eq!(with_effective_max(json!({ "maxPerHour": 6 }), Some(10)), json!({ "maxPerHour": 6, "maxPerHourEffective": 10 }));
        // 設定頁改過：生效值就是它
        assert_eq!(with_effective_max(json!({ "maxPerHourSet": 2 }), Some(9)), json!({ "maxPerHourSet": 2, "maxPerHourEffective": 2 }));
    }

    #[test]
    fn 夥伴名字格式() {
        assert!(valid_partner_name("Gemini-2"));
        assert!(!valid_partner_name("-bad"));
        assert!(!valid_partner_name(""));
    }

    #[test]
    fn 工作資料夾正規化() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("proj");
        std::fs::create_dir_all(&p).unwrap();
        assert_eq!(canonical_launch_cwd(p.to_str().unwrap()).unwrap(), std::fs::canonicalize(&p).unwrap());
    }
}
