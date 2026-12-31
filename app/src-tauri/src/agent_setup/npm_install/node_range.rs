use super::LANG;
use crate::i18n::text;

type Version = [u64; 3];

fn version(s: &str) -> Option<Version> {
    let mut v = [0; 3];
    for (n, part) in s.split('.').enumerate() {
        *v.get_mut(n)? = part.parse().ok()?;
    }
    Some(v)
}

fn split(rule: &str) -> (&str, &str) {
    rule.split_at(rule.find(|c: char| c.is_ascii_digit()).unwrap_or(rule.len()))
}

fn one(rule: &str, have: Version) -> Option<bool> {
    let (sign, want) = split(rule);
    let want = version(want)?;
    match sign {
        ">=" => Some(have >= want),
        "<" => Some(have < want),
        "^" if want[0] > 0 => Some(have >= want && have[0] == want[0]),
        _ => None,
    }
}

pub fn allows(range: &str, have: &str) -> Option<bool> {
    let have = version(have)?;
    let way = |way: &str| {
        let rules: Option<Vec<bool>> = way.split_whitespace().map(|rule| one(rule, have)).collect();
        rules.filter(|r| !r.is_empty()).map(|r| r.into_iter().all(|ok| ok))
    };
    let ways: Option<Vec<bool>> = range.split("||").map(way).collect();
    ways.map(|w| w.into_iter().any(|ok| ok))
}

pub fn plain(range: &str) -> String {
    let word = |rule: &str| {
        let (sign, v) = split(rule);
        match sign {
            ">=" => text(LANG, "npm.node_from", &[("v", v)]),
            "<" => text(LANG, "npm.node_below", &[("v", v)]),
            "^" => text(LANG, "npm.node_major", &[("major", v.split('.').next().unwrap_or_default()), ("v", v)]),
            _ => rule.to_string(),
        }
    };
    let ways = range.split("||").map(|way| way.split_whitespace().map(word).collect::<Vec<_>>().join("、"));
    ways.reduce(|a, b| text(LANG, "npm.node_or", &[("a", &a), ("b", &b)])).unwrap_or_default()
}
