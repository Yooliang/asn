use super::confirm::{rounds, Seen};
use crate::askpass::dialog::{DialogState, TauriConfirmer};
use crate::poll_pace::Poll;
use crate::relay::Relay;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

/// 啟動常駐工作；回傳的 `Notify` 是「叫醒」鈕（門鈴響時呼叫）
pub fn start(app: &AppHandle, relay: Arc<Relay>) -> Arc<Notify> {
    let state: Arc<DialogState> = app.state::<Arc<DialogState>>().inner().clone();
    let confirmer = Arc::new(TauriConfirmer { app: app.clone(), state });
    let wake = Arc::new(Notify::new());
    let (app2, wake2, seen) = (app.clone(), wake.clone(), Arc::new(Seen::default()));
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut polls = relay.link.polls.watch();
        loop {
            let mut poll = Poll::Command;
            let auth = app2.state::<crate::auth::AuthState>();
            if let Some(token) = crate::account::signing_token(&auth).await {
                poll = rounds(relay.as_ref(), &token, confirmer.as_ref(), &seen, |e| elog!("[ASN] 查密碼請求失敗：{e}")).await;
            }
            tokio::select! {
                _ = polls.due(poll, Duration::from_secs(60), tokio::time::Instant::now()) => {}
                _ = wake2.notified() => {}
                _ = seen.until_again() => {}
            }
        }
    });
    wake
}
