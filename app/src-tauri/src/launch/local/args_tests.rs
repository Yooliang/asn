use super::*;

fn tricky_args() -> Vec<String> {
    ["", r#"{"a":"b c"}"#, r"C:\dir with space\", "下一個", "it's $HOME `x`", ""].iter().map(|s| s.to_string()).collect()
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

#[test]
fn _4974_批次檔經_cmd_啟動() {
    let argv = vec![r"C:\a b\claude.cmd".to_string(), "x y".to_string()];
    let lines = ps_start_info(&argv, None, &|_| false);
    assert_eq!(lines[0], format!("$psi = New-Object Diagnostics.ProcessStartInfo 'cmd.exe', {}", ps_quote(&mux_cmdline(&["cmd.exe".to_string(), "/c".to_string(), argv[0].clone(), argv[1].clone()]))));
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
