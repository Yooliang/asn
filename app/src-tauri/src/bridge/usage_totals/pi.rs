use crate::key_tables::SessionIdTable;
use crate::usage::FileTokens;
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Told {
    Missing,
    Lower,
}

static TOTALS: Mutex<Option<SessionIdTable<Option<FileTokens>>>> = Mutex::new(None);
static TOLD: Mutex<Option<SessionIdTable<Told>>> = Mutex::new(None);

pub fn set_totals(list: Vec<(String, Option<FileTokens>)>) {
    let table: SessionIdTable<Option<FileTokens>> = list.into_iter().collect();
    if let Some(told) = super::lock(&TOLD).as_mut() {
        told.retain(|sid, _| table.contains_key(sid));
    }
    *super::lock(&TOTALS) = Some(table);
}

pub fn totals() -> SessionIdTable<Option<FileTokens>> {
    super::lock(&TOTALS).clone().unwrap_or_default()
}

pub(super) fn read(total: Option<FileTokens>, sid: &str, old: Option<&FileTokens>, every_time: bool) -> Result<(FileTokens, FileTokens), String> {
    let (read, note) = match total {
        Some(now) => (Ok((now, FileTokens::default())), old.filter(|o| now.total() < o.total()).map(|o| (Told::Lower, format!("pi 累積用量比帳上少（{} < {}），帳照舊取較大值", now.total(), o.total())))),
        None => (Err("讀不到這位夥伴的對話記錄".to_string()), Some((Told::Missing, "pi 擴充沒帶累積用量（擴充較舊，或對話裡有讀不準的用量）".to_string()))),
    };
    super::tell(&TOLD, sid, note, every_time);
    read
}
