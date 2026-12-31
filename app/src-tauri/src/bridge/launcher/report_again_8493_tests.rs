use super::*;
use std::io::{Read, Write};
use std::time::{Duration, Instant};

const ID: &str = "00000000-0000-0000-0000-000000008493";
const NEXT: &str = "00000000-0000-0000-0000-000000008494";

#[derive(Default)]
struct Back {
    launches: Vec<Value>,
    cancels: Vec<Value>,
    code: u16,
    hang: bool,
    got: Vec<(String, Value)>,
}

fn answer(mut c: std::net::TcpStream, st: &Mutex<Back>) {
    let (mut buf, mut tmp) = (vec![], [0u8; 4096]);
    let whole = loop {
        let n = c.read(&mut tmp).unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&tmp[..n]);
        let text = String::from_utf8_lossy(&buf).to_string();
        let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
        let len = head.to_lowercase().lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
        if body.len() >= len {
            break (head.to_string(), body.to_string());
        }
    };
    let action = whole.0.split("action=").nth(1).unwrap_or("").split([' ', '&']).next().unwrap_or("").to_string();
    let mut s = st.lock().unwrap();
    let (code, out) = if action == "launch_pending" {
        (200, json!({ "launches": std::mem::take(&mut s.launches), "cancels": std::mem::take(&mut s.cancels) }))
    } else {
        s.got.push((action, serde_json::from_str(&whole.1).unwrap_or(Value::Null)));
        (s.code, if s.code == 200 { json!({ "ok": true }) } else { json!({ "error": "not_found" }) })
    };
    let hang = s.hang && code != 200;
    drop(s);
    if hang {
        std::thread::sleep(Duration::from_secs(4));
    }
    if code == 0 {
        return;
    }
    let text = out.to_string();
    let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len());
}

fn backend(code: u16) -> (String, Arc<Mutex<Back>>) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/relay", l.local_addr().unwrap());
    let st = Arc::new(Mutex::new(Back { code, ..Default::default() }));
    let s2 = st.clone();
    std::thread::spawn(move || {
        for c in l.incoming().flatten() {
            let s3 = s2.clone();
            std::thread::spawn(move || answer(c, &s3));
        }
    });
    (url, st)
}

fn launcher(url: &str, dir: &Path) -> Arc<Launcher> {
    let relay = Arc::new(Relay::new(url.into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    Launcher::new(relay, Arc::new(BridgeLog::new(None)), dir.to_path_buf(), Arc::new(SystemEnv { data_dir: dir.to_path_buf(), file: Some(dir.join("launcher.json")), cache: Mutex::new(None) }), Arc::new(|| None)).0
}

fn ask(id: &str) -> Value {
    json!({ "id": id, "requested_by": "U1", "profile": "claude", "name": "T-小文", "cwd": "/x" })
}

fn sent(st: &Mutex<Back>, action: &str) -> Vec<Value> {
    st.lock().unwrap().got.iter().filter(|(a, _)| a == action).map(|(_, b)| b.clone()).collect()
}

async fn pull_until(l: &Arc<Launcher>, st: &Mutex<Back>, action: &str, n: usize) -> Vec<Value> {
    for _ in 0..200 {
        l.pull().await;
        tokio::time::sleep(Duration::from_millis(25)).await;
        if sent(st, action).len() >= n {
            break;
        }
    }
    for _ in 0..4 {
        l.pull().await;
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    sent(st, action)
}

#[tokio::test]
async fn _8493_開窗結果沒送到_壞閘道與送出後斷線都補報_重開也補() {
    for (code, restart) in [(502, false), (0, false), (502, true)] {
        let d = tempfile::tempdir().unwrap();
        let (url, st) = backend(code);
        st.lock().unwrap().launches.push(ask(ID));
        let mut l = launcher(&url, d.path());
        l.pull().await;
        assert_eq!(sent(&st, "launch_result").len(), 1, "{code}");
        if restart {
            l = launcher(&url, d.path());
        }
        st.lock().unwrap().code = 200;
        let got = pull_until(&l, &st, "launch_result", 2).await;
        assert_eq!(got.len(), 2, "{code} {restart}：送到就停：{got:?}");
        assert_eq!(got[0], got[1]);
        assert_eq!((got[1]["id"].as_str(), got[1]["status"].as_str()), (Some(ID), Some("failed")));
    }
}

#[tokio::test]
async fn _8493_取消開窗的結果沒送到也補報() {
    let d = tempfile::tempdir().unwrap();
    let (url, st) = backend(502);
    st.lock().unwrap().cancels.push(json!({ "id": ID, "requested_by": "U1" }));
    let l = launcher(&url, d.path());
    l.pull().await;
    assert_eq!(sent(&st, "launch_cancel_result").len(), 1);
    st.lock().unwrap().code = 200;
    let got = pull_until(&l, &st, "launch_cancel_result", 2).await;
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got[0], got[1]);
}

#[tokio::test]
async fn _8493_同一筆只補最後的結果() {
    let d = tempfile::tempdir().unwrap();
    let (url, st) = backend(502);
    let l = launcher(&url, d.path());
    l.report(&ask(ID), "unconfirmed", "還沒看到").await;
    l.report(&ask(ID), "ok", "已開啟").await;
    st.lock().unwrap().code = 200;
    let got = pull_until(&l, &st, "launch_result", 3).await;
    assert_eq!(got.iter().map(|b| b["status"].as_str().unwrap()).collect::<Vec<_>>(), ["unconfirmed", "ok", "ok"]);
}

#[tokio::test]
async fn _8493_補報卡住時_取件與下一筆照做() {
    let d = tempfile::tempdir().unwrap();
    let (url, st) = backend(502);
    let l = launcher(&url, d.path());
    l.report(&ask(ID), "ok", "已開啟").await;
    st.lock().unwrap().hang = true;
    let t0 = Instant::now();
    l.pull().await;
    for _ in 0..80 {
        if sent(&st, "launch_result").len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(sent(&st, "launch_result").len(), 2, "前提：補報正卡在路上");
    st.lock().unwrap().code = 200;
    st.lock().unwrap().launches.push(ask(NEXT));
    l.pull().await;
    assert_eq!(sent(&st, "launch_result").last().unwrap()["id"], NEXT);
    assert!(t0.elapsed() < Duration::from_secs(3), "{:?}", t0.elapsed());
}

#[tokio::test]
async fn _8860_開新夥伴_問到空的才算沒有待辦_有請求_有叫停_問失敗都不算_結果沒送到另外看得出來() {
    let d = tempfile::tempdir().unwrap();
    let (url, st) = backend(502);
    let l = launcher(&url, d.path());
    assert!(l.pull().await && l.all_sent());
    st.lock().unwrap().cancels.push(json!({ "id": NEXT, "requested_by": "U1" }));
    assert!(!l.pull().await, "有叫停");
    st.lock().unwrap().launches.push(ask(ID));
    assert!(!l.pull().await, "有請求");
    assert!(l.pull().await && !l.all_sent(), "後台沒有新的，可是結果還沒送到");
    st.lock().unwrap().code = 200;
    let t0 = Instant::now();
    while !l.all_sent() {
        assert!(t0.elapsed() < Duration::from_secs(20), "一直沒補報到");
        l.pull().await;
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!launcher("http://127.0.0.1:9/relay", d.path()).pull().await, "問失敗");
}
