//! WezTerm 控制模組（議題 #280 原型）：啟動視窗、用 `wezterm cli` 讀畫面與單行注入。
//! 只有控制邏輯，不接 UI、不進安裝包；不自動下載 WezTerm。
//! 作業系統介面（執行外部程式、檔案檢查）用 trait 注入，測試不會啟動真的 WezTerm。
#![cfg(desktop)]

use crate::nowin::NoWindow;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const DIR_ENV: &str = "ASN_WEZTERM_DIR";
pub const CLI_TIMEOUT: Duration = Duration::from_secs(15);
pub const SOCK_WAIT: Duration = Duration::from_secs(15);
pub const ENTER_DELAY: Duration = Duration::from_millis(150);
pub const MAX_LINE_CHARS: usize = 4000;
/// 執行檔本身起不來時錯誤訊息的開頭（呼叫端靠它分辨「根本沒執行」與「執行了但逾時」）
pub const CANNOT_RUN: &str = "無法執行";

/// 程序表夠不夠用來判斷「不殺 ASN 自己與祖先、不殺比 mux 早的程序」：讀不到、是空的、表裡找不到 ASN 自己、找不到 mux 本身，
/// 這兩道保護都會一起失效，所以都回錯（呼叫端取消處置）。`table`＝讀到的所有程序編號；讀取失敗給 None
pub fn table_check(table: Option<&[u32]>, me: u32, mux: u32) -> Result<(), String> {
    let Some(t) = table else { return Err("讀不到程序表".into()) };
    if t.is_empty() {
        return Err("程序表是空的".into());
    }
    if !t.contains(&me) {
        return Err("程序表裡找不到 ASN 自己".into());
    }
    if !t.contains(&mux) {
        return Err(format!("程序表裡找不到終端服務（程序 {mux}）"));
    }
    Ok(())
}
const TRUNC_MARK: &str = "…（已截斷）";
/// WezTerm 建不起視窗時 log 裡的那句（桌面斷線、OpenGL 太舊都是這句；英文原文只用來比對，不給人看）
const NO_WINDOW_MARK: &str = "Failed to create window";
/// 讀 GUI log 的大小上限（超過就不讀）
const LOG_READ_MAX: u64 = 256 * 1024;
/// 等通訊檔時，每隔多久才去看一次 GUI 的 log（log 可能有幾百 KB，不必每 100 毫秒讀一次）
/// 觀察要核對幾次。單元測試預設 0（既有測試都用排好的建立時間序列，不該被多出來的核對吃掉）；要測觀察的測試自己用 set_observe_ticks 開
#[cfg(not(test))]
fn observe_ticks() -> u32 {
    (SOCK_OBSERVE.as_millis() / SOCK_OBSERVE_STEP.as_millis()) as u32
}
#[cfg(test)]
thread_local! {
    pub(crate) static OBSERVE_TICKS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}
#[cfg(test)]
fn observe_ticks() -> u32 {
    OBSERVE_TICKS.with(|c| c.get())
}
#[cfg(test)]
pub(crate) fn full_observe_ticks() -> u32 {
    (SOCK_OBSERVE.as_millis() / SOCK_OBSERVE_STEP.as_millis()) as u32
}
/// 通訊檔出現後，GUI 要再活過這麼久才算開成功（#595：OpenGL 建不起視窗是在通訊檔之後才報）
const SOCK_OBSERVE: Duration = Duration::from_secs(2);
const SOCK_OBSERVE_STEP: Duration = Duration::from_millis(200);
const LOG_POLL: Duration = Duration::from_millis(500);
/// 建不起視窗時給人看的一句話（#595）
pub const NO_WINDOW_MSG: &str = "這台電腦現在開不了圖形視窗（常見原因：遠端桌面已中斷），請先接回桌面再試";

/// 控制器：持有注入的 Runner、Fs 與延遲設定
pub struct WezTerm<'a> {
    pub dir: WezTermDir,
    pub config_file: PathBuf,
    pub home: PathBuf,
    pub runner: &'a dyn Runner,
    pub fs: &'a dyn Fs,
    pub cli_timeout: Duration,
    pub sock_wait: Duration,
    pub enter_delay: Duration,
}

impl<'a> WezTerm<'a> {

}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod exec_hold_tests;

mod traits;
mod real_runner;
mod finder;
mod pane_types;
mod startup;
mod cli_ops;
#[allow(unused_imports)]
use self::finder::{NOT_FOUND, UNIX_CLI, UNIX_GUI, UNIX_MUX};
#[allow(unused_imports)]
pub use self::finder::{NOT_FOUND_UNIX, NO_GUI, WezTermDir, bundled_dir, locate, locate_from, locate_in, locate_unix, locate_with};
#[allow(unused_imports)]
pub use self::pane_types::{PaneInfo, PaneSize, SockFail, WezClientInfo, WezDuration, Window, flatten_line, sock_path};
#[allow(unused_imports)]
pub(crate) use self::pane_types::{PANE_PROBE_LINES, pane_exit_from_screen, workspace_name_ok};
#[allow(unused_imports)]
use self::real_runner::{KILL_TREE_LIMIT, exec_typed, exec_with_timeout, kill_tree_bounded, wait_bounded};
#[allow(unused_imports)]
#[cfg(not(windows))]
use self::real_runner::{create_detached};
#[allow(unused_imports)]
#[cfg(windows)]
use self::real_runner::{create_detached};
#[allow(unused_imports)]
pub use self::real_runner::{RealRunner};
#[allow(unused_imports)]
pub(crate) use self::real_runner::{env_block, quote_arg};
#[allow(unused_imports)]
pub use self::traits::{Fs, PaneProbe, RealFs, RunOutput, Runner};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
use super::cli_gate;
use super::console;
use super::mux;
// 只有非 Windows 的結束程序樹用到（Windows 走 taskkill）
#[allow(unused_imports)]
use super::proc_tree;
use super::term;
use super::wezterm_fetch;
