use super::ask::{asks_usage, new_enough, read_out, AskFirst, Checked, SourceLog, NOT_READY, NO_DATA, NO_RUN, SPENT, TOO_SLOW, UNREADABLE};
use super::tests::{cred_json, home, idle, login, profile_ok, serve, usage_ok, Fake, GUARD, NOW};
use super::*;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const MAIL: &str = "a@x.test";
const LATER: i64 = NOW + 3_600_000;

fn rows(rows: Value) -> String {
    out_with(json!({ "limits": rows }), 0.0)
}

fn out_with(limits: Value, cost: f64) -> String {
    let report = json!({ "session": { "total_cost_usd": cost, "model_usage": {} }, "rate_limits": limits });
    [
        json!({ "type": "system", "subtype": "init", "model": "m" }),
        json!({ "type": "assistant", "message": { "model": "<synthetic>", "usage": { "output_tokens": 0 } }, "usage_report": report }),
        json!({ "type": "result", "total_cost_usd": cost, "usage": { "input_tokens": 0, "output_tokens": 0 } }),
    ]
    .iter()
    .map(|l| format!("{l}\n"))
    .collect()
}

fn session(pct: Value) -> Value {
    json!({ "kind": "session", "group": "session", "percent": pct, "resets_at": "2026-10-24T14:00:00.123456+00:00", "severity": "normal", "is_active": true })
}

fn weekly(pct: Value) -> Value {
    json!({ "kind": "weekly_all", "group": "weekly", "percent": pct, "resets_at": "2026-10-30T00:00:00Z", "severity": "normal", "is_active": false })
}

fn scoped() -> Value {
    json!({ "kind": "weekly_scoped", "group": "weekly", "percent": 99, "resets_at": null, "scope": { "model": { "display_name": "Opus" } } })
}

fn both() -> String {
    rows(json!([session(json!(38)), weekly(json!(20)), scoped()]))
}

fn direct() -> Fake {
    serve(profile_ok(MAIL), usage_ok())
}

struct Stub {
    net: HttpNet,
    reply: Box<dyn Fn(&Path) -> Asked + Send>,
}

impl Net for Stub {
    fn profile(&self, c: &[u8]) -> Result<Value, HttpFail> {
        self.net.profile(c)
    }
    fn usage(&self, c: &[u8]) -> Result<Value, HttpFail> {
        self.net.usage(c)
    }
    fn can_ask(&self) -> bool {
        true
    }
    fn ask(&self, home: &Path, _: Option<OsString>, _: i64) -> Asked {
        (self.reply)(home)
    }
}

fn stub(f: &Fake, reply: impl Fn(&Path) -> Asked + Send + 'static) -> Stub {
    Stub { net: HttpNet::at(&f.net.profile, &f.net.usage), reply: Box::new(reply) }
}

fn told(_: &Path) -> Asked {
    Asked::Windows(read_out(&rows(json!([session(json!(10))])), NOW).unwrap())
}

#[test]
fn 讀得懂_兩個窗和直接查的格式一樣() {
    let h = home(MAIL, LATER);
    let (st, _) = read_round(h.path(), None, NOW, &direct().net, &idle).unwrap();
    assert_eq!(read_out(&both(), NOW).unwrap(), st.windows);
}

#[test]
fn 沒有五小時那一列_只回每週() {
    let w = read_out(&rows(json!([weekly(json!(20))])), NOW).unwrap();
    assert_eq!(w.iter().map(|w| w["name"].as_str().unwrap()).collect::<Vec<_>>(), ["weekly"]);
}

#[test]
fn 沒資料或看不懂_不猜數字() {
    let cases = [
        (String::new(), NO_DATA),
        ("不是 json\n{\"半截".to_string(), NO_DATA),
        (json!({ "type": "result", "result": "You are currently using…" }).to_string(), NO_DATA),
        (out_with(Value::Null, 0.0), NO_DATA),
        (out_with(json!({ "limits": null }), 0.0), NO_DATA),
        (rows(json!([])), NO_DATA),
        (rows(json!({ "session": 38 })), UNREADABLE),
        (rows(json!([scoped()])), UNREADABLE),
        (rows(json!([{ "kind": "session_v2", "group": "session", "percent": 5 }, weekly(json!(20))])), UNREADABLE),
        (rows(json!([session(json!(1)), session(json!(2))])), UNREADABLE),
        (rows(json!([session(json!("38")), weekly(json!(20))])), UNREADABLE),
        (rows(json!([session(Value::Null), weekly(json!(20))])), UNREADABLE),
        (rows(json!([session(json!(130))])), UNREADABLE),
        (rows(json!([session(json!(-1))])), UNREADABLE),
    ];
    for (i, (out, why)) in cases.into_iter().enumerate() {
        assert_eq!(read_out(&out, NOW), Err(why), "案例 {i}");
    }
}

