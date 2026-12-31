use super::*;
use crate::bridge::engines::acp_doing::{board, news_of, runs_of};
use crate::partner::id::PartnerId;

const GATHER_MS: u64 = 300;

#[tauri::command]
pub(super) async fn partner_doing(m: State<'_, bridge::Manager>, partner_id: PartnerId) -> Result<Vec<Value>, String> {
    Ok(m.partner_directory().map(|d| runs_of(board(), &d, &partner_id)).unwrap_or_default())
}

pub(super) async fn tell_windows(handle: AppHandle) {
    loop {
        for worker in board().changed().await {
            let Some(directory) = handle.state::<bridge::Manager>().partner_directory() else { continue };
            if let Some(Err(e)) = news_of(board(), &directory, &worker).map(|n| handle.emit("partner-doing", n)) {
                elog!("partner-doing emit failed: {e}");
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(GATHER_MS)).await;
    }
}
