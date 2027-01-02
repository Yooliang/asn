use super::*;
use crate::nowin::NoWindow;
use std::os::unix::fs::PermissionsExt;

fn script(dir: &Path, file: &str, body: &str) -> PathBuf {
    let p = dir.join(file);
    let draft = dir.join(format!("{file}.draft"));
    std::fs::write(&draft, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&draft, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(Command::new("cp").arg(&draft).arg(&p).no_window().status().unwrap().success());
    p
}

fn read_soon(p: &Path) -> String {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(60) {
        if let Some(s) = std::fs::read_to_string(p).ok().filter(|s| s.ends_with("|\n")) {
            return s;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    String::new()
}

#[test]
fn _3052_每種終端機用它收得下的寫法() {
    let run = |terminal: &str| TERMINALS.iter().find(|(program, _)| *program == terminal).map(|(_, r)| *r);
    assert_eq!(run("xfce4-terminal"), Some("-x"), "它的 -e 只收一個字串，後面的會被當成看不懂的選項");
    assert_eq!(run("mate-terminal"), Some("-x"));
    assert_eq!((run("gnome-terminal"), run("ptyxis")), (Some("--"), Some("--")));
    for terminal in ["x-terminal-emulator", "konsole", "xterm"] {
        assert_eq!(run(terminal), Some("-e"), "{terminal}");
    }
}

#[test]
fn _3052_第一種開不起來就換下一種() {
    let d = tempfile::tempdir().unwrap();
    let got = d.path().join("got");
    let tool = script(d.path(), "my tool", &format!("printf '%s|' \"$@\" > '{0}.tmp'; echo >> '{0}.tmp'; mv '{0}.tmp' '{0}'", got.display()));
    let bad = script(d.path(), "bad", "echo 'Unknown option \"-lc\"' >&2\nexit 1");
    let good = script(d.path(), "good", "shift\nexec \"$@\"");
    let gone = d.path().join("gone");
    let args = ["login".to_string(), "a b".to_string(), "$HOME".to_string()];
    assert!(open_with([(gone, "-e"), (bad.clone(), "-e"), (good, "-x")].into_iter(), &tool.to_string_lossy(), &args));
    assert_eq!(read_soon(&got), "login|a b|$HOME|\n", "路徑有空白、參數有空白或 $ 都原樣交過去");
    assert!(!open_with([(bad, "-e")].into_iter(), "codex", &[]));
}

#[test]
fn _3052_交給背景服務就結束的終端機算開好了() {
    let d = tempfile::tempdir().unwrap();
    let quick = script(d.path(), "quick", "exit 0");
    assert!(open_with([(quick, "--")].into_iter(), "codex", &[]));
}

#[test]
fn _3052_都開不了就寫出要輸入什麼() {
    assert_eq!(by_hand("/home/me/.local/bin/grok", &["login".to_string()]), "ASN 開不了這台電腦的終端機。請自己開一個終端機，輸入「grok login」登入。");
    assert_eq!(by_hand("codex", &[]), "ASN 開不了這台電腦的終端機。請自己開一個終端機，輸入「codex」登入。");
}
