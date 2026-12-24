use super::*;
use crate::launch::term::term_state::TermState;

const THREAD: &str = "00000000-0000-7000-8000-00000000000a";

fn codex_spec(thread: &str) -> crate::launch::win_term::WinSpec {
    let args: Vec<String> = ["-s", "workspace-write", "resume", thread].iter().map(|s| s.to_string()).collect();
    let env: EnvVars = [("PATH".to_string(), "C:/bin".to_string())].into();
    crate::launch::win_term::spec_for("小乙", "C:/bin/codex.exe", &args, false, env)
}

fn open_codex(rig: &Rig) -> String {
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(THREAD)).unwrap();
    *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
    id
}

#[test]
fn _6434_codex_視窗的列記下引擎與對話代號_存檔讀得回來() {
    let (rig, _) = mux_rig();
    open_codex(&rig);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let row = &v["terms"][0];
    assert_eq!((row["kind"].as_str(), row["engine"].as_str(), row["session_id"].as_str()), (Some("window"), Some("codex"), Some(THREAD)));
    let back: StoreTerm = serde_json::from_value(row.clone()).unwrap();
    assert_eq!((back.engine.as_str(), back.session_id.as_deref()), ("codex", Some(THREAD)));
}

#[test]
fn _6434_claude_視窗的列不帶引擎_沒有這一欄的舊對照表照讀() {
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let row = &v["terms"][0];
    assert!(row.get("engine").is_none(), "{row}");
    let old: StoreTerm = serde_json::from_value(row.clone()).unwrap();
    assert_eq!(old.engine, "");
}

#[test]
fn _6434_重開後認回的_codex_列還記得引擎與對話代號() {
    let mut rig = make(default_profiles(), vec![]);
    rig.svc.set_hold_config(true);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4 小乙", 7, 1);
    write_store(&rig.store, 7, &row("4", "window", "1000", &format!(r#","kind":"window","engine":"codex","session_id":"{THREAD}""#)));
    rig.svc.reclaim().unwrap();
    let g = rig.svc.inner.lock().unwrap();
    let got: Vec<_> = g.sessions.iter().map(|s| (s.engine.as_str(), s.session_id.as_deref())).collect();
    assert_eq!(got, [("codex", Some(THREAD))]);
}

#[test]
fn _6434_codex_夥伴照對話代號認到自己的終端_同名的兩位不互換() {
    let (rig, _) = mux_rig();
    let first = open_codex(&rig);
    let other = "00000000-0000-7000-8000-00000000000b";
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(other)).unwrap();
    let (a, b) = (code_of("小乙"), code_of("同名的另一位"));
    let seen = |session: &str, who: &crate::partner::id::PartnerId| crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(session.into()), partner: who.clone(), waiting: false };
    rig.svc.note_partners(&NoProcs, &[seen(THREAD, &a), seen(other, &b)]).unwrap();
    assert_eq!(rig.svc.term_id_of_partner(Some(&a)), Ok(first.clone()));
    assert_eq!(rig.svc.term_id_of_partner(Some(&b)), Ok(second.clone()));
    assert_eq!(rig.svc.partner_term_state(Some(&a)).state, TermState::Ok);
    let mut noticed = rig.svc.notice_partners();
    noticed.sort_by(|x, y| x.0.cmp(&y.0));
    assert_eq!(noticed, [(first, a), (second, b)]);
}

#[test]
fn _6434_codex_認到了也不進終端服務監看的名單_接回與退信照舊() {
    let (rig, _) = mux_rig();
    open_codex(&rig);
    note_by_session(&rig.svc, THREAD, "小乙", false);
    assert!(rig.svc.in_service_of_partner(Some(&code_of("小乙"))));
    assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, None);
    let seen = rig.svc.mux_snapshot().expect("監看快照");
    assert!(seen.partners.is_empty());
    assert_eq!(seen.keyless, 1);
}

fn codex_screen(file: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{file}")).unwrap()
}

#[test]
fn _6437_codex_視窗納入讀畫面_核准框判成固定代號_各認各家的畫面() {
    let (rig, _) = mux_rig();
    let id = open_codex(&rig);
    assert_eq!(rig.svc.watched_partners(), vec![(id.clone(), "小乙".to_string())]);
    assert_eq!(rig.svc.codex_threads(), vec![(id.clone(), THREAD.to_string())]);
    for (file, want) in [
        ("codex-approval-exec.synthetic.txt", Some("codex_approval")),
        ("codex-approval-network.synthetic.txt", Some("codex_approval")),
        ("codex-running.synthetic.txt", None),
        ("codex-idle-lookalike.synthetic.txt", None),
        ("claude-permission-bash.txt", None),
    ] {
        *rig.runner.inner.screen.borrow_mut() = codex_screen(file);
        assert_eq!(screen_code(&rig, &id), Ok(want), "{file}");
    }
}

#[test]
fn _6437_claude_視窗的畫面出現_codex_的核准框不算() {
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = codex_screen("codex-approval-exec.synthetic.txt");
    assert_eq!(screen_code(&rig, &id), Ok(None));
    assert!(rig.svc.codex_threads().is_empty());
}

#[test]
fn _6437_codex_停在核准_提醒清單有這位_畫面往下走就消失_不送任何按鍵() {
    let _queue = super::other_account::queue_guard();
    use super::super::super::account_watch::HeadlessWatch;
    let (rig, _) = mux_rig();
    open_codex(&rig);
    note_by_session(&rig.svc, THREAD, "小乙", false);
    let quiet = |_: u64, _: &str| {};
    let mut watch = HeadlessWatch::default();
    *rig.runner.inner.screen.borrow_mut() = codex_screen("codex-approval-exec.synthetic.txt");
    watch.tick(&rig.svc, 1_000_000, true, None, &quiet);
    let shown = crate::launch::term::partner_notices();
    assert_eq!(shown, vec![PartnerNotice { name: "小乙".into(), code: "codex_approval", partner_id: Some(code_of("小乙")) }]);
    assert!(askable(&shown, &[]).is_empty(), "詢問卡還沒接上，不排進要問的名單");
    *rig.runner.inner.screen.borrow_mut() = codex_screen("codex-running.synthetic.txt");
    watch.tick(&rig.svc, 1_060_000, true, None, &quiet);
    assert!(crate::launch::term::partner_notices().is_empty());
    assert_eq!(sent(&rig), Vec::<String>::new());
}

#[test]
fn _6437_codex_視窗不跑只給_claude_的判斷_換帳號不代按_編號選單不當成認不出的框() {
    let _queue = super::other_account::queue_guard();
    use super::super::super::account_watch::HeadlessWatch;
    use crate::launch::auto_continue as auto;
    let (rig, _) = mux_rig();
    open_codex(&rig);
    note_by_session(&rig.svc, THREAD, "小乙", false);
    let quiet = |_: u64, _: &str| {};
    let mut watch = HeadlessWatch::default();
    let other_account = include_str!("../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").to_string();
    let menu = PERMISSION.replace("\r\n", "\n").replacen("❯ 1. Yes", "  1. Yes", 1).replacen("  4. No", "❯ 4. No", 1);
    for (step, text) in [other_account, menu].into_iter().enumerate() {
        *rig.runner.inner.screen.borrow_mut() = text;
        watch.tick(&rig.svc, 1_000_000 + step as u64 * 60_000, true, None, &quiet);
        assert!(auto::take_asks().is_empty() && auto::take_notices().is_empty(), "{step}");
        assert!(crate::launch::term::partner_notices().is_empty() && crate::launch::term::askable_partners().is_empty(), "{step}");
    }
}
