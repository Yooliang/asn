use super::*;
use serde_json::json;

#[tauri::command]
pub(super) async fn ledger_search(app: State<'_, App>, auth: State<'_, auth::AuthState>, query: String) -> Result<Value, String> {
    let ledger = ledger_files::Ledger::at(&identity::relay_home());
    if app.shot.is_some() || !ledger.root.join("rooms").is_dir() {
        return Ok(json!({"error": "no_ledger"}));
    }
    let token = account::signing_token(&auth).await;
    let Some(user) = agent_setup::remote::jwt_sub(token.as_deref().unwrap_or_default()) else {
        return Ok(json!({"error": "not_signed_in"}));
    };
    let find = move || ledger_search::ledger_search(&ledger, &format!("u:{user}"), &query, ledger_search::LIMIT);
    tauri::async_runtime::spawn_blocking(find).await.map_err(|e| e.to_string())
}
