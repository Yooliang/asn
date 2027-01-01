use std::path::Path;

#[cfg(all(test, feature = "gui"))]
pub const FILE: &str = crate::ui_log::UI_LOG_FILE;
#[cfg(not(feature = "gui"))]
pub const FILE: &str = "bridge.log";

pub fn info(dir: &Path, line: &str) {
    #[cfg(feature = "gui")]
    crate::ui_log::log_info(dir, line);
    #[cfg(not(feature = "gui"))]
    crate::bridge::core::BridgeLog::new(Some(dir.join(FILE))).line(line);
}
