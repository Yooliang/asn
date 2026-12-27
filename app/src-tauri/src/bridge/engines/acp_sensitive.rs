//! 讀取的敏感位置判定（#2356 PR-1，純函式）。
//! 規則：背景夥伴可以讀這台電腦上的檔，但登入資料、金鑰、各 AI 工具的設定與對話記錄不行。
//! 判定本身是純函式；`acp_policy::decide`（標準 ACP）與 `acp_worker` 的 `check_tool`（agy）呼叫它。
//! 敏感清單只定義在這個檔：寫入（`acp_policy::sensitive_write`）用 `SENSITIVE_HOME_DIRS` 與環境變數指定的位置，讀取再加上 `EXTRA_HOME_PATHS` 等。
//! 比對的是路徑，不是邊界：執行指令的內容不經這裡。大小寫不分的系統（Windows、macOS）把比對轉成小寫。
#![allow(dead_code)]

use super::acp_policy::{agy_brain, inside_agy_conv_dir, resolve, valid_conv_id};
use serde_json::Value;
use std::io;
use std::path::{Component, Path, PathBuf};

mod exempt;
mod hardlink;
pub use hardlink::multi_linked;
pub use exempt::{homes_from, roots_for_worker, ATTACHMENTS_READABLE};
#[cfg(test)]
pub use exempt::env_without_homes;
mod fragments;
mod keep_out;
pub use keep_out::KeepOut;
mod jsonstr;
use jsonstr::{container_like, json_container};
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_form;
#[cfg(test)]
pub(super) mod tests_url;
#[cfg(test)]
mod tests_shared;

mod model;
mod build;
mod winpath;
mod verdict;
mod extract;
#[allow(unused_imports)]
use self::build::{clean_url, expand, expand_one, file_url_forms, is_file_url, nstr, percent_decode, push_forms, real_path_with, strip_file_url, valid_var};
#[allow(unused_imports)]
use self::extract::{MAX_JSON_DEPTH, PATH_KEY_WORDS, key_is_path, looks_like_path, push_unique, walk};
#[allow(unused_imports)]
pub use self::extract::{extract_read_paths, extract_write_paths, param_keys, path_like_key, path_unresolvable, write_input_hint};
pub use self::build::{file_url_has_backslash, file_url_has_mark, write_forms};
#[allow(unused_imports)]
use self::model::{APPDATA_ROOTS, Canon, ENV_ROOTS, HOST_KEY_DIR, LOCALAPPDATA_ROOTS, MAX_PATH_LEN, OTHER_HOME_PARENTS, SHARED_HOME_NAMES, SKIP_KEYS, SYSTEM_FILES, std_canon};
#[allow(unused_imports)]
pub use self::model::{EXTRA_HOME_PATHS, PREFIX_HOME_FILES, ReadCtx, ReadTool, ReadVerdict, SENSITIVE_HOME_DIRS, SensitiveRoots};
#[allow(unused_imports)]
use self::verdict::{exempt_brain, hits, is_ancestor_of, is_host_key, is_proc_environ, is_proc_environ_dir, join_base, other_home_hit, under_home, wildcard_prefix};
#[allow(unused_imports)]
pub use self::verdict::{is_sensitive_read, read_verdict};
#[allow(unused_imports)]
use self::winpath::{is_drive, split_unc, win_clean_with};
#[allow(unused_imports)]
pub use self::winpath::{drive_relative, opaque_device_path, win_clean};

/// 解析成實際位置（捷徑與 junction 解開，還不存在的部分接在後面），用系統的 canonicalize；寫入判斷（`acp_policy::real_path`）用
pub fn real_path_std(abs: &Path) -> Option<PathBuf> {
    real_path_with(std_canon, abs)
}

pub fn opened_path(base: &Path, p: &str) -> Option<PathBuf> {
    real_path_with(std_canon, &join_base(base, p))
}
