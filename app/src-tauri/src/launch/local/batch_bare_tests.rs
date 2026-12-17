use super::batch::cmd_line;

fn line(args: &[&str]) -> String {
    let mut argv: Vec<String> = ["cmd.exe", "/e:ON", "/v:OFF", "/d", "/c", r"C:\x\my cli.cmd"].iter().map(|s| s.to_string()).collect();
    argv.extend(args.iter().map(|s| s.to_string()));
    cmd_line(&argv).unwrap()
}

#[test]
fn _5036_ordinary_args_carry_no_quotes() {
    assert_eq!(line(&["--model", "opus"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" --model opus""#);
    assert_eq!(line(&["--add-dir", r"D:\work\proj", "--model=a,b:c+d@e/f"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" --add-dir D:\work\proj "--model=a,b:c+d@e/f"""#);
    assert_eq!(line(&["--model", "claude:opus+4@a/b.c_d"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" --model claude:opus+4@a/b.c_d""#);
    assert_eq!(line(&["中文"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" 中文""#);
}

#[test]
fn _5036_args_that_need_it_stay_quoted() {
    for a in ["a b", "a&b", "a|b", "a<b", "a>b", "a^b", "a!b", "a(b)", "a;b", "a*b", "a?b", "a$b", "a#b", "a'b", "\u{3000}x"] {
        assert!(line(&[a]).contains(&format!(" \"{}", a)), "{a:?}");
    }
    assert_eq!(line(&["", r"x\", "q\"q"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "" "x\\" "q""q"""#);
    assert_eq!(line(&["a b", "c"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "a b" c""#);
}

#[test]
fn _5036_batch_separator_equals_gets_quotes() {
    assert_eq!(line(&["--a=b"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "--a=b"""#);
}

#[test]
fn _5036_batch_separator_semicolon_gets_quotes() {
    assert_eq!(line(&["a;b"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "a;b"""#);
}

#[test]
fn _5036_batch_separator_comma_gets_quotes() {
    assert_eq!(line(&["x,y"]), r#"/e:ON /v:OFF /d /c ""C:\x\my cli.cmd" "x,y"""#);
}
