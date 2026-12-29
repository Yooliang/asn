use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Default)]
pub(crate) struct Tally {
    pub(crate) by: Mutex<BTreeMap<String, u32>>,
    pub(crate) odd: Mutex<Vec<String>>,
}

fn action_of(line: &str) -> String {
    let path = line.split(' ').nth(1).unwrap_or("");
    match path.split("action=").nth(1) {
        Some(rest) => rest.split('&').next().unwrap_or("").to_string(),
        None => path.split('?').next().unwrap_or("").to_string(),
    }
}

pub(crate) fn answer(action: &str, _body: &Value) -> Value {
    match action {
        "presence" | "asn_presence" => json!({"ok": true, "live_seconds": 600}),
        "inbox" => json!({"messages": []}),
        "room_list" => json!({"rooms": []}),
        "launch_pending" => json!({"launches": [], "cancels": []}),
        "partner_op_pending" => json!({"ops": []}),
        "secret_pending" | "term_req_take" | "term_view_pending" | "acct_switch_pending" => json!({"requests": []}),
        "resume" => json!({"v": 1, "cursor": {}, "changed": {}, "known": crate::catch_up::CAUGHT_KINDS, "unsure": [], "roster_kept": _body.get("roster_names").is_some(),
            "mail": [], "rooms": [], "has_more": false, "presence": if _body.get("presence").is_some() { json!({"ok": true, "live_seconds": 600}) } else { Value::Null },
            "pending": {"launch": false, "partner_op": false, "acct_switch": false, "secret_req": false, "term_req": false, "view_req": false, "perm_req": false}}),
        "whoami" => json!({"node": "T", "bell_topic": "bell-test"}),
        "partner_claim" => {
            let key = _body["claim_key"].as_str().unwrap_or("0000000000000000000000000000000000");
            json!({"ok": true, "partner_id": format!("p_{}", &key[..20.min(key.len())]), "existing": false})
        }
        _ => json!({"ok": true}),
    }
}

pub(crate) async fn serve(tally: Arc<Tally>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let tally = tally.clone();
            tokio::spawn(async move {
                let mut buf: Vec<u8> = vec![];
                let mut tmp = [0u8; 8192];
                loop {
                    let (end, len) = loop {
                        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                            let len = head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
                            break (i + 4, len);
                        }
                        match sock.read(&mut tmp).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&tmp[..n]),
                        }
                    };
                    while buf.len() < end + len {
                        match sock.read(&mut tmp).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&tmp[..n]),
                        }
                    }
                    let req: Vec<u8> = buf.drain(..end + len).collect();
                    let head = String::from_utf8_lossy(&req[..end]).to_string();
                    let body: Value = serde_json::from_slice(&req[end..]).unwrap_or(Value::Null);
                    let action = action_of(head.lines().next().unwrap_or(""));
                    *tally.by.lock().unwrap().entry(action.clone()).or_default() += 1;
                    let text = answer(&action, &body).to_string();
                    let out = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: keep-alive\r\n\r\n{text}", text.len());
                    if sock.write_all(out.as_bytes()).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
    url
}

pub(crate) fn print(title: &str, hours: u64, tally: &Tally) {
    let by = tally.by.lock().unwrap();
    let total: u32 = by.values().sum();
    eprintln!("== {title}：{hours} 小時共 {total} 次，一小時 {:.1}，一天 {:.0}", total as f64 / hours as f64, total as f64 / hours as f64 * 24.0);
    for (k, v) in by.iter() {
        eprintln!("   {k}: {v}（一小時 {:.1}）", *v as f64 / hours as f64);
    }
}


