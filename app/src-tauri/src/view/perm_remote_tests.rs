use super::*;

const NOW: u64 = 1_000_000;
fn offer(slot: &str, hash: &str) -> (String, String) {
    (slot.to_string(), hash.to_string())
}
fn create(slot: &str, hash: &str) -> Action {
    Action::Create { name: slot.into(), hash: hash.into(), quiet: false }
}

#[test]
fn 領取判斷_真值表() {
    for secs in [0, 5, TAKE_FALLBACK_SECS, 999] {
        for woken in [false, true] {
            assert!(!should_take(false, secs, TAKE_FALLBACK_SECS, woken), "沒有進行中的請求絕不領取（{secs} 秒、叫醒={woken}）");
        }
    }
    assert!(!should_take(true, 0, TAKE_FALLBACK_SECS, false), "剛領過、沒叫醒：不領");
    assert!(!should_take(true, TAKE_FALLBACK_SECS - 1, TAKE_FALLBACK_SECS, false), "未到保底：不領");
    assert!(should_take(true, TAKE_FALLBACK_SECS, TAKE_FALLBACK_SECS, false), "到保底：領");
    assert!(should_take(true, TAKE_FALLBACK_SECS + 30, TAKE_FALLBACK_SECS, false));
    assert!(should_take(true, 0, TAKE_FALLBACK_SECS, true), "門鈴叫醒：立即領");
}

#[test]
fn 領取保底_常數守門() {
    assert_eq!(TICK_SECS, 3, "golden 會寫進這個值");
    assert_eq!(TAKE_FALLBACK_SECS, 10);
    assert!(TAKE_FALLBACK_SECS > TICK_SECS, "保底比掃描輪慢才有意義");
    assert!(TAKE_FALLBACK_SECS * 12 <= 120, "手機決定有效期 120 秒內至少領 12 次");
    assert!(TAKE_QUIET_SECS * 4 <= 120, "靜靜重發的那段，門鈴沒叫到時至少還有 4 次");
}

#[test]
fn 守門_輪詢叫醒只領取_不多跑掃描() {
    let lib = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs")).replace("\r\n", "\n");
    let start = lib.find("fn start_perm_remote_poller(").expect("找不到 start_perm_remote_poller");
    let caller = &lib[start..];
    let caller = &caller[..caller.find("\n}\n").unwrap_or(caller.len())];
    assert!(caller.contains("perm_wake") && caller.contains("run_poller("), "start_perm_remote_poller 要把叫醒訊號交給 run_poller");
    let me = include_str!("perm_remote.rs").replace("\r\n", "\n");
    let body = me.split("pub async fn run_poller(").nth(1).expect("找不到 run_poller");
    let body = &body[..body.find("\n    }\n").unwrap_or(body.len())];
    for need in ["wake", "last_take.elapsed()", "should_take(", "take_step("] {
        assert!(body.contains(need), "run_poller 要用 {need}");
    }
    let wake_arm = body.split("wake.notified()").nth(1).expect("要等叫醒訊號");
    assert!(!wake_arm.contains("tick("), "叫醒只領取，不跑掃描");
}

const PID: &str = "p_00000000000000000007";
const NOT_FOUND: &str = "perm_req_create HTTP 404 not_found";

async fn sent_with(partner_id: Option<&str>, replies: &[Result<(), &str>]) -> (Vec<serde_json::Value>, bool) {
    let seen = std::sync::Mutex::new(Vec::new());
    let mut left = replies.iter();
    let out = send_create(serde_json::json!({ "window_name": "甲" }), partner_id.map(str::to_string), |b| {
        seen.lock().unwrap().push(b);
        let r = left.next().map_or(Err("多送了".to_string()), |r| (*r).map(|_| serde_json::json!({ "id": "r1" })).map_err(str::to_string));
        async move { r }
    })
    .await;
    (seen.into_inner().unwrap(), out.is_ok())
}

