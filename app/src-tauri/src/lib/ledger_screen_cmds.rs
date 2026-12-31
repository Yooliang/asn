use super::*;
use crate::ledger_screen::{person_of, ScreenBook};
use serde_json::json;

pub(super) fn screen_book() -> &'static ScreenBook {
    static BOOK: std::sync::OnceLock<ScreenBook> = std::sync::OnceLock::new();
    BOOK.get_or_init(|| ScreenBook::at(&person::home_here("ledger")))
}

pub(super) async fn keep_ledger(relay: Arc<Relay>) {
    loop {
        let r = relay.clone();
        let done = tauri::async_runtime::spawn_blocking(move || {
            screen_book().tidy_daily(heartbeat::now_ms() as i64);
            screen_book().wipe_if_removed(&r);
        });
        if let Err(e) = done.await {
            elog!("[ledger] the check for old messages stopped: {e}");
        }
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}

async fn in_book(auth: &auth::AuthState, act: impl FnOnce(&ScreenBook, &dyn Fn() -> bool, &str) -> Value + Send + 'static) -> Result<Value, String> {
    let still_in = auth.login_watch();
    let token = account::signing_token(auth).await;
    let Some(me) = person_of(token.as_deref()) else {
        return Ok(json!({ "ok": true, "messages": [], "missing": [], "kept": false }));
    };
    let done = tauri::async_runtime::spawn_blocking(move || act(screen_book(), &still_in, &me)).await.map_err(|e| e.to_string())?;
    match done["error"].as_str() {
        Some(code) => Err(code.to_string()),
        None => Ok(done),
    }
}

#[tauri::command]
pub(super) async fn ledger_screen_read(auth: State<'_, auth::AuthState>, room: String, from: i64, to: i64) -> Result<Value, String> {
    in_book(&auth, move |book, _, me| book.read(me, &room, &json!({ "from": from, "to": to }))).await
}

#[tauri::command]
pub(super) async fn ledger_screen_take(auth: State<'_, auth::AuthState>, room: String, page: Value) -> Result<Value, String> {
    in_book(&auth, move |book, still_in, me| book.take(still_in, me, &room, &page)).await
}

#[tauri::command]
pub(super) async fn ledger_screen_land(auth: State<'_, auth::AuthState>, room: String, messages: Value) -> Result<Value, String> {
    in_book(&auth, move |book, still_in, me| book.land(still_in, me, &room, &messages)).await
}

#[tauri::command]
pub(super) async fn ledger_screen_leave(auth: State<'_, auth::AuthState>, room: String) -> Result<Value, String> {
    in_book(&auth, move |book, _, me| book.leave(me, &room)).await
}
