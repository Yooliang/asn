use crate::bridge::engines::codex_state::{read_total_usage, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};
use crate::key_tables::SessionIdTable;
use crate::usage::FileTokens;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Told {
    Unread,
    Lower,
}

static ROLLOUTS: Mutex<Option<SessionIdTable<PathBuf>>> = Mutex::new(None);
static TOLD: Mutex<Option<SessionIdTable<Told>>> = Mutex::new(None);

pub fn set_rollouts(list: Vec<(String, PathBuf)>) {
    let table: SessionIdTable<PathBuf> = list.into_iter().collect();
    if let Some(told) = super::lock(&TOLD).as_mut() {
        told.retain(|sid, _| table.contains_key(sid));
    }
    *super::lock(&ROLLOUTS) = Some(table);
}

pub fn rollouts() -> SessionIdTable<PathBuf> {
    super::lock(&ROLLOUTS).clone().unwrap_or_default()
}

pub(super) fn read(rollout: &Path, sid: &str, old: Option<&FileTokens>, every_time: bool) -> Result<(FileTokens, FileTokens), String> {
    const PLAIN: &str = "讀不到這位夥伴的對話記錄";
    let (read, note) = match read_total_usage(rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES) {
        Ok(Some((input, cache_read, output))) => {
            let now = FileTokens { input, output, cache_creation: 0, cache_read };
            let note = old.filter(|o| now.total() < o.total()).map(|o| (Told::Lower, format!("Codex 累積用量比帳上少（{} < {}），可能續接後重新起算，帳照舊取較大值", now.total(), o.total())));
            (Ok((now, FileTokens::default())), note)
        }
        Ok(None) => (Err(PLAIN.to_string()), Some((Told::Unread, "Codex 對話檔裡還沒有讀得到的累積用量".to_string()))),
        Err(e) => (Err(PLAIN.to_string()), Some((Told::Unread, format!("Codex 對話檔打不開：{e}")))),
    };
    let mut g = super::lock(&TOLD);
    let told = g.get_or_insert_with(Default::default);
    match note {
        Some((kind, text)) => {
            let first = told.insert(sid.to_string(), kind) != Some(kind);
            if first || every_time {
                elog!("[用量合計] {text}；對話編號長度 {}", sid.len());
            }
        }
        None => {
            told.remove(sid);
        }
    }
    read
}
