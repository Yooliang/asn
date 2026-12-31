use regex::{Captures, Regex};
use std::sync::OnceLock;

const HIDDEN: &str = "<hidden>";
const VALUE: &str = r#"(?:\\?"[^"]*(?:"|$)|'[^']*(?:'|$)|`[^`]*(?:`|$)|\[[^\]]*(?:\]|$)|[^\s"'`,;)}\]]+)"#;
const SCHEME: &str = r"(?:(?:bearer|basic|digest|token|apikey)\s+)?";
const RUN: &str = r"[A-Za-z0-9+/=_.~-]";
const TAIL: &str = r"[\p{Latin}\p{Cyrillic}\p{Greek}\p{M}0-9_-]*";

type Swap = fn(&Captures) -> String;

fn listed(which: &str, base: bool) -> String {
    let all: serde_json::Value = serde_json::from_str(include_str!("secret-words.json")).unwrap_or_default();
    let more = all["more"].as_object().into_iter().flat_map(|m| m.values());
    base.then_some(&all).into_iter().chain(more).filter_map(|l| l[which].as_array()).flatten().filter_map(|w| w.as_str()).collect::<Vec<_>>().join("|")
}

fn words(which: &str) -> String {
    listed(which, true)
}

fn may_name(line: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    let any = || format!("{}|{}|{}", words("line"), words("strong"), words("value")).replace(r"(?-u:\b)", "").replace(r"\b", "");
    R.get_or_init(|| Regex::new(&format!("(?i){}", any())).unwrap()).is_match(line)
}

fn part<'a>(c: &'a Captures, n: usize) -> &'a str {
    c.get(n).map_or("", |m| m.as_str())
}

fn after_first(c: &Captures) -> String {
    format!("{}{HIDDEN}", part(c, 1))
}

fn between(c: &Captures) -> String {
    format!("{}{HIDDEN}{}", part(c, 1), part(c, 2))
}

fn whole(_: &Captures) -> String {
    HIDDEN.into()
}

fn when(secret: bool, c: &Captures) -> String {
    if secret { after_first(c) } else { part(c, 0).into() }
}

fn with_digit(c: &Captures) -> String {
    when(part(c, 2).bytes().any(|b| b.is_ascii_digit()), c)
}

fn if_code(c: &Captures) -> String {
    let code = part(c, 0);
    let mixed = |g: &str| g.bytes().any(|b| b.is_ascii_digit()) && g.bytes().any(|b| b.is_ascii_alphabetic());
    let upper = !code.bytes().any(|b| b.is_ascii_lowercase());
    let digits = code.bytes().filter(u8::is_ascii_digit).count();
    let grouped = code.contains('-') && (code.split('-').filter(|g| mixed(g)).count() > 1 || upper && (digits > 0 || !code.contains(['A', 'E', 'I', 'O', 'U'])));
    if grouped || !code.contains('-') && upper && digits >= 2 && code.len() - digits >= 2 { HIDDEN.into() } else { code.into() }
}

fn jumbled(run: &str) -> bool {
    let kind = |b: u8| if b.is_ascii_digit() { 0 } else if b.is_ascii_uppercase() { 1 } else { 2 };
    let kinds: Vec<u8> = run.bytes().filter(u8::is_ascii_alphanumeric).map(kind).collect();
    let turns = kinds.windows(2).filter(|w| w[0] != w[1]).count();
    kinds.len() >= 16 && kinds.contains(&0) && turns * 10 >= kinds.len() * 3
}

fn if_jumbled(c: &Captures) -> String {
    if jumbled(part(c, 0)) { HIDDEN.into() } else { part(c, 0).into() }
}

