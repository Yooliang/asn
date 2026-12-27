use super::super::*;
use std::sync::{Arc, Mutex as StdMutex};

pub(super) fn http(status: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
}

pub(in super::super) struct Fake {
    pub(in super::super) net: HttpNet,
    hits: Arc<StdMutex<Vec<String>>>,
}

impl Fake {
    pub(in super::super) fn count(&self) -> usize {
        self.hits.lock().unwrap().len()
    }
    pub(in super::super) fn requests(&self) -> String {
        self.hits.lock().unwrap().join("\n---\n")
    }
}

pub(in super::super) fn serve(profile: String, usage: String) -> Fake {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let hits = Arc::new(StdMutex::new(vec![]));
    let h2 = hits.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { break };
            let (profile, usage, h2) = (profile.clone(), usage.clone(), h2.clone());
            std::thread::spawn(move || {
                let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(10)));
                let (mut buf, mut tmp): (Vec<u8>, [u8; 4096]) = (vec![], [0; 4096]);
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut tmp) { Ok(0) | Err(_) => return, Ok(n) => buf.extend_from_slice(&tmp[..n]) }
                }
                let req = String::from_utf8_lossy(&buf).to_string();
                h2.lock().unwrap().push(req.clone());
                let _ = s.write_all(if req.contains("/profile") { &profile } else { &usage }.as_bytes());
                let _ = s.shutdown(std::net::Shutdown::Write);
                while matches!(s.read(&mut tmp), Ok(n) if n > 0) {}
            });
        }
    });
    Fake { net: HttpNet::at(&format!("{base}/api/oauth/profile"), &format!("{base}/api/oauth/usage")), hits }
}

pub(in super::super) fn ok_json(body: &str) -> String {
    http("200 OK", body)
}

pub(in super::super) fn profile_ok(email: &str) -> String {
    http("200 OK", &json!({ "account": { "uuid": "u-1", "email": email }, "organization": { "uuid": "o" } }).to_string())
}

pub(in super::super) fn usage_ok() -> String {
    http(
        "200 OK",
        &json!({
            "five_hour": { "utilization": 38.0, "resets_at": "2026-10-24T14:00:00.123456+00:00" },
            "seven_day": { "utilization": 20, "resets_at": "2026-10-30T00:00:00Z" },
            "seven_day_opus": { "utilization": 99 }
        })
        .to_string(),
    )
}
