use super::{profile_ok, serve, usage_ok};

#[test]
fn 假伺服器_請求標頭分段到達_讀完整段才回應_不回錯端點也不斷線() {
    use std::io::{Read, Write};
    let f = serve(profile_ok("a@x.test"), usage_ok());
    let addr = f.net.profile.trim_start_matches("http://").split('/').next().unwrap().to_string();
    let mut s = std::net::TcpStream::connect(&addr).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
    s.write_all(b"GET /api/oauth/pro").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(100));
    s.write_all(b"file HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: close\r\n\r\n").unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    assert!(out.contains("a@x.test"), "分段送的 profile 請求要回 profile，不是 usage：{out}");
    assert_eq!(f.count(), 1);
    assert!(f.requests().contains("/api/oauth/profile"), "記下的請求要是完整標頭：{}", f.requests());
}
