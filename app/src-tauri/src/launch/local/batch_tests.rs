use super::batch::{cmd_line, parse_shim, Shim};
use super::*;
use std::path::Path;

const CODEX: &str = include_str!("shim_fixtures/codex.cmd.txt");
const PI: &str = include_str!("shim_fixtures/pi.cmd.txt");
const CLAUDE: &str = include_str!("shim_fixtures/claude.cmd.txt");
const FLAGGED: &str = include_str!("shim_fixtures/flagged.cmd.txt");
const ENVSET: &str = include_str!("shim_fixtures/envset.cmd.txt");

fn tricky() -> Vec<String> {
    ["", "a b", r#"{"a":"b c"}"#, r"C:\dir with space\", "中文", "a&b", "c|d", "%PATH%", "<e>^f", "!x!", "一\n二"].iter().map(|s| s.to_string()).collect()
}

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn with(head: &[&str], tail: &[String]) -> Vec<String> {
    strings(head).into_iter().chain(tail.iter().cloned()).collect()
}

fn touch(dir: &Path, relative: &str, text: &str) -> String {
    let p = relative.split('/').fold(dir.to_path_buf(), |p, s| p.join(s));
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(&p, text).unwrap();
    p.to_string_lossy().into_owned()
}

fn resolved(argv: &[String], dir: &Path) -> Vec<String> {
    resolve_for_wrap(argv, Some(&dir.to_string_lossy()), &|p| p.is_file())
}

#[test]
fn _5036_npm_啟動檔的實際寫法認得出來() {
    let node = |script: &str, flags: &[&str]| Some(Shim::Node { flags: strings(flags), script: script.into() });
    assert_eq!(parse_shim(CODEX), node(r"node_modules\@openai\codex\bin\codex.js", &[]));
    assert_eq!(parse_shim(PI), node(r"node_modules\@mariozechner\pi-coding-agent\dist\cli.js", &[]));
    assert_eq!(parse_shim(FLAGGED), node(r"node_modules\flagged\cli.js", &["--no-warnings"]));
    assert_eq!(parse_shim(CLAUDE), Some(Shim::Exe(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe".into())));
    assert_eq!(parse_shim(&CODEX.replace("\r\n", "\n")), parse_shim(CODEX));
}

#[test]
fn _5036_多做別的事的啟動檔不當成認得() {
    assert_eq!(parse_shim(ENVSET), None);
    assert_eq!(parse_shim(&format!("{CODEX}echo done\r\n")), None);
    assert_eq!(parse_shim(&CODEX.replace("SETLOCAL", "SETLOCAL\r\nSET X=1")), None);
    assert_eq!(parse_shim("@echo off\r\nnode x.js %*\r\n"), None);
}

#[test]
fn _5036_啟動檔改成直接跑_node_參數原樣() {
    let dir = tempfile::tempdir().unwrap();
    touch(dir.path(), "codex.cmd", CODEX);
    let script = touch(dir.path(), "node_modules/@openai/codex/bin/codex.js", "");
    let node = touch(dir.path(), "node.exe", "");
    let cmd = dir.path().join("codex.cmd").to_string_lossy().into_owned();
    for first in ["codex", "codex.cmd", cmd.as_str()] {
        assert_eq!(resolved(&with(&[first], &tricky()), dir.path()), with(&[&node, &script], &tricky()), "{first}");
    }
}

#[test]
fn _5036_啟動檔指到_exe_就直接跑那支() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "claude.cmd", CLAUDE);
    let exe = touch(dir.path(), "node_modules/@anthropic-ai/claude-code/bin/claude.exe", "");
    assert_eq!(resolved(&with(&[&cmd], &tricky()), dir.path()), with(&[&exe], &tricky()));
}

#[test]
fn _5036_pi_的對話檔路徑原樣帶到() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "pi.cmd", PI);
    let script = touch(dir.path(), "node_modules/@mariozechner/pi-coding-agent/dist/cli.js", "");
    let node = touch(dir.path(), "node.exe", "");
    let tail = strings(&["--session", r"C:\Users\A & B (x)\%TEMP%\s^1.jsonl"]);
    assert_eq!(resolved(&with(&[&cmd], &tail), dir.path()), with(&[&node, &script], &tail));
}

#[test]
fn _5036_cmd_c_後面是_npm_啟動檔也直接跑() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "codex.cmd", CODEX);
    let script = touch(dir.path(), "node_modules/@openai/codex/bin/codex.js", "");
    let node = touch(dir.path(), "node.exe", "");
    let got = resolved(&with(&["cmd.exe", "/c", &cmd], &tricky()), dir.path());
    assert_eq!(got, with(&[&node, &script], &tricky()));
}

#[test]
fn _5036_cmd_c_的其他用法照原樣() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "codex.cmd", CODEX);
    let other = touch(dir.path(), "mine.cmd", "@echo off\r\n");
    touch(dir.path(), "node_modules/@openai/codex/bin/codex.js", "");
    touch(dir.path(), "node.exe", "");
    for argv in [
        strings(&["cmd.exe", "/c", "set", r"CLAUDE_CONFIG_DIR=D:\c&&", "claude"]),
        strings(&["cmd.exe", "/k", &cmd]),
        strings(&["cmd.exe", "/c", &cmd, "&&", "pause"]),
        strings(&["cmd.exe", "/c", &other, "x"]),
        strings(&["cmd.exe", "/c"]),
    ] {
        assert_eq!(resolved(&argv, dir.path()), argv);
    }
}

