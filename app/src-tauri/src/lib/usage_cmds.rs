//! 夥伴累積 token 的命令（#2708）。算法與存檔在 `bridge::usage_totals`；這裡只認人、找對話檔、丟去背景執行。
use super::*;
use crate::bridge::usage_totals::{self, UsageView};

/// 這位夥伴現在視窗的對話檔：問目錄拿對話編號，再用既有的找檔出口（`partner_ops::find_transcript`）在各設定資料夾找
fn transcript_of(sid: &str) -> Option<std::path::PathBuf> {
    usage::real_roots().into_iter().find_map(|r| bridge::partner_ops::find_transcript(&r.join("projects"), sid).map(|(p, _)| p))
}

/// 「重新計算」：請這台電腦重讀這位夥伴目前視窗的對話記錄、整份重算並存起來（只算本機）。
/// 整檔重算在背景執行緒做，不卡畫面；失敗回白話原因，原文寫 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn usage_recalc(app: State<'_, App>, m: State<'_, bridge::Manager>, partner_id: partner::id::PartnerId) -> Result<UsageView, String> {
    let session = live_partner::live_session(&m, &partner_id)?.to_string();
    let data_dir = app.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let Some(path) = transcript_of(&session) else {
            elog!("[用量合計] 找不到對話檔，對話編號長度 {}", session.len());
            return Err("找不到這位夥伴的對話記錄".to_string());
        };
        usage_totals::recalc(&data_dir, &partner_id, &session, &path, heartbeat::now_ms())
    })
    .await
    .map_err(|e| {
        elog!("[用量合計] 背景工作中斷：{e}");
        "重新計算沒有完成，請稍後重試".to_string()
    })?
}