#[tokio::test]
async fn 帶夥伴代號_收下就只送一次() {
    let (seen, ok) = sent_with(Some(PID), &[Ok(())]).await;
    assert!(ok);
    assert_eq!(seen, vec![serde_json::json!({ "window_name": "甲", "partner_id": PID })]);
}

#[tokio::test]
async fn 後台查不到那一位_不帶代號重送() {
    let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Ok(())]).await;
    assert!(ok);
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1], serde_json::json!({ "window_name": "甲" }), "第二次和以前一樣，只靠視窗名");
}

#[tokio::test]
async fn 重送只有一次_沒帶代號的與別的錯都不重送() {
    let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Err(NOT_FOUND), Ok(())]).await;
    assert_eq!((seen.len(), ok), (2, false), "不帶代號還是被退就算了");
    let (seen, ok) = sent_with(None, &[Err(NOT_FOUND), Ok(())]).await;
    assert_eq!((seen.len(), ok), (1, false), "本來就沒帶代號");
    for e in ["perm_req_create HTTP 409 busy", "perm_req_create HTTP 400 bad_request", "perm_req_create HTTP 500", "perm_req_create 連線失敗：timed out"] {
        let (seen, ok) = sent_with(Some(PID), &[Err(e), Ok(())]).await;
        assert_eq!((seen.len(), ok), (1, false), "{e}");
    }
}

#[test]
fn 暫時代號不帶_要到正式的才帶() {
    use crate::bridge::core::DirectoryToken;
    use crate::partner::directory::PartnerDirectory;
    use crate::partner::id::{PartnerId, SourceName};
    use crate::partner::record::{Engine, Observation, Presence};
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    let work = tempfile::tempdir().unwrap();
    d.load(&token, gen, work.path(), 0);
    let window = Observation { name: SourceName::from("甲".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: Some("sess-0001".parse().unwrap()), process: None, terminal: None, worker_id: None };
    let temp = d.ingest(&token, gen, vec![window], 10).expect("寫得進目錄").remove(0);
    assert!(d.is_pending(&temp), "前提：新視窗拿到的是暫時代號");
    assert_eq!(reportable(Some(&d), &temp), None);
    let real: PartnerId = PID.parse().unwrap();
    d.claimed(&token, gen, &temp, &real);
    assert!(!d.is_pending(&real));
    assert_eq!(reportable(Some(&d), &real).as_deref(), Some(PID));
    assert_eq!(reportable(None, &real), None, "沒有目錄就不帶");
}

#[test]
fn 守門_建請求走代號篩選與重送出口() {
    let src = include_str!("perm_remote.rs").replace("\r\n", "\n");
    let src = src.split("#[cfg(test)]\n#[path = \"perm_remote_tests.rs\"]").next().unwrap().to_string();
    let tick = &src[src.find("pub async fn tick(").expect("找不到 tick")..];
    let tick = &tick[..tick.find("\n    }\n").expect("tick 的結尾")];
    assert!(tick.contains("reportable(terms.directory().as_ref(), p)"), "代號要先過暫時代號那一關");
    assert!(tick.contains("let mut body = e.body();") && tick.contains("send_create(body, partner_id,"), "建請求走 send_create");
    assert!(!tick.contains(r#"relay.api("perm_req_create", Some(body))"#), "不能繞過去直接送");
    assert_eq!(src.matches(r#"relay.api("perm_req_create""#).count(), 1, "整個檔案只有一處送 perm_req_create");
    assert!(tick.contains("Origin::Window { .. } => None"), "沒進名單的視窗不帶夥伴代號");
}

#[test]
fn 新的框建一筆_建好後不重複建() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    assert_eq!(t.plan(&o, NOW), vec![create("甲", "h1")]);
    t.created("甲", "r1", NOW);
    assert_eq!(t.plan(&o, NOW + 3000), vec![]);
    assert!(t.has_active());
}

#[test]
fn 連續三輪沒有框才撤回() {
    let mut t = Tracker::default();
    t.plan(&[offer("甲", "h1")], NOW);
    t.created("甲", "r1", NOW);
    assert_eq!(t.plan(&[], NOW + 3000), vec![], "第 1 輪沒有框：寬限");
    assert_eq!(t.plan(&[], NOW + 6000), vec![], "第 2 輪沒有框：寬限");
    assert!(t.has_active(), "寬限期間視同請求還在");
    assert_eq!(t.plan(&[], NOW + 9000), vec![Action::Cancel { id: "r1".into() }], "第 3 輪才撤回");
    assert!(!t.has_active());
    assert_eq!(t.plan(&[], NOW + 12000), vec![]);
}

#[test]
fn 框消失一兩輪又回來_不撤回也不重建() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    t.plan(&o, NOW);
    t.created("甲", "r1", NOW);
    assert_eq!(t.plan(&[], NOW + 3000), vec![]);
    assert_eq!(t.plan(&o, NOW + 6000), vec![]);
    assert_eq!(t.plan(&[], NOW + 9000), vec![]);
    assert_eq!(t.plan(&[], NOW + 12000), vec![]);
    assert_eq!(t.plan(&o, NOW + 15000), vec![]);
    assert_eq!(t.plan(&[], NOW + 18000), vec![]);
    assert_eq!(t.plan(&[], NOW + 21000), vec![]);
    assert!(t.has_active());
    assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())), "還是原來那一筆");
}

