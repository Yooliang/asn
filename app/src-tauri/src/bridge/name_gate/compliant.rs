use super::is_compliant;
use crate::names::PARTNER_NAME_MAX;

const LAST_RESORT: &str = "夥伴";
const MAX_TRIES: usize = 1000;

fn allowed(c: char) -> bool {
    is_compliant(&format!("a{c}"))
}

fn squash(raw: &str) -> String {
    let mut out = String::new();
    for c in raw.chars() {
        if allowed(c) && c != '-' {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect::<String>().trim_end_matches('-').to_string()
}

pub fn is_numbered_variant(base: &str, candidate: &str) -> bool {
    let Some((head, rest)) = candidate.rsplit_once('-') else { return false };
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) || rest.starts_with('0') || !rest.parse::<u64>().is_ok_and(|n| n >= 2) {
        return false;
    }
    let suffix = format!("-{rest}");
    head == cut(base, PARTNER_NAME_MAX - suffix.chars().count())
}

pub fn to_compliant(raw: &str, fallback: &str, taken: &dyn Fn(&str) -> bool) -> String {
    if is_compliant(raw) {
        return raw.to_string();
    }
    let mut base = squash(raw);
    if base.is_empty() {
        base = squash(fallback);
    }
    if base.is_empty() {
        base = LAST_RESORT.to_string();
    }
    let base = cut(&base, PARTNER_NAME_MAX);
    let mut name = base.clone();
    for n in 2..2 + MAX_TRIES {
        if !taken(&name) {
            break;
        }
        let suffix = format!("-{n}");
        name = format!("{}{suffix}", cut(&base, PARTNER_NAME_MAX - suffix.chars().count()));
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;

    fn free(_: &str) -> bool {
        false
    }

    #[test]
    fn _2622_已合規的名字原樣不動() {
        for n in ["T-甲", "claude", "甲乙丙", "a-b-c", "夥伴-2"] {
            assert_eq!(to_compliant(n, "claude", &free), n);
        }
        assert_eq!(to_compliant("T-甲", "claude", &|_| true), "T-甲", "撞不撞名由呼叫的人管，合規的不改");
    }

    #[test]
    fn _2622_空格與符號換成連字號_連續的收成一個_頭尾去掉() {
        assert_eq!(to_compliant("my partner", "claude", &free), "my-partner");
        assert_eq!(to_compliant("a_b", "claude", &free), "a-b");
        assert_eq!(to_compliant("甲\u{3000}乙", "claude", &free), "甲-乙");
        assert_eq!(to_compliant("  my   partner  ", "claude", &free), "my-partner");
        assert_eq!(to_compliant("-甲-", "claude", &free), "甲");
        assert_eq!(to_compliant("a!!!b???c", "claude", &free), "a-b-c");
        assert_eq!(to_compliant("甲 😀 乙", "claude", &free), "甲-乙");
    }

    #[test]
    fn _2622_轉完是空的_先用引擎名_引擎名也不行才用夥伴() {
        assert_eq!(to_compliant("!!!", "claude", &free), "claude");
        assert_eq!(to_compliant("", "gemini", &free), "gemini");
        assert_eq!(to_compliant("😀", "", &free), "夥伴");
        assert_eq!(to_compliant("😀", "???", &free), "夥伴");
        assert_eq!(to_compliant("😀", "My Engine", &free), "My-Engine");
    }

    #[test]
    fn _2622_撞名加序號從二開始() {
        let used = ["my-partner", "my-partner-2"];
        let taken = |n: &str| used.contains(&n);
        assert_eq!(to_compliant("my partner", "claude", &taken), "my-partner-3");
        assert_eq!(to_compliant("!!!", "claude", &|n: &str| n == "claude"), "claude-2");
        assert_eq!(to_compliant("😀", "", &|n: &str| n == "夥伴" || n == "夥伴-2"), "夥伴-3");
    }

    #[test]
    fn _2622_超過上限截斷_加序號後也不超過上限() {
        let long = format!("my partner {}", "長".repeat(80));
        let out = to_compliant(&long, "claude", &free);
        assert_eq!(out.chars().count(), PARTNER_NAME_MAX);
        assert!(is_compliant(&out));
        let first = out.clone();
        let out2 = to_compliant(&long, "claude", &|n: &str| n == first);
        assert_eq!(out2.chars().count(), PARTNER_NAME_MAX);
        assert!(out2.ends_with("-2") && is_compliant(&out2));
        let edge = format!("{} 乙", "甲".repeat(PARTNER_NAME_MAX - 1));
        assert_eq!(to_compliant(&edge, "claude", &free), "甲".repeat(PARTNER_NAME_MAX - 1), "截在連字號上就把連字號去掉");
    }

    #[test]
    fn _2622_轉出來的名字一定合規() {
        let raws = ["", " ", "-", "--a", "a b", "a_b", "___", "😀😀", "\u{0}a", "\ta\n", "ＡＢ", "é", "中 文", &"x ".repeat(70)];
        for r in raws {
            for fb in ["claude", "", "!!", "gemini 2"] {
                let o = to_compliant(r, fb, &|n: &str| n.len() % 2 == 0);
                assert!(is_compliant(&o), "{r:?} {fb:?} -> {o:?}");
            }
        }
    }

    #[test]
    fn _2622_一直撞名也會停() {
        let o = to_compliant("a b", "claude", &|_| true);
        assert!(is_compliant(&o));
    }
}
