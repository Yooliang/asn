use std::sync::atomic::{AtomicU64, Ordering};

pub(super) const CLOSED_PORTS: std::ops::Range<u16> = 20000..32000;

pub(crate) fn closed_port() -> u16 {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let span = u64::from(CLOSED_PORTS.end - CLOSED_PORTS.start);
    let start = u64::from(std::process::id()) * 2_654_435_761 % span;
    let free = |p: u16| ["127.0.0.1", "0.0.0.0"].iter().all(|h| std::net::TcpListener::bind((*h, p)).map(stop_listening).is_ok());
    (0..span)
        .map(|_| CLOSED_PORTS.start + ((start + NEXT.fetch_add(97, Ordering::Relaxed)) % span) as u16)
        .find(|&p| free(p))
        .expect("測試用的關閉埠：整段都被占走了")
}

pub(crate) fn stop_listening(l: std::net::TcpListener) {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let told = unsafe { libc::shutdown(l.as_raw_fd(), libc::SHUT_RDWR) };
        assert!(told == 0 || cfg!(not(target_os = "linux")), "停聽沒有成功：{}", std::io::Error::last_os_error());
    }
    drop(l);
}

fn auto_port_range() -> (u16, u16) {
    std::fs::read_to_string("/proc/sys/net/ipv4/ip_local_port_range")
        .ok()
        .and_then(|s| {
            let mut it = s.split_whitespace().map(str::parse::<u16>);
            Some((it.next()?.ok()?, it.next()?.ok()?))
        })
        .unwrap_or((49152, 65535))
}

#[test]
fn 測試用的關閉埠_不在系統自動配埠的範圍_別的測試綁0號埠搶不走() {
    let (lo, hi) = auto_port_range();
    assert!(CLOSED_PORTS.end <= lo || CLOSED_PORTS.start > hi, "測試用的關閉埠 {CLOSED_PORTS:?} 跟系統自動配埠的範圍 {lo}～{hi} 重疊");
    let ports: Vec<u16> = (0..50).map(|_| closed_port()).collect();
    for &p in &ports {
        assert!(p < lo || p > hi, "{p} 落在系統自動配埠的範圍 {lo}～{hi}，別的測試綁 0 號埠可能拿到它");
    }
    let mut uniq = ports.clone();
    uniq.sort_unstable();
    uniq.dedup();
    assert_eq!(uniq.len(), ports.len(), "同一個測試程序連拿幾次要拿到不同的埠：{ports:?}");
    assert!(std::net::TcpStream::connect(("127.0.0.1", ports[0])).is_err(), "{} 要連不上", ports[0]);
}

#[test]
fn 假後台不再先綁0號埠又放掉_一律改拿測試用的關閉埠() {
    let let_go = regex::Regex::new(r#"bind\((?:"127\.0\.0\.1:0"|\("127\.0\.0\.1",0\))\)\.unwrap\(\)(?:\.local_addr\(\)\.unwrap\(\)\.port\(\)|;(?:let\w+=)?\w+\.local_addr\(\)\.unwrap\(\)\.port\(\)(?:\}|;drop\())"#).unwrap();
    let squeezed = |src: &str| src.split_whitespace().collect::<String>();
    for bad in [
        r#"let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port(); go(port)"#,
        r#"{ let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); l.local_addr().unwrap().port() }"#,
        r#"let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let port = l.local_addr().unwrap().port(); drop(l);"#,
    ] {
        assert!(let_go.is_match(&squeezed(bad)), "{bad}");
    }
    let me = std::path::Path::new(file!()).file_name().unwrap().to_owned();
    let (mut dirs, mut seen) = (vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")], 0);
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(&dir).unwrap() {
            let path = e.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
                continue;
            }
            if path.extension().is_none_or(|x| x != "rs") || path.file_name() == Some(me.as_os_str()) { continue; }
            seen += 1;
            let src = squeezed(&std::fs::read_to_string(&path).unwrap());
            assert!(!let_go.is_match(&src), "{} 又用了「綁 0 號埠拿到號碼就放掉」：放掉之後別的測試可能拿到同一個埠，改用 closed_port()", path.display());
            for host in [r#""127.0.0.1:0""#, r#"("127.0.0.1",0)"#] {
                assert!(!only_for_its_number(&src, host), "{} 有一段綁了 0 號埠，只拿走號碼就放掉：改用 closed_port()", path.display());
            }
        }
    }
    assert!(seen >= 500, "src 只讀到 {seen} 個檔，路徑可能錯了");
}