fn rules() -> &'static [(Regex, Swap, bool)] {
    static R: OnceLock<Vec<(Regex, Swap, bool)>> = OnceLock::new();
    R.get_or_init(|| {
        let (line, strong, said) = (words("line"), format!("{}|{}", words("line"), words("strong")), words("said"));
        let type_in = words("type_in");
        let any = format!("{strong}|{}", words("value"));
        let named = format!(r#"{TAIL}(?:\\?["'`\])])*(?:\s*\([^)]*\))?"#);
        let list: Vec<(String, Swap)> = vec![
            (r"\b(?:sk-|[sprk]k_|gh[oprsu]_|github_pat_|gl[a-z]{2,6}-|xox[a-z]-|xapp-|hf_|npm_|pypi-|eyJ|AIza|AQ\.|ya29\.|AKIA|ASIA|gsk_|xai-|r8_|sbp_|sb_|shp[a-z]{2}_|whsec_|lin_api_|ntn_|figd_|dop_v1_|SG\.|AGE-SECRET-KEY-)[-_A-Za-z0-9.]{8,}".into(), whole),
            (r"\b\d{6,12}:[-_A-Za-z0-9]{20,}".into(), whole),
            (r"(?i)\b([a-z][a-z0-9+.-]*://)[^\s/@]+(@)".into(), between),
            (r"(?i)\b([a-z][a-z0-9+.-]*://[^\s?#]+)[?#]\S+".into(), |c| part(c, 1).into()),
            (format!(r"(?i)((?:{any}){named}\s*(?:[:：=]+>?|(?:{said}))\s*){SCHEME}{VALUE}"), after_first),
            (format!(r"(?i)((?:{any})\s*(?:{})\s*)[!-~]+", words("tight")), after_first),
            (format!(r"(?i)((?:{line}){named}(?:\s*[:：]|\s(?:{said}))\s*{HIDDEN})[^,}}\]]+$"), |c| part(c, 1).into()),
            (format!(r"(?i)((?:{strong})[^\n:：=]{{0,40}}?\s(?:{said})\s+){VALUE}"), after_first),
            (format!(r"(?i)((?:{any})\s+)([A-Za-z0-9-]{{4,}})"), with_digit),
            (r"(?i)(<[a-z:_-]*(?:pass|token|key|secret|auth)[a-z:_-]*>)[^<]+(<|$)".into(), between),
            (format!(r"(?i)((?:^|\s)--?[a-z0-9-]*(?:pass(?:word|wd|phrase)?|pwd|secret|token|key|credentials?|auth(?:orization)?|pat|pin|otp|code)[=\s]+){VALUE}"), after_first),
            (format!(r"(?i)(\s(?:-u|--(?:proxy-)?user)[=\s]*){VALUE}"), |c| when(part(c, 0).contains(':'), c)),
            (format!(r"(\b(?:mysql|maria|sshpass|redis|login|zip|unzip|7z|smb|ldap)[a-z-]*\b.*?\s-[paPw]\s*){VALUE}"), after_first),
            (format!(r"(\s-U\s*[^\s%/]+%){VALUE}"), after_first),
            (format!(r"(?i)(\bnet\s+use\b.*?/user:\S+\s+){VALUE}"), after_first),
            (format!(r"(\bopenssl\b.*?\s-k\s+){VALUE}"), after_first),
            (format!(r"(?i)(\b(?:{type_in})\s(?:(?:the|this|your|a)\s)?code:?\s+)(?-i:[A-Z0-9]{{3,}}(?:-[A-Z0-9]{{3,}})+)"), after_first),
            (r"(?i)(\b(?:echo|printf)\s+)[^|]+(\|.*(?:sudo\s+-S|stdin|passwd|login|token))".into(), between),
            (r"(?i)\bbearer\s+\S+".into(), whole),
            (r"\b[A-Za-z0-9]{4,8}(?:-[A-Za-z0-9]{4,8})+\b|\b[A-Z0-9]{8,12}\b".into(), if_code),
            (format!("{RUN}{{16,}}"), if_jumbled),
            (r"\b\d{4}[ -]\d{4}[ -]\d{4}(?:[ -]\d{1,7})?\b|\b\d{3}[ -]\d{3}\b|\b\d{6,}\b".into(), whole),
        ];
        list.into_iter().map(|(p, f)| (Regex::new(&p).unwrap(), f, p.contains(&line))).collect()
    })
}

