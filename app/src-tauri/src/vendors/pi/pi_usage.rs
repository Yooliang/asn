use crate::key_tables::SessionIdTable;
use crate::usage::FileTokens;
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Told {
    Missing,
    Lower,
}

static TOTALS: Mutex<Option<SessionIdTable<Option<FileTokens>>>> = Mutex::new(None);
static ON_PLAN: Mutex<Option<SessionIdTable<bool>>> = Mutex::new(None);
static TOLD: Mutex<Option<SessionIdTable<Told>>> = Mutex::new(None);

pub fn set_totals(list: Vec<(String, Option<FileTokens>)>) {
    let table: SessionIdTable<Option<FileTokens>> = list.into_iter().collect();
    let mut totals = super::lock(&TOTALS);
    if let Some(told) = super::lock(&TOLD).as_mut() {
        forget_closed(told, totals.as_ref(), &table);
    }
    *totals = Some(table);
}

pub fn set_logins(list: Vec<(String, bool)>) {
    *super::lock(&ON_PLAN) = Some(list.into_iter().collect());
}

pub fn with_login(rows: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let known = super::lock(&ON_PLAN).clone().unwrap_or_default();
    rows.into_iter()
        .map(|mut row| {
            if let Some(plan) = row["session_id"].as_str().and_then(|sid| known.get(sid)) {
                row["login"] = serde_json::json!(if *plan { "plan" } else { "key" });
            }
            row
        })
        .collect()
}

pub(super) fn forget_closed<T>(told: &mut SessionIdTable<T>, before: Option<&SessionIdTable<Option<FileTokens>>>, now: &SessionIdTable<Option<FileTokens>>) {
    told.retain(|sid, _| now.contains_key(sid) || !before.is_some_and(|b| b.contains_key(sid)));
}

fn lower(now: &FileTokens, old: &FileTokens) -> bool {
    now.input < old.input || now.output < old.output || now.cache_creation < old.cache_creation || now.cache_read < old.cache_read
}

pub fn totals() -> SessionIdTable<Option<FileTokens>> {
    super::lock(&TOTALS).clone().unwrap_or_default()
}

pub(super) fn read(total: Option<FileTokens>, sid: &str, old: Option<&FileTokens>, every_time: bool) -> Result<(FileTokens, FileTokens), String> {
    let (read, note) = match total {
        Some(now) => (Ok((now, FileTokens::default())), old.filter(|o| lower(&now, o)).map(|o| (Told::Lower, format!("夥伴自己算的累積用量比帳上少（合計 {} / {}，快取讀取 {} / {}），帳照舊各欄取較大值", now.total(), o.total(), now.cache_read, o.cache_read)))),
        None => (Err("讀不到這位夥伴的對話記錄".to_string()), Some((Told::Missing, "pi 擴充沒帶累積用量（擴充較舊、對話裡有讀不準的用量，或登記檔讀不到）".to_string()))),
    };
    super::tell(&TOLD, sid, note, every_time);
    read
}

