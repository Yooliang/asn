use super::super::acp_policy::clip;
use regex::Regex;
use std::sync::OnceLock;

const CUT: &str = "…";
const RUNNERS: [&str; 8] = ["python", "node", "deno", "ruby", "perl", "php", "bash", "sh"];
const NOWHERE: [&str; 3] = ["/dev/null", "$null", "nul"];
const LINKS_SHOWN: usize = 3;
const WORDS_SHOWN: usize = 2;
const SKIPPED: [&str; 3] = ["cd", "pushd", "popd"];
const BEFORE: [&str; 4] = ["sudo", "env", "time", "nohup"];
const SHELLS: [&str; 8] = ["bash", "sh", "zsh", "dash", "fish", "powershell", "pwsh", "cmd"];
const HAS_WORDS: [&str; 27] = [
    "git", "gh", "npm", "npx", "pnpm", "yarn", "bun", "node", "deno", "cargo", "rustup", "go", "make", "docker", "kubectl", "pip", "pip3", "uv", "poetry", "dotnet", "mvn", "gradle", "gradlew", "apt", "apt-get", "brew",
    "winget",
];

const TWO_WORDS: [&str; 16] = ["run", "compose", "remote", "stash", "worktree", "submodule", "image", "container", "tool", "pr", "issue", "repo", "release", "workflow", "get", "describe"];
const TAKES_VALUE: [&str; 14] = ["-p", "-P", "-a", "-u", "-k", "-w", "-m", "-d", "-H", "-F", "-e", "-s", "-U", "-b"];
const LONG_WORD: usize = 24;
const LONG_NAME: usize = 12;

struct Looks {
    program: Regex,
    file: Regex,
    short: Regex,
    long: Regex,
    word: Regex,
    module: Regex,
    given: Regex,
    host: Regex,
    link: Regex,
    private: Regex,
    code: Regex,
}

fn looks() -> &'static Looks {
    static L: OnceLock<Looks> = OnceLock::new();
    L.get_or_init(|| {
        let words: Vec<String> = serde_json::from_str(include_str!("private-words.json")).expect("private words");
        let made = |p: &str| Regex::new(p).expect("step note rule");
        Looks {
            program: made(r"^(?:[A-Za-z][A-Za-z_.+-]{0,23}|python\d(?:\.\d{1,2})?|pip\d|base64|md5sum|sha\d{1,3}sum|7z)$"),
            file: made(r"(?i)^[\p{L}\p{N}_ ().+-]{1,60}\.(?:py|js|mjs|cjs|ts|tsx|jsx|rs|go|java|kt|swift|c|h|cc|cpp|cs|rb|php|pl|lua|r|sql|sh|bash|zsh|ps1|bat|cmd|html?|css|scss|vue|svelte|md|txt|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|docx?|xlsx?|pptx?|pdf|png|jpe?g|gif|webp|svg|mp[34]|zip|tar|gz|lock|ipynb)$"),
            short: made(r"^-[A-Za-z]{1,2}$"),
            long: made(r"^--?[a-z][a-z-]{1,24}$"),
            word: made(r"^[a-z][a-z:-]{1,19}$"),
            module: made(r"^[a-z_][a-z_.]{0,29}$"),
            given: made(r"^[A-Za-z_][A-Za-z0-9_]*="),
            host: made(r"^[\p{L}\p{N}_.-]{1,80}(?::\d{1,5})?$"),
            link: made(r"(?i)^[a-z][a-z0-9+.-]*://"),
            private: made(&format!("(?i){}", words.join("|"))),
            code: made(r"^(?:[A-Za-z0-9]{3,8}(?:-[A-Za-z0-9]{3,8})+|\d{4,}|[^\s]*\d[^\s]*[A-Za-z][^\s]*|[^\s]*[A-Za-z][^\s]*\d[^\s]*)$"),
        }
    })
}

