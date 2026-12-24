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
    assert_eq!(askable(&shown, &[]), vec![code_of("小乙")], "排進要問的名單，詢問卡才會去拿內容");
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

fn asking_codex(thread: &str, screen: &str) -> (Rig, String) {
    fix_nonce();
    let (rig, _) = mux_rig();
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(thread)).unwrap();
    let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
    *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"codex","workspace":"asn-{id}"}}]"#);
    *rig.runner.inner.screen.borrow_mut() = codex_screen(screen);
    rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
    note_by_session(&rig.svc, thread, "小乙", false);
    (rig, id)
}

#[test]
fn _6437_codex_停在核准_詢問卡拿得到全文與選項_只能看不能答() {
    let (rig, _) = asking_codex(THREAD, "codex-approval-exec.synthetic.txt");
    let me = code_of("小乙");
    let offer = rig.svc.phone_offer_with(&me, Some(SESSION_PID)).unwrap();
    assert!(offer.answer_in_window && offer.complete && offer.options.is_empty());
    let body = crate::perm_remote::offer_body(&offer);
    assert_eq!(body["window_name"], "小乙");
    assert_eq!(body["answer_in_window"], true);
    let text = body["prompt_text"].as_str().unwrap();
    assert!(text.starts_with("  Would you like to run the following command?") && text.contains("$ echo hello world") && !text.contains('›') && !text.contains("Press enter"), "{text}");
    assert_eq!(
        body["options_full"],
        serde_json::json!([
            {"n": 1, "label": "Yes, proceed (y)", "kind": "allow_once"},
            {"n": 2, "label": "Yes, and don't ask again for commands that start with `echo hello world` (p)", "kind": "allow_always"},
            {"n": 3, "label": "No, and tell Codex what to do differently (esc)", "kind": "deny", "needs_text": true},
        ])
    );
    for n in 1..=3 {
        assert_eq!(rig.svc.phone_answer_with(&me, &offer.hash, n, Some(SESSION_PID)).unwrap_err(), "這個提示要到 Codex 視窗回答");
    }
    assert_eq!(sent(&rig), Vec::<String>::new());
}

#[test]
fn _6437_傳到別台的只有全文_沒有選項也沒有新欄位() {
    let (rig, _) = asking_codex(THREAD, "codex-approval-exec.synthetic.txt");
    let me = code_of("小乙");
    let mut offer = rig.svc.phone_offer_with(&me, Some(SESSION_PID)).unwrap();
    let away = |offer: &PhoneOffer| crate::perm_remote::Entry { origin: crate::perm_remote::Origin::Partner(me.clone()), offer: offer.clone() }.body();
    let mut keys: Vec<String> = away(&offer).as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(keys, ["complete", "hash", "options", "prompt_text", "window_name"]);
    assert_eq!(away(&offer)["options"], serde_json::json!([]));
    offer.answer_in_window = false;
    let shown = away(&offer);
    assert_eq!(shown["options_full"].as_array().unwrap().iter().map(|o| o["n"].as_u64().unwrap()).collect::<Vec<_>>(), [1, 2], "別台收不到「要打字」這一欄，那一項不給鈕");
    assert!(!shown.to_string().contains("needs_text"));
}

#[test]
fn _6437_卡片的雜湊_游標移動不變_指令或選項不同就變_畫面不在了拿不到() {
    let (rig, _) = asking_codex(THREAD, "codex-approval-exec.synthetic.txt");
    let me = code_of("小乙");
    let hash = |screen: String| {
        *rig.runner.inner.screen.borrow_mut() = screen;
        rig.svc.phone_offer_with(&me, Some(SESSION_PID)).map(|o| o.hash)
    };
    let text = codex_screen("codex-approval-exec.synthetic.txt");
    let first = hash(text.clone()).unwrap();
    assert_eq!(hash(text.replace("› 1. ", "  1. ").replace("  2. ", "› 2. ")).unwrap(), first);
    assert_ne!(hash(text.replace("$ echo hello world", "$ rm -rf build")).unwrap(), first);
    assert_ne!(hash(text.replace("(p)", "(x)")).unwrap(), first);
    assert_eq!(hash(codex_screen("codex-running.synthetic.txt")).unwrap_err(), PROMPT_GONE);
}