#[test]
fn 換題中間畫面每輪都變_不建() {
    let mut t = Tracker::default();
    t.plan(&[offer("甲", "h1")], NOW);
    t.created("甲", "r1", NOW);
    for (i, h) in ["x1", "x2", "x3", "x4"].iter().enumerate() {
        assert_eq!(t.plan(&[offer("甲", h)], NOW + 3000 * (i as u64 + 1)), vec![], "過渡畫面 {h}");
    }
    assert!(t.has_active(), "舊的那筆沒動");
    assert_eq!(t.plan(&[offer("甲", "h1")], NOW + 20000), vec![]);
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 23000), vec![]);
}

#[test]
fn 換了一個框_穩定兩輪才撤舊建新() {
    let mut t = Tracker::default();
    t.plan(&[offer("甲", "h1")], NOW);
    t.created("甲", "r1", NOW);
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![], "第 1 輪：候選");
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h2")], "第 2 輪：換定了");
}

#[test]
fn 候選在過渡中改變就重數() {
    let mut t = Tracker::default();
    t.plan(&[offer("甲", "h1")], NOW);
    t.created("甲", "r1", NOW);
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![]);
    assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 6000), vec![], "候選改了，從 1 重數");
    assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h3")]);
}

fn quiet(slot: &str, hash: &str) -> Action {
    Action::Create { name: slot.into(), hash: hash.into(), quiet: true }
}

fn after_six(t: &mut Tracker, o: &[(String, String)]) -> u64 {
    let mut now = NOW;
    for i in 0..MAX_SENDS {
        assert_eq!(t.plan(o, now), vec![create("甲", "h1")], "第 {i} 次");
        t.created("甲", &format!("r{i}"), now);
        assert_eq!(t.plan(o, now + REQ_TTL_MS - 1), vec![], "到期前不重發");
        assert_eq!(t.take_every_secs(), TAKE_FALLBACK_SECS);
        now += REQ_TTL_MS;
    }
    now
}

#[test]
fn 六次推播之後_框還在就靜靜重發_到隔天早上都還按得到() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    let mut now = after_six(&mut t, &o);
    for i in 0..60 {
        assert_eq!(t.plan(&o, now), vec![quiet("甲", "h1")], "靜靜重發第 {i} 次");
        t.created_quiet("甲", &format!("q{i}"), now, true);
        assert!(t.has_active());
        assert_eq!(t.take_every_secs(), TAKE_QUIET_SECS);
        assert_eq!(t.plan(&o, now + REQ_TTL_MS - 1), vec![], "一次只有一筆");
        now += REQ_TTL_MS;
    }
    t.plan(&o, now);
    t.created_quiet("甲", "早上", now, true);
    assert_eq!(t.take("早上"), Some(("甲".to_string(), "h1".to_string())));
    assert_eq!(t.plan(&o, now + REQ_TTL_MS), vec![], "答過了就不再發");
    for i in 0..ABSENT_GRACE {
        assert_eq!(t.plan(&[], now + 1000 * u64::from(i)), vec![]);
    }
    assert_eq!(t.plan(&o, now + 5000), vec![create("甲", "h1")], "框結束後再出現同樣的內容，是新的一個框，照樣推播");
}

