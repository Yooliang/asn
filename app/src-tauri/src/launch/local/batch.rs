use std::path::{Path, PathBuf};

const HEAD: &str = "@ECHO off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n";
const PICK_NODE: &str = "\nIF EXIST \"%dp0%\\node.exe\" (\n  SET \"_prog=%dp0%\\node.exe\"\n) ELSE (\n  SET \"_prog=node\"\n  SET PATHEXT=%PATHEXT:;.JS;=;%\n)\n\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\" ";
const TARGET_START: &str = "\"%dp0%\\";
const SWITCHES: [&str; 4] = ["/e:ON", "/v:OFF", "/d", "/c"];
const OPERATORS: [&str; 13] = ["&", "&&", "|", "||", "<", ">", ">>", "1>", "2>", "2>>", "2>&1", ">nul", "2>nul"];

#[derive(Debug, PartialEq)]
pub(super) enum Shim {
    Exe(String),
    Node { flags: Vec<String>, script: String },
}

fn plain(s: &str) -> bool {
    !s.is_empty() && !s.contains(['"', '%', '^', '&', '|', '<', '>', '\n'])
}

pub(super) fn parse_shim(text: &str) -> Option<Shim> {
    let text = text.replace("\r\n", "\n");
    let body = text.strip_prefix(HEAD)?.trim_end_matches('\n');
    if let Some(exe) = body.strip_prefix(TARGET_START).and_then(|b| b.strip_suffix("\"   %*")) {
        return (plain(exe) && exe.to_ascii_lowercase().ends_with(".exe")).then(|| Shim::Exe(exe.to_string()));
    }
    let run = body.strip_prefix(PICK_NODE)?.strip_suffix("\" %*")?;
    let (flags, script) = run.split_once(TARGET_START)?;
    let flags: Vec<String> = flags.split_whitespace().map(String::from).collect();
    (plain(script) && flags.iter().all(|f| plain(f))).then(|| Shim::Node { flags, script: script.to_string() })
}

pub(super) fn is_batch(program: &str) -> bool {
    let low = program.to_ascii_lowercase();
    low.ends_with(".cmd") || low.ends_with(".bat")
}

fn find_on_path(names: &[String], path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    path.unwrap_or("").split(';').filter(|d| !d.is_empty()).find_map(|d| names.iter().map(|n| Path::new(d.trim_matches('"')).join(n)).find(|p| is_file(p)))
}

fn locate(program: &str, path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    let has_dir = program.contains(['\\', '/']);
    let has_extension = Path::new(program).extension().is_some();
    match (has_dir, has_extension) {
        (false, false) => find_on_path(&["exe", "cmd", "bat", "ps1"].map(|e| format!("{program}.{e}")), path, is_file),
        (false, true) => find_on_path(&[program.to_string()], path, is_file),
        _ => Some(PathBuf::from(program)),
    }
}

fn beside(dir: &Path, relative: &str) -> PathBuf {
    relative.split('\\').filter(|s| !s.is_empty()).fold(dir.to_path_buf(), |p, s| p.join(s))
}

fn unshim(program: &str, path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Option<Vec<String>> {
    let file = locate(program, path, is_file)?;
    if !is_batch(&file.to_string_lossy()) {
        return None;
    }
    let shim = parse_shim(&String::from_utf8_lossy(&std::fs::read(&file).ok()?))?;
    let dir = file.parent()?;
    let existing = |relative: &str| Some(beside(dir, relative)).filter(|p| is_file(p)).map(|p| p.to_string_lossy().into_owned());
    match shim {
        Shim::Exe(exe) => Some(vec![existing(&exe)?]),
        Shim::Node { flags, script } => {
            let script = existing(&script)?;
            let node = Some(dir.join("node.exe")).filter(|p| is_file(p)).or_else(|| find_on_path(&["node.exe".to_string()], path, is_file))?;
            Some(std::iter::once(node.to_string_lossy().into_owned()).chain(flags).chain(std::iter::once(script)).collect())
        }
    }
}

pub(super) fn direct(argv: &[String], path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Option<Vec<String>> {
    let behind_cmd = super::script::is_cmd_switch(argv) && argv[1].eq_ignore_ascii_case("/c");
    let at = if behind_cmd { 2 } else { 0 };
    let rest = argv.get(at + 1..)?;
    if behind_cmd && rest.iter().any(|a| OPERATORS.contains(&a.to_ascii_lowercase().as_str())) {
        return None;
    }
    let mut out = unshim(argv.get(at)?, path, is_file)?;
    out.extend(rest.iter().cloned());
    Some(out)
}

pub(super) fn through_cmd(program: &str, args: impl Iterator<Item = String>) -> Vec<String> {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let args: Vec<String> = args.collect();
    if args.iter().any(|a| a.contains(['\r', '\n'])) {
        elog!("[開窗] {program} 是認不出寫法的批次檔，參數裡的換行改成空格帶過去");
    }
    std::iter::once(format!(r"{root}\System32\cmd.exe")).chain(SWITCHES.map(String::from)).chain(std::iter::once(program.to_string())).chain(args).collect()
}

fn quoted(arg: &str) -> String {
    let arg = arg.replace("\r\n", " ").replace(['\r', '\n'], " ");
    let mut out = String::from("\"");
    let mut slashes = 0usize;
    for c in arg.chars() {
        if c == '\\' {
            slashes += 1;
        } else {
            if c == '"' {
                out.extend(std::iter::repeat('\\').take(slashes));
                out.push('"');
            } else if c == '%' {
                out.push_str("%%cd:~,");
            }
            slashes = 0;
        }
        out.push(c);
    }
    out.extend(std::iter::repeat('\\').take(slashes));
    out.push('"');
    out
}

fn bare(arg: &str) -> bool {
    !arg.is_empty() && !arg.ends_with('\\') && arg.chars().all(|c| if c.is_ascii() { c.is_ascii_alphanumeric() || "-_.:+@/\\".contains(c) } else { !c.is_control() && !c.is_whitespace() })
}

pub(super) fn cmd_line(argv: &[String]) -> Option<String> {
    let cmd = argv.first()?.rsplit(['\\', '/']).next()?.eq_ignore_ascii_case("cmd.exe");
    if !cmd || argv.len() < 6 || argv[1..5] != SWITCHES {
        return None;
    }
    let words: Vec<String> = argv[5..].iter().enumerate().map(|(i, a)| if i > 0 && bare(a) { a.clone() } else { quoted(a) }).collect();
    Some(format!("{} \"{}\"", SWITCHES.join(" "), words.join(" ")))
}

pub(super) fn behind_cmd_c_line(argv: &[String]) -> Option<String> {
    if !super::script::is_cmd_switch(argv) || !argv[1].eq_ignore_ascii_case("/c") {
        return None;
    }
    let program = argv.get(2)?;
    if !is_batch(program) || argv[3..].iter().any(|a| OPERATORS.contains(&a.to_ascii_lowercase().as_str())) {
        return None;
    }
    let full: Vec<String> = std::iter::once("cmd.exe".to_string()).chain(SWITCHES.map(String::from)).chain(argv[2..].iter().cloned()).collect();
    cmd_line(&full)
}
