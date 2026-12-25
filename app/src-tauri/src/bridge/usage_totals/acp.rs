use crate::bridge::engines::acp_worker::Spent;
use crate::key_tables::SessionIdTable;
use crate::usage::FileTokens;
use std::sync::Mutex;

static TOTALS: Mutex<Option<SessionIdTable<FileTokens>>> = Mutex::new(None);

pub fn set_totals(list: impl IntoIterator<Item = (String, Spent)>) {
    *super::lock(&TOTALS) = Some(list.into_iter().map(|(sid, s)| (sid, tokens_of(s))).collect());
}

pub(super) fn tokens_of(s: Spent) -> FileTokens {
    FileTokens { input: s.input, output: s.output, cache_creation: s.cache_write, cache_read: s.cache_read }
}

pub fn totals() -> SessionIdTable<FileTokens> {
    super::lock(&TOTALS).clone().unwrap_or_default()
}