async fn desktop(hours: u64, well: bool, live: bool) -> Arc<Tally> {
    let tally = Arc::new(Tally::default());
    let url = serve(tally.clone()).await;
    let work = tempfile::tempdir().unwrap();
    let relay = crate::relay::Relay::new(url, "fake-test-key".into(), "T".into(), "T-ASN".into());
    let relay = Arc::new(if live { relay.with_presence_live() } else { relay });
    relay.set_owner_dir(work.path().to_path_buf());
    let _ears = relay.link.subscribe();
    if well {
        relay.link.polls.note_push_cmds(crate::link_asks::Asks::those(|_| true));
        relay.link.polls.set(crate::poll_pace::Health::Well, || true);
        relay.link.polls.bell(true);
    }
    let r = relay.clone();
    let presence = tokio::spawn(async move { crate::relay::presence_loop(&r, "0.0.0", Duration::from_secs(2), Duration::from_millis(crate::relay::PRESENCE_EVERY_MS), || async {}).await });
    let sessions = tempfile::tempdir().unwrap();
    let mut cfg = crate::bridge::core::Config::from_env("T", work.path().to_path_buf());
    cfg.engines = None;
    cfg.sessions_dir = sessions.path().into();
    cfg.data_dir = Some(work.path().to_path_buf());
    cfg.forward_exact = false;
    cfg.claude_bin = "/nonexistent/claude".into();
    cfg.archive_sync = true;
    let log = Arc::new(crate::bridge::core::BridgeLog::new(None));
    let mut core = crate::bridge::core::Core::new(cfg, relay.clone(), Arc::new(Quiet), "nonce", log.clone(), Arc::new(|_| true), crate::heartbeat::now_ms());
    let (launcher, _launched) = crate::bridge::launcher::Launcher::new(relay.clone(), log.clone(), work.path().to_path_buf(), Arc::new(NoLaunch), Arc::new(|| Some(vec![])));
    core.set_launcher(launcher);
    let ops = crate::bridge::partner_ops::PartnerOps::system(relay.clone(), log.clone(), work.path().to_path_buf(), work.path().join("handoff"), sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
    core.set_partner_ops(ops);
    if well {
        core.rooms_bell_up(true);
    }
    crate::settings::account_security::put(work.path(), "remote_launch", true).unwrap();
    let (_lines_tx, lines) = tokio::sync::mpsc::unbounded_channel();
    let (_ev_tx, events) = tokio::sync::mpsc::unbounded_channel();
    let n = || Arc::new(tokio::sync::Notify::new());
    let bridge = tokio::spawn(crate::bridge::run_loop(core, lines, None, events, n(), n(), n(), n()));
    let mut extra = vec![];
    let rc = relay.clone();
    extra.push(tokio::spawn(async move {
        let call = |action: &'static str, body: Option<Value>| {
            let r = rc.clone();
            async move {
                let got = r.signed_optional(action, r.resume_asking(action, body), Some("tok")).await;
                r.link.waiting_from(action, &got);
                r.link.mail_from(action, &got);
                r.resume_heard(action, &got);
                got
            }
        };
        crate::catch_up::run(&rc.link.polls, call, |_l| {}).await
    }));
    let (r, d) = (relay.clone(), work.path().to_path_buf());
    let (r2, d2) = (relay.clone(), work.path().to_path_buf());
    extra.push(tokio::spawn(crate::acct_remote::report_loop(relay.link.polls.watch(), Duration::from_secs(5), Duration::from_secs(300), move || {
        let (r, d) = (r.clone(), d.clone());
        async move { crate::acct_remote::login_turned_here(&r, &|_l: String| {}).await }
    }, move || {
        let (r, d) = (r2.clone(), d2.clone());
        async move { crate::acct_remote::report_here(&r, &d, &|_l: String| {}).await }
    })));
    extra.push(tokio::spawn(crate::acct_remote::run_incoming(relay.clone(), work.path().to_path_buf(), crate::acct_remote::ASK_ON_SCREEN, |_l| {}, || {})));
    let terms = empty_terms(work.path());
    extra.push(tokio::spawn(crate::perm_remote::run_poller(relay.clone(), terms.clone(), work.path().to_path_buf(), n(), || true)));
    let vlog = Arc::new(crate::bridge::core::BridgeLog::new(None));
    let host = Arc::new(crate::headless_view::HeadlessPollHost { log: vlog, rt: tokio::runtime::Handle::current(), relay: relay.clone(), terms: terms.clone(), data_dir: work.path().to_path_buf(), net: None, key: plain_key, gate_note: Default::default() });
    let (r, seen) = (relay.clone(), crate::secret_remote::confirm::Seen::default());
    extra.push(tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut polls = r.link.polls.watch();
        loop {
            let mut poll = crate::poll_pace::Poll::Command;
            loop {
                match crate::secret_remote::confirm::run_round(r.as_ref(), Some("tok"), &Nobody, &seen).await {
                    Ok(x) if x.shown > 0 => continue,
                    Ok(x) => {
                        poll = crate::link_asks::Ask::Secret.after(x.none);
                        break;
                    }
                    _ => break,
                }
            }
            tokio::select! {
                _ = polls.due(poll, Duration::from_secs(60), tokio::time::Instant::now()) => {}
                _ = seen.until_again() => {}
            }
        }
    }));
    let (r, t, d) = (relay.clone(), terms.clone(), work.path().to_path_buf());
    extra.push(tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let mut polls = r.link.polls.watch();
        loop {
            let none = crate::term_remote::poll_once(r.as_ref(), t.as_ref(), &d).await;
            let poll = crate::link_asks::Ask::Term.after(none);
            let gap = crate::term_remote::next_poll_gap(crate::term_remote::has_pending());
            tokio::select! {
                _ = polls.due(poll, gap, tokio::time::Instant::now()) => {}
                _ = crate::term_remote::new_req_notify().notified() => {}
            }
        }
    }));
    extra.push(tokio::spawn(crate::headless_view::serve(host, relay.clone(), work.path().to_path_buf(), "T".into(), n(), |_| Ok(()))));
    tokio::time::sleep(Duration::from_secs(hours * 3600)).await;
    presence.abort();
    bridge.abort();
    extra.iter().for_each(|t| t.abort());
    for l in log.recent().iter().rev().take(12) {
        eprintln!("   [橋] {l}");
    }
    tally
}

