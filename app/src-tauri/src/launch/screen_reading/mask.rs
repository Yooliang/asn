use regex::Regex;
use std::sync::OnceLock;

struct Rules {
    known_key: Regex,
    url_login: Regex,
    url_query: Regex,
    said: Regex,
    device_code: Regex,
    digits: Regex,
}

fn said_words(which: &str) -> String {
    let all: serde_json::Value = serde_json::from_str(include_str!("secret-words.json")).unwrap_or_default();
    all[which].as_array().into_iter().flatten().filter_map(|w| w.as_str()).collect::<Vec<_>>().join("|")
}

fn rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| Rules {
        known_key: Regex::new(r"\b(?:sk-|[sprk]k_|gh[opsu]_|github_pat_|glpat-|xox[abprs]-|hf_|npm_|eyJ|AIza|AKIA|ASIA)[-_A-Za-z0-9.]{8,}").unwrap(),
        url_login: Regex::new(r"(?i)\b([a-z][a-z0-9+.-]*://)[^\s/@]+@").unwrap(),
        url_query: Regex::new(r"(?i)\b(https?://[^\s?#]+)[?#]\S+").unwrap(),
        said: Regex::new(&format!(r"(?i)({})(\s*(?:{}|[:\u{{ff1a}}=])\s*)(\S+)", said_words("names"), said_words("links"))).unwrap(),
        device_code: Regex::new(r"\b[A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})+\b").unwrap(),
        digits: Regex::new(r"\b\d{6,}\b").unwrap(),
    })
}

const HIDDEN: &str = "<hidden>";

fn mask_line(line: &str) -> String {
    let r = rules();
    let s = r.known_key.replace_all(line, HIDDEN);
    let s = r.url_login.replace_all(&s, format!("${{1}}{HIDDEN}@"));
    let s = r.url_query.replace_all(&s, "${1}");
    let s = r.said.replace_all(&s, format!("${{1}}${{2}}{HIDDEN}"));
    let s = crate::agent_tools::models::mask_text(&s);
    let s = r.device_code.replace_all(&s, |c: &regex::Captures| if c[0].bytes().any(|b| b.is_ascii_digit()) { HIDDEN.to_string() } else { c[0].to_string() });
    r.digits.replace_all(&s, HIDDEN).into_owned()
}

pub(super) fn mask(text: &str) -> String {
    let mut inside_key = false;
    let mut out = Vec::new();
    for line in text.lines() {
        let begins = line.contains("-----BEGIN ");
        let hide = inside_key || begins;
        inside_key = (inside_key || begins) && !line.contains("-----END ");
        out.push(if hide { HIDDEN.to_string() } else { mask_line(line) });
    }
    out.join("\n")
}
