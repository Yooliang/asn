use super::*;

fn tricky_args() -> Vec<String> {
    ["", r#"{"a":"b c"}"#, r"C:\dir with space\", "下一個", "it's $HOME `x`", "a&b", "c|d", "%PATH%", "<e>^f", "一\n二", ""].iter().map(|s| s.to_string()).collect()
}

#[test]
fn _4974_視窗腳本與手動指令的參數照_windows_命令列規則組() {
    let argv: Vec<String> = std::iter::once("claude.exe".to_string()).chain(tricky_args()).collect();
    let rest = ps_quote(&mux_cmdline(&argv));
    let manual = crate::launch::switch::manual_command_for("windows", r"D:\w", &argv, None);
    let script = build_window_script("t", "claude.exe", &tricky_args());
    for text in [&manual, &script] {
        assert!(text.contains(&format!("ProcessStartInfo 'claude.exe', {rest}")), "{text}");
        assert!(!text.contains("& 'claude.exe'"), "{text}");
    }
    assert!(manual.contains(r"$psi.WorkingDirectory = 'D:\w'"), "{manual}");
}

fn shape(argv: &[&str], path: &str, files: &[&str], avoid_batch: bool) -> String {
    let argv: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
    let is_file = |p: &Path| files.iter().any(|f| p.to_string_lossy().replace('\\', "/").ends_with(f));
    match ps_run(&argv, Some(path), &is_file, avoid_batch) {
        PsRun::Process(lines) => lines[0].replace('\\', "/"),
        PsRun::Call(call) => call.replace('\\', "/"),
    }
}

#[test]
fn _4974_只有_exe_換新開法_其他照舊用呼叫運算子() {
    let args = ["cli", "a&b", "一\n二"];
    assert_eq!(shape(&args, "d", &["d/cli.ps1", "d/cli.cmd"], true), "& 'cli' 'a&b' '一\n二'");
    assert_eq!(shape(&args, "d", &["d/cli.cmd"], true), "& 'cli' 'a&b' '一\n二'");
    assert!(shape(&args, "d", &["d/cli.exe", "d/cli.cmd"], true).contains("ProcessStartInfo 'd/cli.exe'"));
    for line in [shape(&args, "d", &["d/cli.cmd"], true), shape(&args, "d", &["d/cli.cmd"], false)] {
        assert!(!line.contains("cmd.exe"), "{line}");
    }
}

#[test]
fn _4974_沒副檔名的路徑照樣找得到() {
    assert!(shape(&["x/claude", "a"], "", &["x/claude.exe"], true).contains("ProcessStartInfo 'x/claude.exe'"));
    assert_eq!(shape(&["x/claude", "a"], "", &["x/claude.cmd"], false), "& 'x/claude' 'a'");
}

#[test]
fn _4974_原生視窗有同名_ps1_就不走批次檔_手動指令照原樣() {
    let files = ["x/claude.cmd", "x/claude.ps1"];
    assert_eq!(shape(&["x/claude.cmd", "a"], "", &files, true), "& 'x/claude.ps1' 'a'");
    assert_eq!(shape(&["x/claude.cmd", "a"], "", &files, false), "& 'x/claude.cmd' 'a'");
}

#[cfg(windows)]
#[test]
fn _4974_參數回報() {
    let Some(out) = std::env::var_os("TAKEOVER_ARGS_OUT") else { return };
    let got: Vec<String> = std::env::args().skip_while(|a| a != "--").skip(1).collect();
    std::fs::write(out, got.join("\u{1}")).unwrap();
}

#[cfg(windows)]
#[test]
fn _4974_powershell_實跑_手動指令與視窗腳本的參數原樣到達() {
    use crate::nowin::NoWindow;
    let dir = tempfile::tempdir().unwrap();
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let name = concat!(module_path!(), "::_4974_參數回報").split_once("::").unwrap().1.to_string();
    let args: Vec<String> = ["--exact".to_string(), name, "--".to_string()].into_iter().chain(tricky_args()).collect();
    let argv: Vec<String> = std::iter::once(exe.clone()).chain(args.iter().cloned()).collect();
    let manual = crate::launch::switch::manual_command_for("windows", &dir.path().to_string_lossy(), &argv, None);
    let script = build_window_script("t", &exe, &args);
    for (i, text) in [manual, script].iter().enumerate() {
        let out = dir.path().join(format!("got{i}"));
        let status = std::process::Command::new("powershell.exe")
            .no_window()
            .args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encode_ps_command(text)])
            .env("TAKEOVER_ARGS_OUT", &out)
            .current_dir(dir.path())
            .status()
            .unwrap();
        assert!(status.success(), "{text}");
        let got = std::fs::read_to_string(&out).unwrap();
        assert_eq!(got.split('\u{1}').collect::<Vec<_>>(), tricky_args(), "{text}");
    }
}

#[cfg(windows)]
#[test]
fn _4974_powershell_實跑_裸名有_ps1_時特殊字元與換行原樣() {
    use crate::nowin::NoWindow;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("asncli.ps1"), "[IO.File]::WriteAllText($env:TAKEOVER_ARGS_OUT, ($args -join [char]1))").unwrap();
    std::fs::write(dir.path().join("asncli.cmd"), "@exit /b 1\r\n").unwrap();
    let want: Vec<String> = ["a&b", "c|d", "%PATH%", "<e>^f", "一\n二", "後面"].iter().map(|s| s.to_string()).collect();
    let script = build_window_script("t", "asncli", &want);
    let out = dir.path().join("got");
    let path = format!("{};{}", dir.path().display(), std::env::var("PATH").unwrap_or_default());
    let status = std::process::Command::new("powershell.exe")
        .no_window()
        .args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encode_ps_command(&script)])
        .env("TAKEOVER_ARGS_OUT", &out)
        .env("PATH", path)
        .status()
        .unwrap();
    assert!(status.success(), "{script}");
    let got = std::fs::read_to_string(&out).unwrap();
    assert_eq!(got.split('\u{1}').collect::<Vec<_>>(), want, "{script}");
}
