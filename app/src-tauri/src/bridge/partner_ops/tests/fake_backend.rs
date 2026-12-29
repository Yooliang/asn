//! 輪詢測試用的假後端（127.0.0.1）與接上它的 rig。從 `tests.rs` 搬出來（那個檔只能縮不能長）。
use super::*;

#[derive(Default)]
pub(super) struct Srv {
    pub(super) pending_calls: usize,
    pub(super) unsupported: bool,
    pub(super) ops: Vec<Value>,
    pub(super) results: Vec<Value>,
    pub(super) result_code: u16,
    pub(super) notes: Vec<Value>,
    pub(super) mails: Vec<Value>,
    pub(super) no_chat_note: bool,
    pub(super) note_full: bool,
    pub(super) hang_chat_note: bool,
    pub(super) refuse_no_balance: bool,
    pub(super) refused_codes: Vec<&'static str>,
    pub(super) refuse_with: u16,
    pub(super) refused: usize,
}

fn start_srv(st: Arc<Mutex<Srv>>) -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", l.local_addr().unwrap());
    std::thread::spawn(move || {
        let mut held = vec![]; // 握著不回的連線（hang_chat_note）
        for c in l.incoming().flatten() {
            let mut c = c;
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let (head_end, len) = loop {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break (0, 0);
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    break (i + 4, head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0));
                }
            };
            while head_end > 0 && buf.len() < head_end + len {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let body: Value = serde_json::from_slice(&buf[head_end..(head_end + len).min(buf.len())]).unwrap_or(Value::Null);
            let action = head.lines().next().unwrap_or("").split("action=").nth(1).unwrap_or("").split(&['&', ' '][..]).next().unwrap_or("").to_string();
            let mut s = st.lock().unwrap();
            let (code, out) = match action.as_str() {
                "partner_op_pending" => {
                    s.pending_calls += usize::from(body["again"] == true);
                    if s.unsupported {
                        (404, json!({ "error": "unknown_action" }))
                    } else {
                        (200, json!({ "ops": std::mem::take(&mut s.ops) }))
                    }
                }
                "partner_op_result" if s.result_code == HANG => {
                    s.results.push(body);
                    held.push(c);
                    continue;
                }
                "partner_op_result" => {
                    s.results.push(body);
                    match s.result_code {
                        0 => (200, json!({ "ok": true })),
                        code => (code, json!({ "error": "not_found" })),
                    }
                }
                "chat_note" if s.hang_chat_note => {
                    held.push(c);
                    continue;
                }
                "chat_note" if s.note_full => (200, json!({ "ok": true, "notify": "rate_limited" })),
                "chat_note" if s.refused_codes.iter().any(|c| body["code"] == *c) => {
                    s.refused += 1;
                    match s.refuse_with {
                        0 => (400, json!({ "error": "bad_request" })),
                        code => (code, json!({ "error": "internal" })),
                    }
                }
                "chat_note" if !s.no_chat_note => {
                    s.notes.push(body);
                    (200, json!({ "ok": true, "notify": "sent", "id": "00000000-0000-0000-0000-000000003163" }))
                }
                "compact_notice" if s.refuse_no_balance && body["kind"] == "remind_no_balance" => (400, json!({ "error": "bad_request" })),
                "compact_notice" => {
                    s.mails.push(body);
                    (200, json!({ "ok": true, "notify": "sent" }))
                }
                _ => (404, json!({})),
            };
            let text = out.to_string();
            let _ = write!(c, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
        }
    });
    url
}

/// 同一份假環境與資料夾上、接假後端的操作器；對同一個 rig 再叫一次＝收發室在同一個程序裡重開
pub(super) fn ops_on(r: &Rig, st: Arc<Mutex<Srv>>) -> Arc<PartnerOps> {
    let url = start_srv(st);
    let relay = Arc::new(Relay::new(url, "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(|name, _| name == "T-收發室");
    PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), OpsDirs { sessions: (&r.sessions).into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() }, protect)
}

pub(super) fn rig_with_server(o: Opt, st: Arc<Mutex<Srv>>) -> Rig {
    let mut r = rig(o);
    r.ops = ops_on(&r, st);
    r
}

pub(super) const HANG: u16 = 1;

pub(super) async fn wait_results(st: &Arc<Mutex<Srv>>, n: usize) -> Vec<Value> {
    for _ in 0..200 {
        {
            let s = st.lock().unwrap();
            if s.results.len() >= n {
                return s.results.clone();
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    st.lock().unwrap().results.clone()
}
