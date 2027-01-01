use super::report::{account_rows_at, change, limit_text, read, Report, REPORT_FILE};
use super::tests::{cfg_for, relay, wait_until};
use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};

const NOW: u64 = 1_798_761_600_000;
const HOUR: u64 = 3_600_000;

fn listed(said: &Report, now: u64) -> Value {
    let none = std::path::Path::new("/沒有這個資料夾");
    let busy = presence::Presence { status: "busy".into(), detail: Some("審 PR".into()) };
    roster_body_of(&roster_windows("皮皮", "muse", none.join("a"), &none.join("b"), |_| true, now, Some(busy), said))["agents"][0].clone()
}

#[test]
fn _9240_額度用完和登入失效蓋過忙碌_時間到或說好了就恢復() {
    let mut said = Report::default();
    assert_eq!((listed(&said, NOW)["status"].as_str(), listed(&said, NOW)["detail"].as_str()), (Some("busy"), Some("審 PR")));
    said.limited(false, Some(NOW + 2 * HOUR), NOW);
    let row = listed(&said, NOW);
    assert_eq!((row["status"].as_str(), row["detail"].as_str()), (Some("quota"), Some("額度用完，台北時間 2027/1/1 10:00 恢復")));
    assert_eq!(listed(&said, NOW + 2 * HOUR)["status"], "busy", "時間到了自己恢復");
    said.limited(false, None, NOW);
    assert_eq!(listed(&said, NOW)["detail"], "額度用完", "不知道什麼時候恢復就不編時間");
    said.limited(true, None, NOW);
    let row = listed(&said, NOW + 30 * HOUR);
    assert_eq!((row["status"].as_str(), row["detail"].as_str()), (Some("login-required"), Some("登入失效了，請重新登入")), "登入不會自己好");
    said.limit = None;
    assert_eq!(listed(&said, NOW)["status"], "busy");
}

#[test]
fn 恢復時間太遠或已經過去的當作不知道() {
    for until in [Some(NOW - 1), Some(NOW + 9 * 24 * HOUR), None] {
        let mut said = Report::default();
        said.limited(false, until, NOW);
        assert_eq!(limit_text(said.limit.as_ref().unwrap()), "額度用完", "{until:?}");
        assert!(said.limit_now(NOW + HOUR - 1).is_some() && said.limit_now(NOW + HOUR).is_none());
    }
}

#[test]
fn _9240_型號_位置_對話用量帶上名單_沒回報的不多帶欄位() {
    let row = listed(&Report::default(), NOW);
    for key in ["model", "context_pct", "context_used", "context_limit"] {
        assert!(row.get(key).is_none(), "{key}：{row}");
    }
    let said = Report { model: Some("spark-1".into()), cwd: Some("/work/專案甲".into()), context_used: Some(50_000), context_limit: Some(200_000), ..Default::default() };
    let row = listed(&said, NOW);
    assert_eq!((row["model"].as_str(), row["cwd_label"].as_str(), row["context_pct"].as_u64(), row["context_limit"].as_u64()), (Some("spark-1"), Some("專案甲"), Some(25), Some(200_000)));
}

#[test]
fn 壞掉的檔講得出原因_再回報一次就換新的() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read(d.path()), Ok(Report::default()), "還沒回報過不是錯");
    std::fs::write(d.path().join(REPORT_FILE), "{壞").unwrap();
    assert!(read(d.path()).is_err());
    change(d.path(), |r| r.model = Some("m".into())).unwrap();
    assert_eq!(read(d.path()).unwrap().model.as_deref(), Some("m"));
}

#[test]
fn _9240_額度送給帳號頁_沒有數字也報是哪個帳號() {
    let d = tempfile::tempdir().unwrap();
    let dir = inbox_dir(d.path());
    assert!(account_rows_at(d.path()).is_empty());
    change(&dir, |r| {
        r.account = Some(report::Account { vendor: "muse".into(), email: "muse@n1.asn.local".into(), plan: String::new() });
        r.left(vec![report::Left { span: "weekly".into(), left_pct: 40, read_at: NOW, resets_at: Some(NOW + HOUR) }], NOW);
    })
    .unwrap();
    assert!(account_rows_at(d.path()).is_empty(), "收件匣模式沒跑過，這份不算");
    let _ = host_state::HostState::begin(&dir);
    assert_eq!(
        account_rows_at(d.path()),
        [json!({ "vendor": "muse", "email": "muse@n1.asn.local", "plan": "", "current": true, "windows": [{ "name": "weekly", "left_pct": 40, "read_at": "2027-01-01T00:00:00Z", "resets_at": "2027-01-01T01:00:00Z" }] })]
    );
    change(&dir, |r| r.quota.clear()).unwrap();
    assert_eq!(account_rows_at(d.path()), [json!({ "vendor": "muse", "email": "muse@n1.asn.local", "plan": "", "current": true })], "沒有數字也要說是哪個帳號，不然帳號卡上看不到這台");
    let host = std::fs::File::options().write(true).open(dir.join(host_state::HOST_FILE)).unwrap();
    let now = std::time::SystemTime::now();
    for (wrote, why) in [(now - crate::poll_pace::MAIL_FLOOR - Duration::from_secs(300), "沒有新信時一小時才收一次，還在跑"), (now + Duration::from_secs(600), "時鐘往回調過，不當成停了")] {
        host.set_modified(wrote).unwrap();
        assert_eq!(account_rows_at(d.path()).len(), 1, "{why}");
    }
    host.set_modified(now - crate::poll_pace::MAIL_FLOOR * 2 - Duration::from_secs(1)).unwrap();
    assert!(account_rows_at(d.path()).is_empty(), "改用視窗以後，不再掛著代理以前回報的帳號");
}

