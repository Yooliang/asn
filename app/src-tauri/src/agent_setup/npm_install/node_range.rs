use crate::i18n;

const LANG: &str = "zh-Hant";

type Version = [u64; 3];

fn version(s: &str) -> Option<(Version, usize)> {
    let mut v = [0; 3];
    let mut n = 0;
    for part in s.split('.') {
        *v.get_mut(n)? = part.parse().ok()?;
        n += 1;
    }
    Some((v, n))
}

fn split(rule: &str) -> (&str, &str) {
    let at = rule.find(|c: char| c.is_ascii_digit()).unwrap_or(rule.len());
    rule.split_at(at)
}

fn one(rule: &str, have: Version) -> Option<bool> {
    if matches!(rule, "*" | "x") {
        return Some(true);
    }
    let (sign, rest) = split(rule);
    let (want, parts) = version(rest)?;
    Some(match sign {
        ">=" => have >= want,
        "<" => have < want,
        "^" if want[0] > 0 => have >= want && have[0] == want[0],
        ">" if parts == 3 => have > want,
        "<=" if parts == 3 => have <= want,
        "" | "=" => have[..parts] == want[..parts],
        _ => return None,
    })
}

pub fn allows(range: &str, have: &str) -> Option<bool> {
    let (have, parts) = version(have)?;
    if parts != 3 || range.trim().is_empty() {
        return None;
    }
    let ways: Option<Vec<bool>> = range.split("||").map(|way| way.split_whitespace().map(|rule| one(rule, have)).collect::<Option<Vec<bool>>>().map(|all| !all.is_empty() && all.into_iter().all(|ok| ok))).collect();
    ways.map(|w| w.into_iter().any(|ok| ok))
}

pub fn plain(range: &str) -> String {
    let word = |rule: &str| {
        let (sign, v) = split(rule);
        match sign {
            ">=" => i18n::text(LANG, "npm.node_from", &[("v", v)]),
            "<" => i18n::text(LANG, "npm.node_below", &[("v", v)]),
            "^" => i18n::text(LANG, "npm.node_major", &[("major", v.split('.').next().unwrap_or_default()), ("v", v)]),
            _ => rule.to_string(),
        }
    };
    let ways = range.split("||").map(|way| way.split_whitespace().map(word).collect::<Vec<_>>().join("、"));
    ways.reduce(|a, b| i18n::text(LANG, "npm.node_or", &[("a", &a), ("b", &b)])).unwrap_or_default()
}
