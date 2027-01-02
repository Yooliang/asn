use crate::acct_remote::{Homes, VendorRows};
use crate::claude_accounts::AccountInfo;
use crate::{claude_report, codex_report, gemini_report, grok_report, minimax_report};
use std::path::Path;

pub fn only_listed(list: &[AccountInfo], login_failed: bool) -> Vec<VendorRows> {
    vec![claude_report::report_rows(list, &claude_report::Told { login_failed, ..Default::default() })]
}

pub fn all(list: &[AccountInfo], homes: &Homes, work_dir: &Path, login_failed: bool) -> Vec<VendorRows> {
    let now = crate::heartbeat::now_ms() as i64;
    vec![
        claude_report::report_rows(list, &claude_report::Told::live(&homes.claude, homes.claude_env.clone(), now, login_failed)),
        codex_report::read(&crate::codex_accounts::codex_home(), work_dir, now),
        grok_report::report_rows(&crate::grok_accounts::report_list()),
        gemini_report::report_rows(crate::gemini_quota::report_rows(&crate::gemini_quota::load_all(&homes.home), now)),
        minimax_report::read(),
    ]
}
