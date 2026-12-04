use super::*;

fn run(argv: &[&str], nonce: &str, remove: &[String]) -> (String, i32) {
    let argv: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
    let w = mux_wrapped_argv_sh(&argv, nonce, remove);
    let o = Command::new(&w[0]).args(&w[1..]).env("ASN_TEST_SECRET", "x").stdin(Stdio::null()).output().unwrap();
    (String::from_utf8_lossy(&o.stdout).into_owned(), o.status.code().unwrap_or(-1))
}

#[test]
fn sh_包殼_參數含空白_單引號_錢字號_反引號_換行_原樣傳進去() {
    let args = ["a b", "it's", "$HOME", "`id`", "x\ny", "", "\"q\"", "a;b&c|d"];
    let mut argv = vec!["printf", "[%s]"];
    argv.extend(args);
    let (out, code) = run(&argv, "n0nce", &[]);
    assert_eq!(code, 0);
    let want: String = args.iter().map(|a| format!("[{a}]")).collect();
    assert!(out.starts_with(&want), "{out:?}");
    assert!(out.contains("[asn-exit n0nce 0]"), "{out:?}");
}

#[test]
fn sh_包殼_腳本文字不含原指令_沒辦法被注入() {
    let w = mux_wrapped_argv_sh(&["echo".to_string(), "$(touch /tmp/asn-x)'; rm -rf /; '".to_string()], "abc", &[]);
    assert_eq!(&w[..2], ["/bin/sh", "-c"]);
    assert!(!w[2].contains("touch") && !w[2].contains("rm -rf"), "{}", w[2]);
    assert_eq!(&w[3..5], ["asn-wrap", "echo"]);
    assert!(w[5].contains("rm -rf"), "原指令在位置參數裡，原樣");
}

#[test]
fn sh_包殼_結束碼印在標記裡_解析程式認得() {
    for (cmd, want) in [(vec!["sh", "-c", "exit 3"], 3), (vec!["true"], 0), (vec!["sh", "-c", "exit 255"], 255), (vec!["/no/such/prog"], 127)] {
        let (out, code) = run(&cmd, "f00d", &[]);
        assert_eq!(code, want, "{cmd:?}");
        assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "f00d"), Some(want), "{cmd:?} {out:?}");
        assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "other"), None, "暗號不符不算");
    }
}

#[test]
fn sh_包殼_程式被信號結束_結束碼是_128_加信號() {
    let (out, _) = run(&["sh", "-c", "kill -TERM $$"], "abc1", &[]);
    assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "abc1"), Some(143), "{out:?}");
}

#[test]
fn sh_包殼_要移除的環境變數拿掉_名字不合法的略過() {
    let remove = vec!["ASN_TEST_SECRET".to_string(), "bad name; echo pwn".to_string(), "1X".to_string(), String::new()];
    let (out, _) = run(&["sh", "-c", "printf 'v=[%s]' \"${ASN_TEST_SECRET-unset}\""], "abc2", &remove);
    assert!(out.contains("v=[unset]"), "{out:?}");
    assert!(!out.contains("pwn"), "{out:?}");
}

#[test]
fn sh_包殼_暗號只留英數字() {
    let w = mux_wrapped_argv_sh(&["true".to_string()], "a'b;c d", &[]);
    assert!(w[2].contains("[asn-exit abcd %s]"), "{}", w[2]);
}