#[test]
fn 用掉_token_的回覆不採用() {
    assert_eq!(read_out(&out_with(json!({ "limits": [session(json!(1))] }), 0.01), NOW), Err(SPENT));
    let chat = json!({ "type": "result", "total_cost_usd": 0, "usage": { "input_tokens": 3, "output_tokens": 9 } }).to_string();
    assert_eq!(read_out(&chat, NOW), Err(SPENT));
}

#[test]
fn 版本要夠新才用指令() {
    for (v, ok) in [("2.1.273", true), ("2.1.358", true), ("2.2.0", true), ("3.0", true), ("2.1.272", false), ("2.0.999", false), ("1.9.9", false), ("", false)] {
        assert_eq!(new_enough(v), ok, "{v}");
    }
}

#[test]
fn 指令優先_查到就不直接查() {
    let (h, f) = (home(MAIL, LATER), direct());
    let (st, fail) = read_round(h.path(), None, NOW, &stub(&f, told), &idle).unwrap();
    assert_eq!((st.status, st.windows[0]["left_pct"].as_i64(), fail, f.count()), (Status::Ok, Some(90), None, 0));
}

#[test]
fn 指令查不到_退回直接查_兩種都不行才算查不到() {
    let h = home(MAIL, LATER);
    let f = direct();
    let (st, fail) = read_round(h.path(), None, NOW, &stub(&f, |_| Asked::Failed(NO_DATA)), &idle).unwrap();
    assert_eq!((st.status, st.windows[0]["left_pct"].as_i64(), fail, f.count()), (Status::Ok, Some(62), None, 2));
    let bad = serve(profile_ok(MAIL), "HTTP/1.1 500 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into());
    let (st, fail) = read_round(h.path(), None, NOW, &stub(&bad, |_| Asked::Failed(NO_DATA)), &idle).unwrap();
    assert_eq!((st.status, fail, st.windows.len()), (Status::Unavailable, Some(HttpFail::Server(500)), 0));
}

#[test]
fn 查的當中換了帳號_丟掉重查() {
    let (h, f) = (home(MAIL, LATER), direct());
    let swap = stub(&f, |h| {
        login(h, "b@x.test");
        told(h)
    });
    assert_eq!(read_round(h.path(), None, NOW, &swap, &idle).unwrap_err(), Skip::Changed);
    assert_eq!(read_round(h.path(), None, NOW, &stub(&f, |_| Asked::Busy), &idle).unwrap_err(), Skip::Switching);
    assert_eq!(f.count(), 0);
}

#[test]
fn 登入過期_指令查得到就用_查不到之後不會永遠停住() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let (h, f) = (home(MAIL, NOW - 1), direct());
    let mut lp = Loop::default();
    let quiet = |_: String| {};
    assert!(lp.tick_at(0, h.path(), None, NOW, &stub(&f, |_| Asked::Failed(NO_DATA)), &idle, &quiet));
    assert_eq!(state_view(h.path(), None)["status"], "login_expired");
    assert!(!lp.tick_at(0, h.path(), None, NOW + 60_000, &stub(&f, told), &idle, &quiet), "先退避");
    assert!(lp.tick_at(0, h.path(), None, NOW + 11 * 60_000, &stub(&f, told), &idle, &quiet), "退避到了就再問一次，不用等憑證檔變");
    assert_eq!((state_view(h.path(), None)["status"].as_str(), f.count()), (Some("ok"), 0));
}

#[test]
fn 登入過期後憑證檔一變_馬上再查() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let (h, f) = (home(MAIL, NOW - 1), direct());
    let mut lp = Loop::default();
    let quiet = |_: String| {};
    let none = || stub(&f, |_| Asked::Failed(NO_DATA));
    lp.tick_at(0, h.path(), None, NOW, &none(), &idle, &quiet);
    std::thread::sleep(Duration::from_millis(20));
    std::fs::write(claude_accounts::cred_path(h.path()), cred_json(LATER)).unwrap();
    assert!(lp.tick_at(0, h.path(), None, NOW + 60_000, &none(), &idle, &quiet));
    assert_eq!(state_view(h.path(), None)["status"], "ok");
}

