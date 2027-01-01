use super::build::{attempts_of, shape};
use super::*;
pub use crate::claude_report::Told;
use crate::grok_accounts::GrokAccount;

type Windows = HashMap<String, Vec<Value>>;

pub fn groups(list: &[AccountInfo], codex: Option<&CodexLogin>, told: &Told, grok: &[GrokAccount], codex_windows: &[Value], gemini: &[Value]) -> Vec<VendorRows> {
    vec![crate::claude_report::report_rows(list, told), crate::codex_report::report_rows(codex, codex_windows, &[]), crate::grok_report::report_rows(grok), crate::gemini_report::report_rows(gemini.to_vec())]
}

fn read(windows: &Windows) -> Told {
    Told { windows: windows.clone(), ..Default::default() }
}

pub fn report_told(list: &[AccountInfo], codex: Option<&CodexLogin>, told: Told) -> Vec<Value> {
    attempts_of(&groups(list, codex, &told, &[], &[], &[]))
}

pub fn report_attempts(list: &[AccountInfo], codex: Option<&CodexLogin>, windows: &Windows, grok: &[GrokAccount], codex_windows: &[Value], gemini: &[Value]) -> Vec<Value> {
    attempts_of(&groups(list, codex, &read(windows), grok, codex_windows, gemini))
}

pub fn build_report_all(list: &[AccountInfo], codex: Option<&CodexLogin>, windows: &Windows, grok: &[GrokAccount], codex_windows: &[Value], gemini: &[Value]) -> Value {
    shape(&groups(list, codex, &read(windows), grok, codex_windows, gemini), Backend::Newest, false)
}

pub fn build_report_windows(list: &[AccountInfo], codex: Option<&CodexLogin>, windows: &Windows, grok: &[GrokAccount], codex_windows: &[Value]) -> Value {
    build_report_all(list, codex, windows, grok, codex_windows, &[])
}

pub fn build_report_full(list: &[AccountInfo], codex: Option<&CodexLogin>, windows: &Windows, grok: &[GrokAccount]) -> Value {
    build_report_windows(list, codex, windows, grok, &[])
}

pub fn build_report_with_quota(list: &[AccountInfo], codex: Option<&CodexLogin>, windows: &Windows) -> Value {
    build_report_full(list, codex, windows, &[])
}

pub fn build_report(list: &[AccountInfo], codex: Option<&CodexLogin>) -> Value {
    build_report_with_quota(list, codex, &HashMap::new())
}
