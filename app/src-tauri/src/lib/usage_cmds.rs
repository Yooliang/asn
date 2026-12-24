//! 夥伴累積 token 的命令（#2708）。算法與存檔在 `bridge::usage_totals`；這裡只認人、找對話檔、丟去背景執行。
use super::*;
use crate::bridge::usage_totals::{self, UsageView};

/// 「重新計算」：請這台電腦重讀這位夥伴目前視窗的對話記錄、整份重算並存起來（只算本機）。
/// 整檔重算在背景執行緒做，不卡畫面；失敗回白話原因，原文寫 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn usage_recalc(app: State<'_, App>, m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId) -> Result<UsageView, String> {
    let session = live_partner::live_session(&m, &partner_id)?.to_string();
    let data_dir = app.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(reading) = usage_totals::agy::reading(&session) {
            return usage_totals::recalc_agy(&data_dir, &partner_id, &session, reading, heartbeat::now_ms());
        }
        if let Some(total) = usage_totals::pi::totals().remove(&session) {
            return usage_totals::recalc_pi(&data_dir, &partner_id, &session, total, heartbeat::now_ms());
        }
        if let Some(rollout) = usage_totals::codex::rollouts().remove(&session) {
            return usage_totals::recalc_codex(&data_dir, &partner_id, &session, &rollout, heartbeat::now_ms());
        }
        let path = usage_totals::transcript_in(&crate::claude_dirs::read_roots(), &session).unwrap_or_default();
        usage_totals::recalc(&data_dir, &partner_id, &session, &path, heartbeat::now_ms())
    })
    .await
    .map_err(|e| {
        elog!("[用量合計] 背景工作中斷：{e}");
        "重新計算沒有完成，請稍後重試".to_string()
    })?
}

/// 本機夥伴畫面讀目前的數字（不等後台來回）：還沒有這位夥伴的帳回 null，畫面當「還沒有用量資料」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn usage_get(app: State<'_, App>, m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId) -> Result<Option<UsageView>, String> {
    let session = live_partner::live_session(&m, &partner_id)?.to_string();
    Ok(usage_totals::current(&app.data_dir, &partner_id, &session, heartbeat::now_ms()))
}