#[test]
fn 帳號核對一小時一次_順便帶回訂閱狀態() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let body = json!({ "account": { "uuid": "u", "email": MAIL }, "organization": { "organization_type": "claude_free" } }).to_string();
    let f = serve(super::tests::ok_json(&body), usage_ok());
    let h = home(MAIL, NOW + 86_400_000);
    let mut lp = Loop::default();
    let quiet = |_: String| {};
    for (min, asked) in [(0, 1), (10, 1), (20, 1), (61, 2)] {
        assert!(lp.tick_at(0, h.path(), None, NOW + min * 60_000, &stub(&f, told), &idle, &quiet));
        assert_eq!((f.count(), claude_subscription(h.path(), None).0), (asked, Sub::Lapsed), "第 {min} 分鐘");
    }
}

#[test]
fn 憑證是別的帳號_不問也不記() {
    let (h, f) = (home(MAIL, LATER), serve(profile_ok("b@x.test"), usage_ok()));
    let net = stub(&f, |_| panic!("對不上就不該問"));
    let mut c = Checked::default();
    assert_eq!(c.check(h.path(), None, NOW, &net, &idle), Err(Skip::Mismatch));
    let mut lp = Loop::default();
    assert!(!lp.tick_at(0, h.path(), None, NOW, &net, &idle, &|_| {}));
}

#[test]
fn 來源改變才記一行() {
    let mut s = SourceLog::default();
    assert_eq!(s.note(None), None);
    for (why, words) in [(NOT_READY, "版本太舊"), (NO_RUN, "執行失敗"), (TOO_SLOW, "太久沒有回應"), (UNREADABLE, "格式看不懂"), (SPENT, "用掉了 token"), (NO_DATA, "沒有附上額度")] {
        let line = s.note(Some(Err(why))).unwrap();
        assert!(line.contains(words) && !line.contains(why), "{line}");
    }
    assert_eq!(s.note(Some(Err(NO_DATA))), None);
    assert!(s.note(Some(Ok(()))).unwrap().contains("自己回報"));
    assert_eq!(s.note(None), None);
    assert_eq!(s.note(Some(Ok(()))), None);
}

#[test]
fn 查額度的短程序不當成夥伴() {
    use crate::bridge::procscan::{scan, ProcInfo};
    let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let p = |pid, a: &[&str]| ProcInfo { pid, ppid: 1, exe: "claude".into(), cmdline: args(a), start_secs: None, light: false };
    let table = [p(50, &["claude", "-p", "/usage", "--output-format", "stream-json"]), p(51, &["claude", "-p", "寫一封信"])];
    assert_eq!(scan(&table, 7).iter().map(|a| a.pid).collect::<Vec<_>>(), [51]);
    assert!(!asks_usage(&args(&["/usage", "-p"])));
}

#[cfg(unix)]
mod run {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    static CLAUDE: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

    struct Rig {
        dir: tempfile::TempDir,
        home: tempfile::TempDir,
        q: Option<std::sync::MutexGuard<'static, ()>>,
    }

    fn rig(version: &str, body: &str) -> Rig {
        let q = claude_accounts::lock_for_test("ask_tests").1;
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("claude");
        let d = dir.path().display();
        std::fs::write(&exe, format!("#!/bin/sh\nif [ \"$1\" = --version ]; then echo '{version} (Claude Code)'; exit 0; fi\necho \"$@\" >> {d}/args\nenv > {d}/env\npwd > {d}/cwd\n{body}\n")).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        *CLAUDE.lock().unwrap() = Some(exe);
        Rig { dir, home: home(MAIL, LATER), q: Some(q) }
    }

    impl Rig {
        fn net(&self, stopped: &'static AtomicBool, limit: Duration) -> AskFirst {
            AskFirst::with(HttpNet::at("http://127.0.0.1:1", "http://127.0.0.1:1"), || CLAUDE.lock().unwrap().clone(), limit, stopped)
        }
        fn read(&self, file: &str) -> String {
            std::fs::read_to_string(self.dir.path().join(file)).unwrap_or_default()
        }
    }