struct Quiet;
impl crate::bridge::worker::WorkerSink for Quiet {
    fn say(&self, _text: String) -> Result<(), String> {
        Ok(())
    }
    fn kill(&self) {}
}

struct NoLaunch;
impl crate::bridge::launcher::LaunchEnv for NoLaunch {
    fn config(&self, _fresh: bool) -> Result<crate::launch::config::LaunchConfig, String> {
        Err("量測不開視窗".into())
    }
    fn start(&self, _c: &crate::launch::config::LaunchConfig, _p: &str, _t: &str, _cwd: &str, _pi: &[String], _m: Option<&str>) -> Result<u32, String> {
        Err("量測不開視窗".into())
    }
}

struct Nobody;
impl crate::askpass::server::Confirmer for Nobody {
    fn ask(&self, _r: crate::askpass::server::ConfirmRequest) -> crate::askpass::server::BoxFut<'_, crate::askpass::server::Verdict> {
        Box::pin(async { crate::askpass::server::Verdict::Cancelled })
    }
}

fn plain_key(dir: &std::path::Path) -> Result<crate::device_id::DeviceKey, String> {
    crate::device_id::load_or_create(dir, &crate::auth::PlainFile)
}

fn empty_terms(dir: &std::path::Path) -> Arc<crate::launch::term::LiveTerms> {
    use crate::launch::wezterm::{RealFs, RealRunner, WezTermDir};
    let none = dir.join("none");
    Arc::new(crate::launch::term::LiveTerms::fixed(WezTermDir { gui: None, cli: none.clone() }, none.clone(), dir.join("terms.json"), none, RealRunner, RealFs))
}

fn hours() -> u64 {
    std::env::var("ASN_MEASURE_HOURS").ok().and_then(|v| v.parse().ok()).unwrap_or(3)
}

#[ignore]
#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn 量一小時_電腦_即時連線斷著() {
    let h = hours();
    print("電腦，即時連線斷著", h, &*desktop(h, false, false).await);
}

#[ignore]
#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn 量一小時_電腦_即時連線正常() {
    let h = hours();
    print("電腦，即時連線正常", h, &*desktop(h, true, false).await);
}

#[ignore]
#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn 量一小時_電腦_即時連線正常_在線那道擋打開() {
    let h = hours();
    print("電腦，即時連線正常，在線那道擋打開", h, &*desktop(h, true, true).await);
}
