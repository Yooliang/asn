use crate::key_tables::RequestIdSet;
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const TOO_LATE_SEC: u64 = 150;
pub(crate) const UNSURE: &str = "不確定那台電腦上一次有沒有做完，所以沒有再做。看一下現在的狀況，需要就再按一次";
pub(crate) const TOO_LATE: &str = "這個要求太晚才送到那台電腦，所以沒有做。需要就再按一次";

static HAD: Mutex<Option<RequestIdSet>> = Mutex::new(None);

#[derive(Debug, PartialEq)]
pub(crate) enum Got {
    Do,
    Had,
    Refuse(&'static str),
}

pub(crate) fn asking() -> Duration {
    static BORN: OnceLock<Instant> = OnceLock::new();
    let up = BORN.get_or_init(Instant::now).elapsed();
    if cfg!(test) { up + Duration::from_secs(600) } else { up }
}

pub(crate) fn unsure(row: &Value, asked: Duration) -> bool {
    row.get("again").and_then(Value::as_bool) == Some(true) && secs(row, "taken_sec") + 1 >= asked.as_secs()
}

fn secs(row: &Value, key: &str) -> u64 {
    row.get(key).and_then(Value::as_u64).unwrap_or(0)
}

pub(crate) struct Handed {
    scope: String,
}

impl Handed {
    pub(crate) fn of(file: Option<&Path>) -> Handed {
        asking();
        Handed { scope: file.map_or_else(crate::rand_id::uuid_v4, |f| f.display().to_string()) }
    }

    pub(crate) fn got(&self, row: &Value, asked: Duration, unsent: &RequestIdSet) -> Got {
        let id = row.get("id").and_then(Value::as_str).unwrap_or("");
        let mut had = HAD.lock().unwrap_or_else(|e| e.into_inner());
        if id.is_empty() || !had.get_or_insert_with(Default::default).insert(format!("{}\n{id}", self.scope)) {
            return Got::Had;
        }
        if row.get("again").and_then(Value::as_bool) != Some(true) {
            Got::Do
        } else if unsent.contains(id) {
            Got::Had
        } else if unsure(row, asked) {
            Got::Refuse(UNSURE)
        } else if secs(row, "age_sec") >= TOO_LATE_SEC {
            Got::Refuse(TOO_LATE)
        } else {
            Got::Do
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NONE: fn() -> RequestIdSet = Default::default;

    fn row(id: &str, again: bool, taken: u64, age: u64) -> Value {
        json!({ "id": id, "again": again, "taken_sec": taken, "age_sec": age })
    }

    #[test]
    fn _8683_同一筆只做一次_同一個程式裡重開收發橋也算收過() {
        let dir = tempfile::tempdir().unwrap();
        let first = Handed::of(Some(dir.path()));
        assert_eq!(first.got(&row("a", false, 0, 0), asking(), &NONE()), Got::Do);
        assert_eq!(first.got(&row("a", true, 5, 5), asking(), &NONE()), Got::Had);
        assert_eq!(Handed::of(Some(dir.path())).got(&row("a", true, 9, 9), asking(), &NONE()), Got::Had);
        assert_eq!(Handed::of(None).got(&row("a", false, 0, 0), asking(), &NONE()), Got::Do);
        assert_eq!(first.got(&json!({ "name": "沒有編號" }), asking(), &NONE()), Got::Had);
    }

    #[test]
    fn _8683_再給的那一筆_這次開起來之後交出的才補做_之前交出的不確定就不做() {
        let h = Handed::of(None);
        let up = Duration::from_secs(100);
        assert_eq!(h.got(&row("mine", true, 98, 98), up, &NONE()), Got::Do);
        for (id, taken) in [("edge", 99), ("before", 100), ("long", 4000)] {
            assert_eq!(h.got(&row(id, true, taken, taken), up, &NONE()), Got::Refuse(UNSURE), "{id}");
            assert_eq!(h.got(&row(id, true, taken, taken), up, &NONE()), Got::Had, "只說一次");
        }
        assert_eq!(h.got(&row("late", true, 40, TOO_LATE_SEC), up, &NONE()), Got::Refuse(TOO_LATE));
        assert_eq!(h.got(&row("told", true, 4000, 4000), up, &["told".to_string()].into()), Got::Had, "結果還在補報，不蓋掉");
    }

    #[test]
    fn _8683_舊後台沒有這幾個欄位_照舊收到就做() {
        assert_eq!(Handed::of(None).got(&json!({ "id": "a" }), Duration::ZERO, &NONE()), Got::Do);
    }
}