    fn flag() -> &'static AtomicBool {
        Box::leak(Box::new(AtomicBool::new(false)))
    }

    const LONG: Duration = Duration::from_secs(20);

    #[test]
    fn 指令_參數_環境_資料夾都對() {
        let r = rig("2.1.358", &format!("cat <<'EOF'\n{}EOF", both()));
        let net = r.net(flag(), LONG);
        assert!(net.can_ask());
        assert_eq!(net.ask(r.home.path(), None, NOW), Asked::Windows(read_out(&both(), NOW).unwrap()));
        assert_eq!(net.asked(), Some(Ok(())));
        assert_eq!(r.read("args"), "-p /usage --output-format stream-json --verbose --no-session-persistence --safe-mode\n");
        let env = r.read("env");
        let has = |l: String| env.lines().any(|e| e == l);
        assert!(has(format!("HOME={}", r.home.path().display())) && has("DISABLE_AUTOUPDATER=1".into()) && has("DISABLE_TELEMETRY=1".into()), "{env}");
        assert!(!env.lines().any(|l| l.starts_with("ANTHROPIC") || l.starts_with("CLAUDE_CONFIG_DIR") || l.starts_with("CLAUDE_CODE_ENTRYPOINT") || l.starts_with("CLAUDE_CODE_OAUTH_TOKEN")), "{env}");
        assert_eq!(PathBuf::from(r.read("cwd").trim()), std::fs::canonicalize(r.home.path().join(".claude")).unwrap());
    }

    #[test]
    fn 設定資料夾有改位置_就指到那裡() {
        let r = rig("2.1.358", "true");
        let cfg = tempfile::tempdir().unwrap();
        login(cfg.path(), MAIL);
        r.net(flag(), LONG).ask(r.home.path(), Some(cfg.path().into()), NOW);
        assert!(r.read("env").lines().any(|l| l == format!("CLAUDE_CONFIG_DIR={}", cfg.path().display())));
    }

    #[test]
    fn 舊版或沒安裝_不問() {
        let r = rig("2.1.272", "echo no");
        let net = r.net(flag(), LONG);
        assert!(!net.can_ask());
        assert_eq!((net.asked(), r.read("args")), (Some(Err(NOT_READY)), String::new()));
        *CLAUDE.lock().unwrap() = None;
        assert!(!r.net(flag(), LONG).can_ask());
    }

    #[test]
    fn 失敗_太久_沒資料_各有原因() {
        for (body, why) in [("exit 1", NO_RUN), ("echo hi", NO_DATA), ("sleep 30", TOO_SLOW)] {
            let r = rig("2.1.358", body);
            let limit = if why == TOO_SLOW { Duration::from_millis(300) } else { LONG };
            assert_eq!(r.net(flag(), limit).ask(r.home.path(), None, NOW), Asked::Failed(why), "{body}");
        }
    }

    #[test]
    fn 用掉_token_就不再問() {
        let r = rig("2.1.358", &format!("cat <<'EOF'\n{}EOF", out_with(json!({ "limits": [session(json!(1))] }), 0.5)));
        let stopped = flag();
        assert_eq!(r.net(stopped, LONG).ask(r.home.path(), None, NOW), Asked::Failed(SPENT));
        let next = r.net(stopped, LONG);
        assert!(!next.can_ask());
        assert_eq!(next.asked(), Some(Err(SPENT)));
    }

    #[test]
    fn 切換帳號時不問_問的時候別人不能切換() {
        let mut r = rig("2.1.358", "sleep 1");
        drop(r.q.take());
        let (held, q) = claude_accounts::lock_for_test("switch");
        *CLAUDE.lock().unwrap() = Some(r.dir.path().join("claude"));
        assert_eq!(r.net(flag(), LONG).ask(r.home.path(), None, NOW), Asked::Busy);
        assert_eq!(r.read("args"), "");
        drop(held);
        std::thread::scope(|s| {
            let t = s.spawn(|| r.net(flag(), LONG).ask(r.home.path(), None, NOW));
            let start = std::time::Instant::now();
            while r.read("args").is_empty() && start.elapsed() < Duration::from_secs(10) {
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(claude_accounts::lock_holder().map(|h| h.who), Some("claude_usage"));
            assert!(claude_accounts::switch_busy());
            assert_eq!(t.join().unwrap(), Asked::Failed(NO_DATA));
        });
        assert!(!claude_accounts::switch_busy());
        drop(q);
    }
}
