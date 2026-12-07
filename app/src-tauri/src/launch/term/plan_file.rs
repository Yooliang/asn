//! 計畫核准畫面要給本人看的全文（#2439 ④）：畫面只露出開頭，全文讀畫面底下寫的那個計畫檔。
//! 讀不到、解開連結後不在 Claude 設定資料夾的 plans 裡、和畫面對不上、超過後台上限：都回 None（不給按鈕）。
//! 計畫內容只放進給本人的框，不寫進任何紀錄。
use super::*;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// `home`、`config_env`（`CLAUDE_CONFIG_DIR`）決定 Claude 的設定資料夾；ASN 開的視窗繼承 ASN 的環境
pub(super) fn plan_prompt<F: Fs>(fs: &F, screen: &str, home: &Path, config_env: Option<OsString>) -> Option<super::claude_screen::PromptText> {
    let plan = super::claude_screen::plan_screen(screen)?;
    let content = fs.read_text(&plan_path(fs, &plan.path, home, config_env)?)?;
    super::claude_screen::plan_text(&plan, &content).filter(|p| p.text.chars().count() <= PHONE_TEXT_MAX)
}

/// 畫面寫的路徑解開連結後，要直接在 `<設定資料夾>/plans` 裡、而且是 .md
fn plan_path<F: Fs>(fs: &F, shown: &str, home: &Path, config_env: Option<OsString>) -> Option<PathBuf> {
    let shown = shown.replace('\\', "/");
    let path = match shown.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(&shown),
    };
    if !path.is_absolute() {
        return None;
    }
    let plans = fs.real_path(&crate::compact_window::config_dir_from(config_env, home)?.join("plans"))?;
    let real = fs.real_path(&path)?;
    (real.parent() == Some(plans.as_path()) && real.extension().is_some_and(|e| e == "md")).then_some(real)
}