#[test]
fn _9240_自己的額度併進這台的帳號清單_不蓋掉別的帳號() {
    use crate::acct_remote::with_own_rows;
    let mine = json!({ "vendor": "muse", "email": "a@x.test", "plan": "", "current": true, "windows": [{ "name": "weekly" }] });
    let base = vec![json!({ "accounts": [{ "vendor": "claude", "email": "c@x.test" }] })];
    assert_eq!(with_own_rows(base.clone(), vec![], "claude"), base, "沒回報時跟以前一字不差");
    let got = with_own_rows(base.clone(), vec![mine.clone()], "claude");
    assert_eq!(got, [json!({ "accounts": [{ "vendor": "claude", "email": "c@x.test" }, mine] }), base[0].clone()], "後台不收這一列時，退回去送原本那份");
    let read_here = vec![json!({ "accounts": [{ "vendor": "claude", "email": "c@x.test", "windows": ["這台自己讀的"] }] })];
    let bare = json!({ "vendor": "claude", "email": "c@x.test", "plan": "", "current": true });
    assert_eq!(with_own_rows(base.clone(), vec![bare], "claude"), base, "沒帶數字時不多寫一格空的");
    let other = json!({ "vendor": "claude", "email": "d@x.test", "plan": "", "current": true });
    let two = with_own_rows(base.clone(), vec![other], "claude");
    assert_eq!((two[0]["accounts"][1]["extra"].as_bool(), two[0]["accounts"][1]["current"].as_bool()), (Some(true), Some(false)), "不在這台帳號庫的 Claude 帳號不進可切換的清單");
    let codex = |email: &str| json!({ "vendor": "codex", "email": email, "current": true });
    let two = with_own_rows(vec![json!({ "accounts": [codex("a@x.test")] })], vec![codex("b@x.test")], "claude");
    assert_eq!(two[0]["accounts"][1]["current"], false, "一家只有一個使用中");
    let said = json!({ "vendor": "claude", "email": "c@x.test", "windows": ["代理說的"] });
    assert_eq!(with_own_rows(read_here.clone(), vec![said], "claude"), read_here, "這台自己讀得到就用自己的");
}

#[tokio::test]
async fn _9240_橋把代理回報的狀況和用量送給後台() {
    let d = tempfile::tempdir().unwrap();
    let now = now_ms();
    change(d.path(), |r| {
        r.limited(false, None, now);
        r.model = Some("spark-1".into());
        r.usage = Some(report::Usage { session_id: "conv-12345678".into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 3, sub_tokens: 0, compact: None, at: now });
    })
    .unwrap();
    let fake = Fake::start(|req: &Req, _| match req.action().as_str() {
        "inbox" => Resp::ok(json!({ "messages": [] })),
        "partner_claim" => Resp::ok(json!({ "partner_id": "p_11111111111111111111" })),
        _ => Resp::ok(json!({ "ok": true })),
    });
    let store = InboxStore::open(d.path()).unwrap();
    let cfg = InboxCfg { roster_ms: 60, ..cfg_for(d.path(), "皮皮") };
    let shutdown = Arc::new(Notify::new());
    let run = tokio::spawn(run_loop(relay(&fake.url()), store, cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), shutdown.clone()));
    assert!(wait_until(|| fake.of("partner_sync").len() >= 3).await, "沒有送夥伴同步");
    shutdown.notify_one();
    tokio::time::timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
    let row = fake.of("roster")[0].json()["agents"][0].clone();
    assert_eq!((row["status"].as_str(), row["model"].as_str()), (Some("quota"), Some("spark-1")), "{row}");
    let sent = fake.of("partner_sync")[0].json();
    assert_eq!(sent["windows"][0]["session_id"], "conv-12345678", "{sent}");
    assert_eq!((sent["usage"][0]["output_tokens"].as_u64(), sent["usage"][0]["compact_none"].as_bool()), (Some(2), Some(true)), "{sent}");
    let again = fake.of("partner_sync")[1].json();
    assert!(again.get("usage").is_none(), "沒有變就不重送：{again}");
    assert_eq!(again["windows"][0]["session_id"], "conv-12345678", "{again}");
}