fn mask_line(line: &str) -> String {
    let named = may_name(line);
    let swapped = rules().iter().filter(|r| named || !r.2).fold(line.to_string(), |s, (find, swap, _)| find.replace_all(&s, *swap).into_owned());
    crate::agent_tools::models::mask_text(&swapped)
}

fn bare(line: &str) -> &str {
    line.trim_matches(|c: char| c.is_whitespace() || "│┃║|".contains(c))
}

fn in_run(c: &char) -> bool {
    c.is_ascii_alphanumeric() || "+/=_.~-".contains(*c)
}

fn asks_below() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r"(?i)(?:{}|{}|{})[^:：]{{0,30}}[:：]\s*$", words("line"), words("strong"), words("value"))).unwrap())
}

fn picks_one() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^(?:[❯›>→]\s*)?\d[.)]\s").unwrap())
}

fn hide_answers_below(lines: &mut [String]) {
    for at in 0..lines.len() {
        if !may_name(&lines[at]) || !asks_below().is_match(bare(&lines[at])) {
            continue;
        }
        let Some(below) = (at + 1..lines.len().min(at + 4)).find(|i| !bare(&lines[*i]).is_empty()) else { continue };
        let answer = bare(&lines[below]).to_string();
        if picks_one().is_match(&answer) {
            continue;
        }
        lines[below] = lines[below].replace(&answer, HIDDEN);
    }
}

fn hide_wrapped(lines: &mut [String]) {
    let (mut carried, mut width) = (false, 0);
    for at in 1..lines.len() {
        let (above, here) = (lines[at - 1].clone(), lines[at].clone());
        let (above, tail) = (bare(&above), bare(&here));
        width = if carried { width } else { above.chars().count() };
        let alone = tail.len() >= 4 && tail.chars().all(|c| in_run(&c));
        let head = &above[above.len() - above.chars().rev().take_while(in_run).count()..];
        let joined = format!("{head}{tail}");
        let split = alone && head.len() >= 8 && mask_line(&joined) != joined;
        if split {
            lines[at - 1] = lines[at - 1].replace(head, HIDDEN);
        }
        let hide = split || alone && (carried || above.chars().count() >= 40 && !above.ends_with('>') && mask_line(above).ends_with('>'));
        if hide {
            lines[at] = lines[at].replace(tail, HIDDEN);
        }
        carried = hide && tail.len() >= width;
    }
}

const NOT_OURS: char = '\u{E000}';
const OURS: char = '\u{E001}';

struct Net {
    marks: Regex,
    word: Regex,
    covered: Regex,
    one_more: Regex,
    label: Regex,
    ends: Regex,
    given: Regex,
    code: Regex,
}

