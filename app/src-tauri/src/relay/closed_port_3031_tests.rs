use std::sync::atomic::{AtomicU64, Ordering};

pub(super) const CLOSED_PORTS: std::ops::Range<u16> = 20000..32000;

pub(crate) fn closed_port() -> u16 {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let span = u64::from(CLOSED_PORTS.end - CLOSED_PORTS.start);
    let start = u64::from(std::process::id()) * 2_654_435_761 % span;
    let free = |p: u16| ["127.0.0.1", "0.0.0.0"].iter().all(|h| std::net::TcpListener::bind((*h, p)).is_ok());
    (0..span)
        .map(|_| CLOSED_PORTS.start + ((start + NEXT.fetch_add(97, Ordering::Relaxed)) % span) as u16)
        .find(|&p| free(p))
        .expect("測試用的關閉埠：整段都被占走了")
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
        }
    }
    assert!(seen >= 500, "src 只讀到 {seen} 個檔，路徑可能錯了");
}