#[derive(Clone, Debug, PartialEq)]
enum Piece {
    Word(String),
    Link(&'static str),
    Opaque,
}

fn pieces(line: &str) -> Vec<Piece> {
    let (mut out, mut word, mut open, mut inside) = (vec![], String::new(), false, None);
    let mut chars = line.trim().chars().peekable();
    let close = |out: &mut Vec<Piece>, word: &mut String, open: &mut bool| {
        if std::mem::take(open) {
            out.push(Piece::Word(std::mem::take(word)));
        }
    };
    while let Some(c) = chars.next() {
        if c == '\\' && inside != Some('\'') && matches!(chars.peek(), Some('"' | '\'')) {
            out.push(Piece::Opaque);
            return out;
        }
        match (inside, c) {
            (Some(q), _) if c == q => inside = None,
            (Some(_), _) => word.push(c),
            (None, '"' | '\'') => (inside, open) = (Some(c), true),
            (None, '`' | '\n' | '\r' | '<') => {
                close(&mut out, &mut word, &mut open);
                out.push(Piece::Opaque);
                return out;
            }
            (None, '#') if !open => {
                out.push(Piece::Opaque);
                return out;
            }
            (None, '\\') if chars.next_if(|c| matches!(c, ' ' | '\t')).is_some() => {
                open = true;
                word.push(' ');
            }
            (None, '&' | '|' | ';') if open && (word.contains('=') || word.contains("://")) && chars.peek().is_some_and(|c| !c.is_whitespace()) => word.push(c),
            (None, '$') if chars.peek() == Some(&'(') => {
                close(&mut out, &mut word, &mut open);
                out.push(Piece::Opaque);
                return out;
            }
            (None, '>') => {
                let numbered = word.chars().all(|c| c.is_ascii_digit());
                if numbered {
                    (word, open) = (String::new(), false);
                }
                close(&mut out, &mut word, &mut open);
                while chars.next_if_eq(&'>').is_some() {}
                if chars.next_if_eq(&'&').is_some() {
                    while chars.next_if(|c| c.is_ascii_digit()).is_some() {}
                }
            }
            (None, '&' | '|' | ';') => {
                close(&mut out, &mut word, &mut open);
                let twice = c != ';' && chars.next_if_eq(&c).is_some();
                out.push(Piece::Link(match (c, twice) {
                    ('&', true) => " && ",
                    ('|', true) => " || ",
                    ('|', false) => " | ",
                    _ => "; ",
                }));
            }
            (None, _) if c.is_whitespace() => close(&mut out, &mut word, &mut open),
            (None, _) => {
                open = true;
                word.push(c);
            }
        }
    }
    close(&mut out, &mut word, &mut open);
    out
}

fn last_part(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or("")
}

pub fn name(path: &str, most: usize) -> String {
    let l = looks();
    if path.contains(['\n', '\r']) || l.link.is_match(path) && !path.to_lowercase().starts_with("file:") {
        return String::new();
    }
    let name = last_part(path.trim_end_matches(['/', '\\']));
    let odd = name.is_ascii() && name.len() >= LONG_NAME && !l.file.is_match(name) && l.code.is_match(name);
    if odd { String::new() } else { clip(name, most) }
}

fn put(said: &mut Vec<String>, word: &str) {
    if word != CUT || said.last().is_none_or(|w| w != CUT) {
        said.push(word.into());
    }
}

fn one(words: &[Piece], deep: bool) -> Option<String> {
    let l = looks();
    let text = |p: &Piece| if let Piece::Word(w) = p { Some(w.clone()) } else { None };
    let mut rest = words.iter().map(text);
    let program = loop {
        let word = rest.next()?;
        let name = word.as_deref().map(last_part).unwrap_or("").trim_end_matches(".exe").to_string();
        if word.as_deref().is_some_and(|w| l.given.is_match(w)) || BEFORE.contains(&name.as_str()) {
            continue;
        }
        break name;
    };
    if SKIPPED.contains(&program.as_str()) {
        return None;
    }
    if !l.program.is_match(&program) && !l.file.is_match(&program) {
        return Some(CUT.into());
    }
    let rest: Vec<Option<String>> = rest.collect();
    if SHELLS.contains(&program.as_str()) {
        let at = rest.iter().position(|w| w.as_deref().is_some_and(|w| matches!(w.to_lowercase().as_str(), "-c" | "-lc" | "-ic" | "/c" | "/k" | "-command")));
        if let Some(at) = at {
            let inner = rest[at + 1..].iter().map(|w| w.as_deref().unwrap_or("`")).collect::<Vec<_>>().join(" ");
            return Some(if deep { CUT.into() } else { chain(&pieces(&inner), true) });
        }
    }
    let runs = RUNNERS.iter().any(|r| program.starts_with(r));
    let mut said = vec![program.clone()];
    let (mut flag, mut plain) = (None::<String>, 0);
    for word in rest {
        let Some(word) = word else {
            put(&mut said, CUT);
            continue;
        };
        if NOWHERE.contains(&word.as_str()) {
            continue;
        }
        let after = flag.take();
        let name = last_part(&word);
        let secret = after.as_deref().is_some_and(|f| l.private.is_match(f));
        if secret {
            put(&mut said, CUT);
        } else if word.starts_with('-') {
            let (bare, has) = word.split_once('=').map_or((word.as_str(), false), |(n, _)| (n, true));
            let shown = l.short.is_match(bare) || l.long.is_match(bare) && (bare.starts_with("--") || has);
            put(&mut said, if shown { bare } else { CUT });
            if has && shown {
                put(&mut said, CUT);
            }
            flag = (!has).then(|| bare.to_string());
        } else if after.as_deref() == Some("-m") && program.starts_with("python") && l.module.is_match(&word) {
            put(&mut said, &word);
        } else if after.is_none() && l.link.is_match(&word) {
            put(&mut said, &site(&word));
        } else if after.as_deref().is_none_or(|f| !name.contains(' ') && (runs || !TAKES_VALUE.contains(&f))) && l.file.is_match(name) && !(name.contains(' ') && l.private.is_match(name)) {
            put(&mut said, name);
        } else if after.is_none() && plain < WORDS_SHOWN && said.len() == plain + 1 && HAS_WORDS.contains(&program.as_str()) && l.word.is_match(&word) && (plain == 0 || said.last().is_some_and(|w| TWO_WORDS.contains(&w.as_str()))) {
            plain += 1;
            put(&mut said, &word);
        } else {
            put(&mut said, CUT);
        }
    }
    Some(said.join(" "))
}

fn chain(all: &[Piece], deep: bool) -> String {
    let (mut out, mut shown, mut link) = (String::new(), 0, "");
    for part in all.split_inclusive(|p| matches!(p, Piece::Link(_))) {
        let (words, next) = match part.last() {
            Some(Piece::Link(l)) => (&part[..part.len() - 1], *l),
            _ => (part, ""),
        };
        if let Some(said) = one(words, deep) {
            if shown == LINKS_SHOWN {
                return format!("{out}{link}{CUT}");
            }
            out = if shown == 0 { said } else { format!("{out}{link}{said}") };
            shown += 1;
        }
        link = next;
    }
    out
}

fn told(said: String, most: usize) -> String {
    if said.chars().all(|c| c == '…' || c.is_whitespace() || "&|;".contains(c)) { String::new() } else { clip(&said, most) }
}

pub fn command(line: &str, most: usize) -> String {
    told(chain(&pieces(line), false), most)
}

pub fn command_words(words: &[&str], most: usize) -> String {
    told(chain(&words.iter().map(|w| Piece::Word(w.to_string())).collect::<Vec<_>>(), false), most)
}

pub fn site(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let front = rest.split(['/', '\\', '?', '#']).next().unwrap_or("");
    let host = front.rsplit('@').next().unwrap_or("");
    let bare = host.split(':').next().unwrap_or("");
    let real = bare.contains('.') || bare.eq_ignore_ascii_case("localhost");
    let mixed = host.contains(':') && rest.len() > front.len() && rest[front.len()..].contains('@');
    if !real || mixed || !looks().host.is_match(host) {
        return CUT.into();
    }
    let coded = |part: &str| part.split(':').next().is_some_and(|p| p.len() >= LONG_NAME && looks().code.is_match(p));
    host.split('.').map(|part| if coded(part) { CUT } else { part }).collect::<Vec<_>>().join(".")
}

pub fn query(text: &str, most: usize) -> String {
    let l = looks();
    let words: Vec<String> = text.split_whitespace().map(|word| if l.link.is_match(word) { site(word) } else { word.to_string() }).collect();
    if l.private.is_match(&words.join(" ")) {
        return String::new();
    }
    let mut said = vec![];
    for word in words {
        let core = word.trim_matches(|c: char| !c.is_alphanumeric());
        let long = core.is_ascii() && core.len() >= LONG_WORD && !core.contains('_');
        let hide = long || core.chars().count() >= 4 && l.code.is_match(core) || word.contains('@') || word.matches(['/', '\\']).count() > 1;
        put(&mut said, if hide { CUT } else { &word });
    }
    told(said.join(" "), most)
}

#[cfg(test)]
mod tests;