fn net() -> &'static Net {
    static R: OnceLock<Net> = OnceLock::new();
    R.get_or_init(|| {
        let (mark, small) = (words("marks"), format!("{}|{}", words("said"), words("small")));
        let made = |p: String| Regex::new(&p).unwrap();
        Net {
            word: made(format!("(?i)({}|{})|{}", words("line"), words("strong"), words("value"))),
            covered: made(format!(r#"(?i)^{TAIL}(?:\s|[:：=>→»"'`(\[{{\\-]|(?:{small})\b|(?:{}))*{OURS}"#, words("tight"))),
            one_more: made(format!(r#"(?i)^["'`\s]*(?:[,/;、]|(?:{joins})\b)\s*["'`]?[^\s,;"'`:：=<]+["'`]?(?:\s|$|[,/;、])|^["'`)\]}}]*[\p{{L}}\d+/=_.~%$#@!*:\\-]"#, joins = words("joins"))),
            label: made(format!(r"(?i)((?:{line}|{})[^:：]{{0,30}}[:：]\s*(?:[(\[<（].*)?$)|(?:{line}){TAIL}\s*[:：]", words("strong"), line = words("line"))),
            ends: made(format!(r#"(?i)(?:{}|{}|{})[^{OURS}]*{OURS}["'`)\]}}]*$"#, words("line"), words("strong"), words("value"))),
            given: made(format!(r#"^{TAIL}["'`\])]*\s*[:：=>→»]+\s*\S"#)),
            code: made(r"\b(?:[A-Za-z_-]*\d[A-Za-z0-9_-]{3,}|[A-Za-z0-9_-]{3,}\d[A-Za-z0-9_-]*|[A-Z-]{4,})\b".into()),
            marks: made(mark),
        }
    })
}

fn left_open(line: &str) -> bool {
    if !may_name(line) {
        return false;
    }
    let net = net();
    let line = net.marks.replace_all(line, OURS.to_string());
    net.word.captures_iter(&line).any(|c| {
        let rest = &line[c.get(0).map_or(0, |m| m.end())..];
        if let Some(hidden) = net.covered.find(rest) {
            let after = &rest[hidden.end()..];
            let mut others = after.split_whitespace().filter(|w| !w.contains("://")).peekable();
            let only_words = after.starts_with(char::is_whitespace) && others.peek().is_some() && others.all(|w| !w.starts_with(['&', '|', ';', '<', '>', '"', '\'', '-']));
            return only_words || net.one_more.is_match(after);
        }
        let counted = c.get(1).is_some_and(|w| w.as_str().eq_ignore_ascii_case("token")) && rest.starts_with(['s', 'S']);
        c.get(1).is_some() && !counted || net.given.is_match(rest) || c.get(1).is_none() && net.code.is_match(rest)
    })
}

fn foreign() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"[\p{L}\p{M}&&[^\p{ASCII}\p{Han}\p{Bopomofo}\p{Common}]]").unwrap())
}

struct Labels {
    label: Regex,
    everyday: Regex,
    secret: Regex,
    plain: Regex,
    phrase: Regex,
}

fn labels() -> &'static Labels {
    static R: OnceLock<Labels> = OnceLock::new();
    R.get_or_init(|| {
        let made = |p: String| Regex::new(&p).unwrap();
        let everyday = words("plain");
        Labels {
            label: made(r#"([\p{L}\p{M}][^:：=\n]{0,60}?)["'`)\]»”]*\s*[:：=→]+(?:\s+|$|([^\s/\\:]))"#.into()),
            everyday: made(format!(r"(?i)^(?:{everyday})\s*(?:[^\p{{L}}\p{{M}}\s]|$)|(?:^|[^\p{{L}}\p{{M}}]|[\p{{Han}}\p{{Hiragana}}\p{{Katakana}}\p{{Hangul}}\p{{Thai}}])(?:{everyday})\s*(?:\([^)]*\))?$")),
            secret: made(format!("(?i){}", listed("value", false))),
            plain: made(r#"^["'`«“(\[]*(?:[~.]{0,2}/|[A-Za-z]:[\\/]|[a-z]+://|--[a-z]|-[A-Za-z](?:\s|$)|\d{1,3}(?:[^\w]|$)|v?\d+\.\d|[\w@.-]+/[\w@./-]+|[\w-]+\.[a-z]{1,5}(?:[\s,;:)]|$)|<)"#.into()),
            phrase: made(r"^[A-Za-z0-9]{3,10}(?:\s+[A-Za-z0-9]{3,10}){4,}$".into()),
        }
    })
}

fn harmless(value: &str, secret: bool) -> bool {
    let long = value.split_whitespace().count() > 4 && !labels().phrase.is_match(value);
    let spelled = !value.contains(|c: char| c.is_ascii_digit()) && (foreign().is_match(value) || !value.contains(|c: char| c.is_ascii_alphabetic()));
    long || spelled && !secret || labels().plain.is_match(value) || picks_one().is_match(value)
}

fn odd_label(masked: &str) -> bool {
    let (find, lines) = (labels(), masked.lines().map(bare).collect::<Vec<&str>>());
    lines.iter().enumerate().any(|(at, line)| {
        find.label.captures_iter(line).any(|c| {
            let same = line[c.get(2).map_or(c.get(0).map_or(0, |m| m.end()), |m| m.start())..].trim();
            let below = || lines[at + 1..].iter().find(|l| !l.is_empty()).copied().unwrap_or("");
            let secret = find.secret.is_match(part(&c, 1));
            let odd = secret || foreign().is_match(part(&c, 1)) && !find.everyday.is_match(part(&c, 1));
            odd && !harmless(if same.is_empty() { below() } else { same }, secret)
        })
    })
}

fn torn_apart(plain: &str, masked: &str) -> bool {
    let wide = |line: &&str| line.chars().map(|c| if c >= '\u{2E80}' { 2 } else { 1 }).sum::<usize>();
    let (rows, sent): (Vec<&str>, Vec<&str>) = (plain.lines().map(bare).collect(), masked.lines().map(bare).collect());
    let widest = rows.iter().filter(|l| l.contains(char::is_alphanumeric)).map(wide).max().unwrap_or(0);
    let first = |at: usize| rows[at].split_whitespace().next().unwrap_or("");
    let goes_on = |at: usize| !first(at).is_empty() && !rows[at - 1].is_empty() && wide(&rows[at - 1]) + 1 + wide(&first(at)) > widest;
    let (mut at, end) = (0, if widest < 30 { 0 } else { rows.len().min(sent.len()) });
    while at < end {
        let (from, mut whole) = (at, [rows[at].to_string(), rows[at].to_string()]);
        at += 1;
        while at < end && goes_on(at) {
            let glued = first(at).starts_with(|c: char| c.is_ascii_graphic() && !"-&|;<>\\".contains(c));
            for (one, tight) in whole.iter_mut().zip([false, glued]) {
                *one += if tight { "" } else { " " };
                *one += rows[at];
            }
            at += 1;
        }
        let shown = net().marks.replace_all(&sent[from..at].join(" "), " ").into_owned();
        let kept = |one: &String| { let one = mask_line(one); shown.split_whitespace().all(|w| w.len() < 4 || one.contains(w)) };
        if at - from > 1 && !whole.iter().all(kept) {
            return true;
        }
    }
    false
}

pub(super) fn safe(text: &str) -> Option<String> {
    let plain = net().marks.replace_all(&text.replace([NOT_OURS, OURS], ""), |c: &Captures| part(c, 0).replacen('<', &NOT_OURS.to_string(), 1)).into_owned();
    let masked = mask(&plain);
    let below = |at: usize| masked.lines().nth(at + 1).map(bare).filter(|l| !l.is_empty());
    let half = |now: &str, at: usize| net().marks.is_match(now) && net().ends.is_match(&net().marks.replace_all(bare(now), OURS.to_string())) && below(at).is_some_and(|l| !l.contains(' ') && net().marks.replace(l, "") == l);
    let answers = |l: &str| !picks_one().is_match(l) && !(l.ends_with(['?', '？']) && l.contains(' '));
    let asked_below = plain.lines().enumerate().any(|(at, l)| {
        let label = may_name(l).then(|| net().label.captures(bare(l))).flatten();
        label.is_some_and(|c| c.get(1).is_some() || below(at).is_some_and(answers))
    });
    (!asked_below && !odd_label(&masked) && !torn_apart(&plain, &masked) && !masked.lines().enumerate().any(|(at, l)| left_open(bare(l)) || half(l, at))).then(|| masked.replace(NOT_OURS, "<"))
}

pub(super) fn mask(text: &str) -> String {
    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    let mut inside_key = false;
    for line in &mut lines {
        let begins = line.contains("-----BEGIN ");
        let hide = inside_key || begins;
        inside_key = hide && !line.contains("-----END ");
        if hide {
            *line = HIDDEN.into();
        }
    }
    hide_answers_below(&mut lines);
    hide_wrapped(&mut lines);
    lines.iter().map(|l| mask_line(l)).collect::<Vec<_>>().join("\n")
}
