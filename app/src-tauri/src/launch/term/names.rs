//! 終端層找「這個視窗名現在活著的 Claude 程序」：讀本機 sessions 檔。

/// 這個視窗名現在活著的 Claude 程序：session 檔的編號活著、建立時間相符，而且只有一份；不是一份就回 None。
/// 判斷在 `screen_watch::live_pid_named`
#[cfg(feature = "gui")]
pub(super) fn live_session_named(name: &str) -> Option<u32> {
    let dir = crate::identity::home_dir().join(".claude").join("sessions");
    let live = crate::bridge::roster::read_sessions_with(&dir, crate::heartbeat::session_alive, 0, "").unwrap_or_default();
    super::screen_watch::live_pid_named(&live, name)
}