#[test]
fn _5036_認不出的批次檔把參數逐個包好交給_cmd() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "my cli.cmd", "@echo off\r\nthing.exe %*\r\n");
    let args = strings(&["", "a&b", r#"q"q"#, "%PATH%", "一\r\n二", r"tail\"]);
    let got = resolved(&with(&[&cmd], &args), dir.path());
    assert!(got[0].ends_with(r"\System32\cmd.exe"), "{got:?}");
    let want = format!(r#"/e:ON /v:OFF /d /c ""{cmd}" "" "a&b" "q""q" "%%cd:~,%PATH%%cd:~,%" "一 二" "tail\\"""#);
    assert_eq!(mux_cmdline(&got), want);
    let wrapped = mux_wrapped_argv(&got, "abc", None);
    let script = crate::launch::switch::decoded_ps_command(&win_cmdline(&wrapped)).unwrap();
    assert!(script.contains(&ps_quote(&want)), "{script}");
}

#[test]
fn _5036_不是批次檔的命令列不套批次檔寫法() {
    assert_eq!(cmd_line(&strings(&["cmd.exe", "/c", "exit"])), None);
    assert_eq!(cmd_line(&strings(&["claude.exe", "/e:ON", "/v:OFF", "/d", "/c", "x"])), None);
    assert_eq!(mux_cmdline(&strings(&["claude.exe", "a b"])), "\"a b\"");
}

#[test]
fn _5036_原生視窗與手動指令遇到_npm_啟動檔也直接跑() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = touch(dir.path(), "claude.cmd", CLAUDE);
    let exe = touch(dir.path(), "node_modules/@anthropic-ai/claude-code/bin/claude.exe", "");
    for avoid_batch in [true, false] {
        match ps_run(&with(&[&cmd], &tricky()), None, &|p| p.is_file(), avoid_batch) {
            PsRun::Process(lines) => assert!(lines[0].contains(&format!("ProcessStartInfo {}, {}", ps_quote(&exe), ps_quote(&mux_cmdline(&with(&[&exe], &tricky()))))), "{}", lines[0]),
            PsRun::Call(call) => panic!("{call}"),
        }
    }
}

#[cfg(windows)]
fn ran_through_wrapper(argv: &[String], dir: &Path) -> Vec<String> {
    use crate::nowin::NoWindow;
    let out = dir.join("got");
    let wrapped = mux_wrapped_argv(&resolved(argv, dir), "abc", None);
    let status = std::process::Command::new(&wrapped[0]).no_window().args(&wrapped[1..]).env("TAKEOVER_ARGS_OUT", &out).current_dir(dir).status().unwrap();
    assert!(status.success());
    std::fs::read_to_string(&out).unwrap().split('\u{1}').map(String::from).collect()
}

#[cfg(windows)]
fn reporter() -> Vec<String> {
    let name = concat!(module_path!(), "::_5036_參數回報").split_once("::").unwrap().1.to_string();
    vec!["--exact".to_string(), name, "--".to_string()]
}

#[cfg(windows)]
#[test]
fn _5036_參數回報() {
    let Some(out) = std::env::var_os("TAKEOVER_ARGS_OUT") else { return };
    let got: Vec<String> = std::env::args().skip_while(|a| a != "--").skip(1).collect();
    std::fs::write(out, got.join("\u{1}")).unwrap();
}

#[cfg(windows)]
#[test]
fn _5036_powershell_實跑_npm_啟動檔的參數原樣到達() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("node_modules").join("@anthropic-ai").join("claude-code").join("bin").join("claude.exe");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
    let cmd = touch(dir.path(), "claude.cmd", CLAUDE);
    for head in [vec![cmd.clone()], strings(&["cmd.exe", "/c", &cmd])] {
        let argv: Vec<String> = head.into_iter().chain(reporter()).chain(tricky()).collect();
        assert_eq!(ran_through_wrapper(&argv, dir.path()), tricky(), "{argv:?}");
    }
}

#[cfg(windows)]
#[test]
fn _5036_powershell_實跑_認不出的批次檔參數原樣_換行變空格() {
    let dir = tempfile::tempdir().unwrap();
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let cmd = touch(dir.path(), "my cli.cmd", &format!("@echo off\r\n\"{exe}\" %*\r\n"));
    let argv: Vec<String> = std::iter::once(cmd).chain(reporter()).chain(tricky()).collect();
    let want: Vec<String> = tricky().iter().map(|a| a.replace('\n', " ")).collect();
    assert_eq!(ran_through_wrapper(&argv, dir.path()), want);
}

#[test]
fn _699_cmd_c_後面是批次檔時參數特殊字元逐個包好() {
    let argv = strings(&["cmd.exe", "/c", r"C:\x\my cli.cmd", "", "a&b", "c|d", "%PATH%", "<e>^f", r"tail\"]);
    assert_eq!(mux_cmdline(&argv), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "" "a&b" "c|d" "%%cd:~,%PATH%%cd:~,%" "<e>^f" "tail\\"""#);
    assert_eq!(mux_cmdline(&strings(&["cmd.exe", "/c", r"C:\x\claude.cmd", "&&", "pause"])), r#"/c "C:\x\claude.cmd && pause""#);
    assert_eq!(mux_cmdline(&strings(&["cmd.exe", "/k", r"C:\x\claude.cmd", "a&b"])), r#"/k "C:\x\claude.cmd a&b""#);
    assert_eq!(mux_cmdline(&strings(&["cmd.exe", "/c", "echo", "a&b"])), r#"/c "echo a&b""#);
}