fn only_for_its_number(squeezed: &str, host: &str) -> bool {
    let next = |after: &str| after.split(';').next().is_some_and(|s| s.contains("port()}") || s.contains("port())}"));
    squeezed.split(&format!("bind({host}).unwrap();")).skip(1).any(next)
}

fn lets_go_of_auto_port(src: &str) -> Vec<String> {
    let closes = |f: &str| f.contains("drop(l);") || f.contains("stop_listening(l);");
    let whole = |f: &&str| closes(f) && ["bind(\"127.0.0.1:0\")", "bind((\"127.0.0.1\", 0))", "= local();"].iter().any(|b| f.contains(b));
    fns(src).filter(whole).map(name_of).collect()
}

fn fns(src: &str) -> impl Iterator<Item = &str> {
    src.split("\nfn ").flat_map(|p| p.split("\nasync fn ")).flat_map(|p| p.split("\npub(super) fn ")).flat_map(|p| p.split("\npub(crate) fn "))
}

fn name_of(f: &str) -> String {
    f.split('(').next().unwrap_or("").to_string()
}

fn only_dropped(src: &str) -> Vec<String> {
    fns(src).filter(|f| f.contains("drop(l);") && ["= to_be_closed();", "closed_port()))"].iter().any(|b| f.contains(b))).map(name_of).collect()
}

#[test]
fn _3031_聽到一半要關掉的假後台_也用測試用的關閉埠() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut seen = 0;
    for dir in ["relay", "bridge/tests"] {
        for e in std::fs::read_dir(src.join(dir)).unwrap() {
            let path = e.unwrap().path();
            if path.extension().is_none_or(|x| x != "rs") || path.ends_with("closed_port_3031_tests.rs") { continue; }
            seen += 1;
            let text = std::fs::read_to_string(&path).unwrap();
            let bad = lets_go_of_auto_port(&text);
            assert!(bad.is_empty(), "{} 的 {bad:?} 關掉之後，別的測試可能拿到同一個埠：改用 closed_port()", path.display());
            let bad = only_dropped(&text);
            assert!(bad.is_empty(), "{} 的 {bad:?} 只關掉自己這一份，別的測試剛好在開子程序時，那個埠還連得上：改用 stop_listening(l)", path.display());
        }
    }
    assert!(seen >= 60, "只讀到 {seen} 個檔，路徑可能錯了");
    assert_eq!(lets_go_of_auto_port("x\nasync fn 甲() {\n    let l = local();\n    drop(l);\n}\nfn 乙() { drop(l); }\n"), ["甲"]);
    assert_eq!(lets_go_of_auto_port("x\nfn 丙() {\n    let l = local();\n    stop_listening(l);\n}\n"), ["丙"]);
    assert_eq!(only_dropped("x\nfn 丁() {\n    let l = to_be_closed();\n    drop(l);\n}\nfn 戊() {\n    let l = to_be_closed();\n    stop_listening(l);\n}\n"), ["丁"]);
    let host = r#""127.0.0.1:0""#;
    assert!(only_for_its_number(r#"letp={letl=bind("127.0.0.1:0").unwrap();l.local_addr().unwrap().port()};"#, host));
    assert!(!only_for_its_number(r#"letl=bind("127.0.0.1:0").unwrap();letp=l.local_addr().unwrap().port();"#, host));
}
