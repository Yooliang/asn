use crate::secret_remote::link::valid_login_link;

const TITLE: &str = "Login";
const BROWSER_HEAD: &str = "Browser didn't open? Use the URL below to sign in";
const PASTE_HEAD: &str = "Paste code here if prompted";
const INPUT_MARK: char = '>';
const WRONG_HEAD: &str = "That doesn't look like the full code.";
const WRONG_TAIL: &str = "Copy all of it, including the # in the middle.";
const FOOTER_HEADS: [&str; 3] = ["esc to go back", "esc to cancel", "esc to continue without logging in"];
const AUTHORIZE_PATHS: [&str; 2] = ["/oauth/authorize", "/cai/oauth/authorize"];
const URL_SCHEME: &str = "https://";

fn path_is_authorize(url: &str) -> bool {
    let Some(rest) = url.strip_prefix(URL_SCHEME) else { return false };
    let Some(at) = rest.find('/') else { return false };
    AUTHORIZE_PATHS.iter().any(|p| rest[at..].strip_prefix(p).is_some_and(|after| after.is_empty() || after.starts_with(['?', '#'])))
}

fn is_official_authorize_url(row: &str) -> bool {
    row.starts_with(URL_SCHEME) && valid_login_link(row) && path_is_authorize(row)
}

fn wrong_state(rows: &[&str]) -> Option<bool> {
    match rows {
        [] => Some(false),
        [head, tail] if head.trim_start_matches(['✘', ' ']).starts_with(WRONG_HEAD) && tail.starts_with(WRONG_TAIL) => Some(true),
        _ => None,
    }
}

fn input_blank(row: &str) -> bool {
    row.strip_prefix(INPUT_MARK).is_some_and(|rest| rest.trim().is_empty())
}

pub struct LoginCodePage {
    pub url: String,
    pub wrong: bool,
    pub input_empty: bool,
}

pub(super) fn parse_login_code_page(lines: &[&str]) -> Option<LoginCodePage> {
    let rows: Vec<&str> = lines.iter().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
    let (footer, body) = rows.split_last()?;
    if !FOOTER_HEADS.iter().any(|f| footer.starts_with(f)) {
        return None;
    }
    let paste = body.iter().rposition(|r| r.starts_with(PASTE_HEAD))?;
    if paste < 2 || (paste >= 3 && body[paste - 3].starts_with(TITLE) && body[paste - 3] != TITLE) || !body[paste - 2].starts_with(BROWSER_HEAD) || !is_official_authorize_url(body[paste - 1]) {
        return None;
    }
    let url = body[paste - 1].to_string();
    let after = &body[paste + 1..];
    let tail = body[paste][PASTE_HEAD.len()..].trim_start();
    if tail.starts_with(INPUT_MARK) {
        return Some(LoginCodePage { url, wrong: wrong_state(after)?, input_empty: input_blank(tail) });
    }
    let (input, rest) = after.split_first()?;
    if !input.starts_with(INPUT_MARK) {
        return None;
    }
    Some(LoginCodePage { url, wrong: wrong_state(rest)?, input_empty: input_blank(input) })
}

pub(super) fn is_login_code_page(lines: &[&str]) -> bool {
    parse_login_code_page(lines).is_some()
}

pub fn login_code_page(text: &str) -> Option<LoginCodePage> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    parse_login_code_page(&lines[..end])
}
