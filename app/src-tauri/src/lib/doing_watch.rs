use super::*;
use crate::partner::id::PartnerId;
use tokio::sync::broadcast::error::RecvError;

#[tauri::command]
pub(super) async fn partner_doing_watch(app: State<'_, App>, node: String, partner_id: PartnerId, fresh: bool) -> Result<Value, String> {
    if !identity::valid_id(&node) {
        return Err(format!("bad node id: {node}"));
    }
    let body = serde_json::json!({ "node": node, "partner": partner_id.to_string(), "fresh": fresh });
    relay_of(&app)?.api("doing_watch", Some(body)).await
}

pub(super) async fn tell_windows_far(handle: AppHandle, relay: Arc<relay::Relay>) {
    let mut news = relay.link.doing.news();
    loop {
        match news.recv().await {
            Ok(n) => {
                if let Err(e) = handle.emit("partner-doing", n) {
                    elog!("partner-doing emit failed: {e}");
                }
            }
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return,
        }
    }
}
