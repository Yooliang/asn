use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const TERMINALS: [(&str, &str); 7] = [
    ("x-terminal-emulator", "-e"),
    ("ptyxis", "--"),
    ("gnome-terminal", "--"),
    ("konsole", "-e"),
    ("xfce4-terminal", "-x"),
    ("mate-terminal", "-x"),
    ("xterm", "-e"),
];
const RUN: &str = "\"$@\"; echo; echo '登入完成後可關閉此視窗。'; exec bash";
const GAVE_UP_AFTER: Duration = Duration::from_millis(1500);

pub(super) fn open(program: &str, args: &[String]) -> Result<(), String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let found = TERMINALS.iter().filter_map(|(file, run)| std::env::split_paths(&path).map(|d| d.join(file)).find(|p| p.is_file()).map(|p| (p, *run)));
    if open_with(found, program, args) {
        return Ok(());
    }
    Err(by_hand(program, args))
}

fn by_hand(program: &str, args: &[String]) -> String {
    let file = Path::new(program).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| program.to_string());
    let line = super::install::unix_login_line(&file, args);
    format!("ASN 開不了這台電腦的終端機。請自己開一個終端機，輸入「{line}」登入。")
}

fn open_with(terminals: impl Iterator<Item = (PathBuf, &'static str)>, program: &str, args: &[String]) -> bool {
    for (terminal, run) in terminals {
        match stays_open(&terminal, run, program, args) {
            Ok(()) => return true,
            Err(why) => elog!("登入用的終端機 {} 沒開起來，換下一種：{why}", terminal.display()),
        }
    }
    false
}

fn stays_open(terminal: &Path, run: &str, program: &str, args: &[String]) -> Result<(), String> {
    let mut cmd = Command::new(terminal);
    let mut child = crate::appimage::clean(&mut cmd)
        .current_dir(crate::identity::home_dir())
        .args([run, "bash", "-lc", RUN, "asn-login", program])
        .args(args)
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let started = Instant::now();
    while started.elapsed() < GAVE_UP_AFTER {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) if s.success() => return Ok(()),
            Some(s) => return Err(s.to_string()),
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    }
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests;
