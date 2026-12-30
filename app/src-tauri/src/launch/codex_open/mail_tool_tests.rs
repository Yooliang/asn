use super::*;

const CLI_WIN: &str = r"\\?\C:\Users\小明\AppData\Local\ASN\asn-cli.exe";
const VALUE_WIN: &str = "mcp_servers.asn_mail={command='C:/Users/小明/AppData/Local/ASN/asn-cli.exe',args=['codex-mail'],env_vars=['CODEX_HOME','ASN_HOME','ASN_RELAY_ID','ASN_RELAY_URL'],default_tools_approval_mode='approve'}";

fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

fn added(command: &str, args: &[&str], cli: Option<&str>) -> (Vec<String>, usize) {
    let mut a = sv(args);
    let logs = std::cell::RefCell::new(0);
    add_mail_tool(&mut a, command, cli.map(Path::new), Path::new("/nowhere"), &|_| *logs.borrow_mut() += 1);
    (a, logs.into_inner())
}

#[test]
fn _7814_寄信工具插在_resume_前面_windows_路徑去掉前綴() {
    let (a, logs) = added("cmd.exe", &["/c", "codex.cmd", "-a", "on-request", "resume", "t-1"], Some(CLI_WIN));
    assert_eq!(a, sv(&["/c", "codex.cmd", "-a", "on-request", "-c", VALUE_WIN, "resume", "t-1"]));
    assert_eq!(logs, 0);
}

#[test]
fn _7814_字串形包進整串命令_設定解得開() {
    let (a, _) = added("/bin/sh", &["-lc", "/usr/bin/codex -a on-request resume t-1"], Some("/opt/asn/asn-cli"));
    let words = crate::launch::switch::parse_cmdline(&a[1].replace('\'', "\""));
    assert!(a[1].ends_with(" resume t-1") && words.iter().any(|w| w == "-c"), "{a:?}");
    let value = VALUE_WIN.replace("C:/Users/小明/AppData/Local/ASN/asn-cli.exe", "/opt/asn/asn-cli");
    assert!(a[1].contains(&crate::launch::profiles::shell_quote(&value)), "{a:?}");
    let table: toml::Table = toml::from_str(&value).unwrap();
    let server = &table["mcp_servers"]["asn_mail"];
    assert_eq!(server["command"].as_str(), Some("/opt/asn/asn-cli"));
    assert_eq!(server["args"][0].as_str(), Some("codex-mail"));
}

#[test]
fn _7814_使用者自己寫過_找不到程式_路徑放不進去_都不加() {
    let own = ["-c", "mcp_servers.asn_mail.enabled=false", "resume", "t"];
    assert_eq!(added("codex", &own, Some("/opt/asn-cli")), (sv(&own), 0));
    for (args, cli) in [(vec!["resume", "t"], None), (vec!["resume", "t"], Some("/a'b/asn-cli")), (vec!["/c", r"C:\Program Files\codex.cmd", "resume", "t"], Some(r"C:\Users\A B\asn-cli.exe"))] {
        assert_eq!(added("cmd.exe", &args, cli), (sv(&args), 1), "{cli:?}");
    }
}

#[test]
fn _7814_使用者的設定檔已經有同名的工具_照他的() {
    let home = tempfile::tempdir().unwrap();
    let run = |text: &str| {
        std::fs::write(home.path().join("config.toml"), text).unwrap();
        let mut a = sv(&["resume", "t"]);
        add_mail_tool(&mut a, "codex", Some(Path::new("/opt/asn-cli")), home.path(), &|_| {});
        a.len()
    };
    assert_eq!(run("[mcp_servers.asn_mail]\ncommand = '/my/own'\n"), 2);
    assert_eq!(run("[mcp_servers.other]\ncommand = '/my/own'\n"), 4);
}
