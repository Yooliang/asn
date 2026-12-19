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
    AUTHORIZE_PATHS.iter().any(|p| rest[at..].strip_prefix(p).is_some_and(|after| after.is_empty() || after.starts_with(['?', '#', '/'])))
}

fn is_official_authorize_url(row: &str) -> bool {
    row.starts_with(URL_SCHEME) && valid_login_link(row) && path_is_authorize(row)
}

fn wrong_code_rows(rows: &[&str]) -> bool {
    match rows {
        [] => true,
        [head, tail] => head.trim_start_matches(['✘', ' ']).starts_with(WRONG_HEAD) && tail.starts_with(WRONG_TAIL),
        _ => false,
    }
}

pub(super) fn is_login_code_page(lines: &[&str]) -> bool {
    let rows: Vec<&str> = lines.iter().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
    let Some((footer, body)) = rows.split_last() else { return false };
    if !FOOTER_HEADS.iter().any(|f| footer.starts_with(f)) {
        return false;
    }
    let Some(paste) = body.iter().rposition(|r| r.starts_with(PASTE_HEAD)) else { return false };
    if paste < 2 || (paste >= 3 && body[paste - 3].starts_with(TITLE) && body[paste - 3] != TITLE) || !body[paste - 2].starts_with(BROWSER_HEAD) || !is_official_authorize_url(body[paste - 1]) {
        return false;
    }
    let same_line = body[paste][PASTE_HEAD.len()..].trim_start().starts_with(INPUT_MARK);
    let after = &body[paste + 1..];
    if same_line {
        return wrong_code_rows(after);
    }
    after.split_first().is_some_and(|(input, rest)| input.starts_with(INPUT_MARK) && wrong_code_rows(rest))
}
