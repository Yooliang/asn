use std::collections::BTreeMap;
use std::sync::OnceLock;

const ZH_HANT_JSON: &str = include_str!("../../../../shared/i18n/zh-Hant.json");
const EN_JSON: &str = include_str!("../../../../shared/i18n/en.json");

type Table = BTreeMap<String, String>;

struct Tables {
    zh_hant: Table,
    en: Table,
}

fn parse(json: &str) -> Table {
    serde_json::from_str(json).expect("shared/i18n 的字串表必須合法")
}

fn tables() -> &'static Tables {
    static TABLES: OnceLock<Tables> = OnceLock::new();
    TABLES.get_or_init(|| Tables { zh_hant: parse(ZH_HANT_JSON), en: parse(EN_JSON) })
}

pub(crate) fn t(key: &str, params: &[(&str, &str)]) -> String {
    text(crate::settings::ui_lang::current(), key, params)
}

pub(crate) fn text(lang: &str, key: &str, params: &[(&str, &str)]) -> String {
    text_in(tables(), lang, key, params)
}

#[cfg(test)]
pub(crate) fn zh_hant(key: &str, params: &[(&str, &str)]) -> Option<String> {
    sentence(&tables().zh_hant, "zh-Hant", key, params).map(|template| fill(template, params))
}

fn sentence<'a>(table: &'a Table, lang: &str, key: &str, params: &[(&str, &str)]) -> Option<&'a String> {
    let count_is_one = params.iter().find(|(slot, _)| *slot == "count").and_then(|(_, value)| value.parse::<f64>().ok()) == Some(1.0);
    let plural = if lang == "en" && count_is_one { "one" } else { "other" };
    table.get(key).or_else(|| table.get(&format!("{key}_{plural}")))
}

fn text_in(tables: &Tables, lang: &str, key: &str, params: &[(&str, &str)]) -> String {
    let own = if lang == "en" { sentence(&tables.en, lang, key, params) } else { None };
    fill(own.or_else(|| sentence(&tables.zh_hant, "zh-Hant", key, params)).map_or(key, String::as_str), params)
}

fn fill(template: &str, params: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let hole = &rest[open..];
        let hit = hole.find('}').and_then(|close| params.iter().find(|(slot, _)| *slot == &hole[1..close]).map(|(_, value)| (close, *value)));
        rest = match hit {
            Some((close, value)) => {
                out.push_str(value);
                &hole[close + 1..]
            }
            None => {
                out.push('{');
                &hole[1..]
            }
        };
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _6521_兩種語言各取一句_參數代入() {
        assert_eq!(text("zh-Hant", "common.cancel", &[]), "取消");
        assert_eq!(text("en", "common.cancel", &[]), "Cancel");
        assert_eq!(text("zh-Hant", "chat.no_such_message", &[("n", "12")]), "群組裡還沒有第 12 則。");
        assert_eq!(text("en", "chat.no_such_message", &[("n", "12")]), "Message 12 isn't in this group yet.");
        assert_eq!(text("ja", "common.cancel", &[]), "取消", "不認得的語言用繁中");
    }

    #[test]
    fn _6574_只查繁中_有單複數的也查得到_沒有這個鍵講得出來() {
        assert_eq!(zh_hant("chat.no_such_message", &[("n", "12")]).as_deref(), Some("群組裡還沒有第 12 則。"));
        assert_eq!(zh_hant("accounts.count", &[("count", "1")]).as_deref(), Some("1 個帳號"));
        assert_eq!(zh_hant("err.launch.no_such_code", &[]), None);
    }

    #[test]
    fn _6762_畫面與_rust_讀同一份共用案例() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/i18n-text.json")).unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let owned: Vec<(String, String)> = case["params"].as_object().unwrap().iter().map(|(slot, value)| (slot.clone(), value.as_str().map_or_else(|| value.to_string(), str::to_owned))).collect();
            let params: Vec<(&str, &str)> = owned.iter().map(|(slot, value)| (slot.as_str(), value.as_str())).collect();
            assert_eq!(text(case["lang"].as_str().unwrap(), case["key"].as_str().unwrap(), &params), case["expect"].as_str().unwrap(), "{case}");
        }
    }

    #[test]
    fn _6521_值裡的大括號不再代一次_沒給的參數留著() {
        assert_eq!(fill("{a}與{b}", &[("a", "{b}"), ("b", "乙")]), "{b}與乙");
        assert_eq!(fill("「{name}」{", &[]), "「{name}」{");
        assert_eq!(fill("{ {a}", &[("a", "甲")]), "{ 甲");
    }

    #[test]
    fn _6521_英文那份找不到鍵就退回繁中_兩份都沒有就回鍵名() {
        let only_zh = Tables { zh_hant: parse(r#"{ "a.b": "「{name}」還在" }"#), en: Table::new() };
        assert_eq!(text_in(&only_zh, "en", "a.b", &[("name", "小乙")]), "「小乙」還在");
        assert_eq!(text_in(&only_zh, "en", "a.c", &[]), "a.c");
    }
}