#[test]
fn _6437_看不到全部就標不完整_選項種類照固定字判斷() {
    let (rig, _) = asking_codex(THREAD, "codex-approval-narrow.synthetic.txt");
    let me = code_of("小乙");
    assert!(!rig.svc.phone_offer_with(&me, Some(SESSION_PID)).unwrap().complete, "Codex 自己收掉了幾行");
    let kinds = |file: &str| {
        *rig.runner.inner.screen.borrow_mut() = codex_screen(file);
        rig.svc.phone_offer_with(&me, Some(SESSION_PID)).unwrap().options_full.iter().map(|o| crate::launch::claude_screen::option_kind_code(o.kind)).collect::<Vec<_>>()
    };
    assert_eq!(kinds("codex-approval-network.synthetic.txt"), ["allow_once", "allow_always", "allow_always", "deny"]);
    assert_eq!(kinds("codex-approval-permissions.synthetic.txt"), ["allow_always", "allow_always", "allow_always", "deny"], "這一輪都放行的影響不只一次");
}

struct Procs(Vec<(u32, u32, &'static str, String)>);

impl crate::launch::switch::Os for Procs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.0.iter().find(|p| p.0 == pid).map(|p| p.3.clone())
    }
    fn processes(&self) -> Vec<crate::launch::switch::Proc> {
        self.0.iter().map(|p| crate::launch::switch::Proc { pid: p.0, ppid: p.1, name: p.2.into() }).collect()
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        Some(if pid == MUX_PID { 1000 } else { 10_000 })
    }
    fn close_window(&self, _pid: u32) -> bool {
        panic!("認程序不能送關閉訊息")
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        panic!("認程序不能結束程序")
    }
}

#[test]
fn _6437_codex_的程序從自己那一格找_別格的_codex_與別的程式不算() {
    let (rig, id) = asking_codex(THREAD, "codex-approval-exec.synthetic.txt");
    let me = code_of("小乙");
    let nonce = rig.svc.inner.lock().unwrap().sessions.iter().find(|s| s.id == id).and_then(|s| s.exit_nonce.clone()).unwrap();
    let wrap = |nonce: &str| crate::launch::local::win_cmdline(&crate::launch::local::mux_wrapped_argv_sh(&["codex".to_string()], nonce, &[]));
    let row = |pid, parent, exe, line: &str| (pid, parent, exe, line.to_string());
    let others = || vec![row(MUX_PID, 1, "wezterm", ""), (300, MUX_PID, "sh", wrap("other")), row(301, 300, "codex", "codex resume x"), (200, MUX_PID, "sh", wrap(&nonce)), row(202, 200, "bash", "bash")];
    rig.runner.inner.descendants.borrow_mut().extend([200, 201, 202, 300, 301]);
    assert_eq!(rig.svc.codex_process_of(&Procs(others()), &me), None);
    let mut all = others();
    all.push((201, 200, "codex", format!("codex resume {THREAD}")));
    assert_eq!(rig.svc.codex_process_of(&Procs(all), &me), Some(201));
    assert_eq!(rig.svc.codex_process_of(&Procs(others()), &code_of("別人")), None);
}

#[test]
fn _6437_claude_夥伴的詢問卡照舊能答_不帶新欄位() {
    let rig = permission_rig();
    let offer = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    let body = crate::perm_remote::offer_body(&offer);
    assert!(!offer.answer_in_window && body.get("answer_in_window").is_none() && !body.to_string().contains("needs_text"));
    rig.svc.phone_answer_with(&code_of("小乙"), &offer.hash, 1, Some(SESSION_PID)).unwrap();
    assert_eq!(sent(&rig), ["1"]);
}
