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

pub(crate) fn text(lang: &str, key: &str, params: &[(&str, &str)]) -> String {
    text_in(tables(), lang, key, params)
}

fn text_in(tables: &Tables, lang: &str, key: &str, params: &[(&str, &str)]) -> String {
    let own = if lang == "en" { tables.en.get(key) } else { None };
    fill(own.or_else(|| tables.zh_hant.get(key)).map_or(key, String::as_str), params)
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
