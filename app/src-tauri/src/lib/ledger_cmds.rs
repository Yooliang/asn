use super::*;
use serde_json::json;

#[tauri::command]
pub(super) async fn ledger_search(app: State<'_, App>, auth: State<'_, auth::AuthState>, query: String) -> Result<Value, String> {
    let ledger = ledger_files::Ledger::at(&identity::relay_home());
    if app.shot.is_some() || !ledger.root.join("rooms").is_dir() {
        return Ok(json!({"error": "no_ledger"}));
    }
    let Some(user) = account::signing_token(&auth).await.as_deref().and_then(agent_setup::remote::jwt_sub) else {
        return Ok(json!({"error": "not_signed_in"}));
    };
    let find = move || ledger_search::ledger_search(&ledger, &format!("u:{user}"), &query, ledger_search::LIMIT);
    tauri::async_runtime::spawn_blocking(find).await.map_err(|e| e.to_string())
}