#[test]
fn 後台不認得不推播_到此為止_不會整晚一直響() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    let now = after_six(&mut t, &o);
    assert_eq!(t.plan(&o, now), vec![quiet("甲", "h1")]);
    t.created_quiet("甲", "q", now, false);
    assert_eq!(t.take_every_secs(), TAKE_FALLBACK_SECS);
    for k in 1..100 {
        assert_eq!(t.plan(&o, now + REQ_TTL_MS * k), vec![]);
    }
    assert!(!t.has_active());
}

#[test]
fn 送出去的請求_不推播要寫明_照後台認不認得記下來() {
    let body = |quiet: bool| {
        let mut b = serde_json::json!({"name": "甲"});
        mark_quiet(&mut b, quiet);
        b
    };
    assert_eq!(body(false), serde_json::json!({"name": "甲"}));
    assert_eq!(body(true), serde_json::json!({"name": "甲", "quiet": true}));
    let every = |how: Option<bool>| {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.asked("甲", "r1", NOW, how);
        let every = t.take_every_secs();
        (every, t.plan(&[offer("甲", "h1")], NOW + REQ_TTL_MS))
    };
    assert_eq!(every(None), (TAKE_FALLBACK_SECS, vec![create("甲", "h1")]));
    assert_eq!(every(Some(true)), (TAKE_QUIET_SECS, vec![quiet("甲", "h1")]));
    assert_eq!(every(Some(false)), (TAKE_FALLBACK_SECS, vec![]));
}

#[test]
fn 按了沒送成_框還在就再給一次_不推播() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    t.plan(&o, NOW);
    t.created("甲", "r1", NOW);
    t.take("r1");
    t.retry("甲");
    assert_eq!(t.plan(&o, NOW + 3000), vec![quiet("甲", "h1")]);
}

#[test]
fn 有一筆還會推播_領取照舊十秒一次() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1"), offer("乙", "h2")];
    t.plan(&o, NOW);
    t.created("乙", "r1", NOW);
    t.created_quiet("甲", "q1", NOW, true);
    assert_eq!(t.take_every_secs(), TAKE_FALLBACK_SECS);
}

#[test]
fn 建立失敗隔一分鐘再試() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    t.plan(&o, NOW);
    t.create_failed("甲", NOW, "busy");
    assert_eq!(t.plan(&o, NOW + RETRY_MS - 1), vec![]);
    assert_eq!(t.plan(&o, NOW + RETRY_MS), vec![create("甲", "h1")]);
}

#[test]
fn 決定只能拿一次_拿過後同一個框不再發() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1")];
    t.plan(&o, NOW);
    t.created("甲", "r1", NOW);
    assert_eq!(t.take("別的"), None);
    assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())));
    assert_eq!(t.take("r1"), None, "重放");
    assert_eq!(t.plan(&o, NOW + 3000), vec![], "框還沒消失也不再跳");
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![], "新內容要穩定才建");
    assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 9000), vec![create("甲", "h2")]);
}

#[test]
fn 兩扇視窗各算各的() {
    let mut t = Tracker::default();
    let o = [offer("甲", "h1"), offer("乙", "h1")];
    assert_eq!(t.plan(&o, NOW).len(), 2);
    t.created("甲", "r1", NOW);
    t.created("乙", "r2", NOW);
    assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 3000), vec![]);
    assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 6000), vec![]);
    assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }]);
}
