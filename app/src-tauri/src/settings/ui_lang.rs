use super::{peek_in, MeDoc};
use serde_json::Value;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const ZH_HANT: &str = "zh-Hant";
pub const EN: &str = "en";

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn saved(dir: &Path) -> &'static str {
    let d = peek_in::<MeDoc>(dir).value;
    if d.extra.get("lang_resolved").and_then(Value::as_str) == Some(EN) { EN } else { ZH_HANT }
}

pub fn current() -> &'static str {
    if ENGLISH.load(Ordering::Relaxed) { EN } else { ZH_HANT }
}

pub fn sync(dir: &Path, on_change: impl FnOnce()) {
    sync_in(&ENGLISH, dir, on_change);
}

fn sync_in(cell: &AtomicBool, dir: &Path, on_change: impl FnOnce()) {
    let lang = saved(dir);
    if cell.swap(lang == EN, Ordering::Relaxed) != (lang == EN) {
        on_change();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{patch_json, RawName};
    use serde_json::json;

    fn write(dir: &Path, text: &str) {
        std::fs::write(dir.join("asn-me.json"), text).unwrap();
    }

    #[test]
    fn _6541_讀實際語言_沒有欄位_壞檔_壞值都是繁中() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(saved(d.path()), ZH_HANT, "沒有檔案");
        for (text, want) in [
            (r#"{"lang_resolved":"en"}"#, EN),
            (r#"{"lang_resolved":"zh-Hant"}"#, ZH_HANT),
            (r#"{"lang":"en"}"#, ZH_HANT),
            (r#"{"lang_resolved":"ja"}"#, ZH_HANT),
            (r#"{"lang_resolved":true}"#, ZH_HANT),
            ("{壞掉", ZH_HANT),
        ] {
            let d = tempfile::tempdir().unwrap();
            write(d.path(), text);
            assert_eq!(saved(d.path()), want, "{text}");
        }
    }

    #[test]
    fn _6541_存檔後語言變了才通知_一次變動只通知一次() {
        let d = tempfile::tempdir().unwrap();
        let cell = AtomicBool::new(false);
        let mut heard = Vec::new();
        let mut save = |patch: Value| {
            patch_json(d.path(), RawName::Me, patch.as_object().unwrap().clone()).unwrap();
            sync_in(&cell, d.path(), || heard.push(saved(d.path())));
        };
        save(json!({ "skin": "line" }));
        save(json!({ "lang": "system", "lang_resolved": "en" }));
        save(json!({ "skin": "aero" }));
        save(json!({ "lang_resolved": "en" }));
        save(json!({ "lang": "zh-Hant", "lang_resolved": "zh-Hant" }));
        assert_eq!(heard, [EN, ZH_HANT]);
    }

    #[test]
    fn _6541_還沒讀過存檔時是繁中() {
        assert_eq!(current(), ZH_HANT);
    }
}
