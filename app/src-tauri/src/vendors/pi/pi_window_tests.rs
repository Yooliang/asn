use super::*;
use crate::launch::win_term::WinOpenError;

mod mux_down { include!("pi_mux_down_tests.rs"); }

const NONCE: &str = "n0nce";

fn pi_env() -> EnvVars {
    [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into()
}

fn fixed_rig() -> Rig {
    TEST_NONCE.with(|n| *n.borrow_mut() = Some(NONCE.to_string()));
    mux_rig().0
}

fn spawned_args(rig: &Rig) -> Vec<String> {
    rig.runner.inner.clean_calls.borrow()[0].0.clone()
}

fn powershell_script(args: &[String]) -> String {
    let enc = &args[args.iter().position(|a| a == "-EncodedCommand").expect("pi 的窗要有包裝殼") + 1];
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, enc).unwrap();
    let wide: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&wide).unwrap()
}

fn open_with_user_secrets(rig: &Rig, env: &EnvVars) -> String {
    TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["CLAUDE_X".into(), "ASN_RELAY_KEY".into(), "ANTHROPIC_API_KEY".into()]);
    let opened = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), env);
    TEST_REGISTRY_NAMES.with(|n| n.borrow_mut().clear());
    opened.unwrap().0
}

#[test]
fn _3113_pi_的窗帶結束暗號_包裝殼不移除使用者環境變數() {
    let rig = fixed_rig();
    let id = open_with_user_secrets(&rig, &pi_env());
    let script = powershell_script(&spawned_args(&rig));
    assert!(script.contains("[asn-exit n0nce "), "{script}");
    let touched: Vec<&str> = script.lines().filter(|l| l.contains("$psi.EnvironmentVariables")).collect();
    assert_eq!(touched, ["$psi.EnvironmentVariables.Remove('PSExecutionPolicyPreference')", "$psi.EnvironmentVariables.Remove('PSModulePath')"], "只有包裝殼自己帶進來的兩個");
    let rows = rig.svc.inner.lock().unwrap().sessions.iter().map(|s| (s.id.clone(), s.exit_nonce.clone(), s.kind.clone())).collect::<Vec<_>>();
    assert_eq!(rows, [(id, Some(NONCE.to_string()), String::new())], "種類不動，只多暗號");
}

#[test]
fn _3113_pi_的包裝殼把開窗時給的_psmodulepath_原樣還回去() {
    let rig = fixed_rig();
    let mut env = pi_env();
    env.insert("PSModulePath".into(), "C:/mine".into());
    open_with_user_secrets(&rig, &env);
    let script = powershell_script(&spawned_args(&rig));
    assert!(script.contains("$psi.EnvironmentVariables['PSModulePath'] = 'C:/mine'"), "{script}");
}

#[test]
fn _3113_pi_的_sh_包裝殼不_unset_任何變數() {
    let mut rig = fixed_rig();
    rig.svc.set_partner_shell(PartnerShell::Sh);
    open_with_user_secrets(&rig, &pi_env());
    let args = spawned_args(&rig);
    let at = args.iter().position(|a| a == "asn-wrap").expect("pi 的窗要有包裝殼");
    let script = &args[at - 1];
    assert!(script.contains("[asn-exit n0nce ") && !script.contains("unset "), "{script}");
    assert_eq!(args[at + 1..], pi_argv(), "指令與參數原樣");
}

#[test]
fn _3113_pi_一開就以錯誤結束_回報開窗失敗並收掉窗格() {
    let rig = fixed_rig();
    *rig.runner.inner.screen.borrow_mut() = "pi 啟動失敗的輸出\n\n[asn-exit n0nce 1]\n".into();
    let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap_err();
    let WinOpenError::Exited(shown) = e else { panic!("應該是程式自己結束：{e:?}") };
    assert!(shown.starts_with("小皮 一開就結束了（結束碼 1），沒有開起來。"), "{shown}");
    assert_eq!(kill_panes(&rig.runner), 1);
    assert!(rig.svc.inner.lock().unwrap().sessions.is_empty());
}

#[test]
fn _3113_背景開的_pi_在盯有沒有一開就結束之前就藏起來() {
    let rig = make(default_profiles(), vec![]);
    let argv: Vec<String> = vec!["pi".into()];
    let (_, gui) = rig.svc.start_pi_with(Path::new(&rig.cwd), &argv, &pi_env(), true).unwrap();
    let hidden: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.first().is_some_and(|x| x == "hide-window")).collect();
    assert_eq!(hidden, [vec!["hide-window".to_string(), gui.to_string(), "0".to_string()]], "藏一次，而且在開始盯之前");
    assert!(!rig.runner.inner.sleeps.borrow().is_empty(), "藏完才開始盯");
    assert!(include_str!("../../launch/term/facade.rs").contains("TermService::start_pi_with(self, cwd, argv, env, hidden)?"), "背景開的意思要交進開窗那支");
}

#[test]
fn _3113_pi_結束後的窗格跟其他夥伴一樣收掉() {
    let rig = fixed_rig();
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    *rig.runner.inner.screen.borrow_mut() = "[asn-exit n0nce 0]\n".into();
    let dir = rig.svc.dir().unwrap();
    assert_eq!(rig.svc.sweep_exited(&dir), 1);
    assert_eq!(kill_panes(&rig.runner), 1);
    assert!(rig.svc.inner.lock().unwrap().sessions.is_empty());
}

fn open_tagged_pi(rig: &Rig) -> String {
    let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    rig.svc.test_tag_rows();
    id
}

fn pi_code() -> crate::partner::id::PartnerId {
    crate::launch::mux_watch::Member::from("小皮").id
}

#[test]
fn _8314_pi_也算進夥伴窗格的在線狀態與數量() {
    let rig = fixed_rig();
    open_tagged_pi(&rig);
    assert!(rig.svc.in_service_of_partner(Some(&pi_code())), "照代號找得到 pi 在服務裡");
    assert!(rig.svc.partner_in_service("小皮"), "照名字找得到 pi 在服務裡");
    assert_eq!(rig.svc.partner_term_state(Some(&pi_code())).state, TermState::Ok);
    assert_eq!(rig.svc.partner_term_counts(), (1, 0));
}

#[test]
fn _8314_pi_照名字與代號找得到終端_也關得掉() {
    let rig = fixed_rig();
    let id = open_tagged_pi(&rig);
    assert_eq!(rig.svc.partner_term_id("小皮"), Ok(id.clone()));
    assert_eq!(rig.svc.term_id_of_partner(Some(&pi_code())), Ok(id.clone()));
    assert_eq!(rig.svc.stop_partner(&id), Ok(()));
}

#[test]
fn _8314_重開時_pi_的窗格已結束_寄給它的信照樣退回() {
    let rig = fixed_rig();
    open_tagged_pi(&rig);
    *rig.runner.inner.screen.borrow_mut() = format!("[asn-exit {NONCE} 0]\n");
    let svc2 = restarted(&rig, true);
    svc2.reclaim().unwrap();
    assert_eq!(svc2.take_exited(), vec![crate::launch::mux_watch::Member::from("小皮")]);
}

#[test]
fn _8314_pi_的窗格不在服務裡_跟其他夥伴一樣兩輪後拿掉() {
    let rig = fixed_rig();
    open_tagged_pi(&rig);
    let dir = rig.svc.dir().unwrap();
    assert_eq!(rig.svc.sweep_missing(&dir, Some((MUX_PID, 1000)), true), 0);
    assert!(rig.svc.partner_alive(&pi_code()), "還在服務裡就算活著");
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    assert_eq!(rig.svc.sweep_missing(&dir, Some((MUX_PID, 1000)), true), 0, "第一輪先記著");
    assert!(!rig.svc.partner_alive(&pi_code()), "沒看到的那輪不算活著");
    assert_eq!(rig.svc.sweep_missing(&dir, Some((MUX_PID, 1000)), true), 1, "連兩輪沒看到才拿掉");
}

#[test]
fn _8314_重開時_pi_暫時接不回_狀態寫等待_也算進還沒接回的數量() {
    let rig = fixed_rig();
    open_tagged_pi(&rig);
    let svc2 = restarted(&rig, true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    svc2.reclaim().unwrap();
    assert_eq!(svc2.partner_term_state(Some(&pi_code())).state, TermState::Waiting);
    assert_eq!(svc2.partner_term_counts(), (0, 1));
}

#[test]
fn _7886_從手機關掉_asn_開的_pi_關的是它的窗格_不結束任何程序() {
    let rig = fixed_rig();
    let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    assert!(rig.svc.list().is_empty(), "終端面板不列 pi，關閉不靠面板那份清單");
    rig.svc.stop_partner(&id).expect("ASN 開的 pi 窗格在共用終端服務裡，要關得掉");
    assert_eq!(kill_panes(&rig.runner), 1);
    assert!(rig.runner.killed().is_empty(), "只關窗格，不結束終端服務");
    assert!(!has_row(&rig.svc, &id), "對照表的列拿掉了");
}

#[test]
fn _7886_終端服務換過之後_舊服務裡的_pi_列跟其他夥伴一樣收掉() {
    let (rig, paths) = mux_rig();
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    assert_eq!(stored_terms(&rig), 1);
    std::fs::write(&paths.pid, "4001 1000").unwrap();
    snap(&rig.svc).expect("新的終端服務活著");
    assert_eq!(stored_terms(&rig), 0, "舊服務的 pi 列收掉了");
    assert!(rig.svc.inner.lock().unwrap().sessions.is_empty());
    assert_eq!(kill_panes(&rig.runner), 0, "只拿掉對照表的列，不關任何窗格");
}

fn tab_titles(rig: &Rig) -> Vec<String> {
    rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).filter_map(|a| a.last().cloned()).collect()
}

fn stored_title(rig: &Rig) -> String {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    v["terms"][0]["title"].as_str().unwrap().to_string()
}

#[test]
fn _8320_pi_改名後分頁標題跟著變_照新名字找得到_重開接回仍是新名字() {
    let rig = fixed_rig();
    let id = open_tagged_pi(&rig);
    let renamed = format!("ASN:{id} 小皮二");
    assert_eq!(rig.svc.relabel_pi("小皮", "小皮二"), Relabel::Done { rows: 1 });
    assert_eq!(tab_titles(&rig).last(), Some(&renamed));
    assert_eq!(stored_title(&rig), renamed);
    assert_eq!(rig.svc.partner_term_id("小皮二"), Ok(id.clone()));
    assert!(rig.svc.partner_in_service("小皮二"));
    assert!(rig.svc.partner_term_id("小皮").is_err(), "舊名字找不到了");
    assert_eq!(rig.svc.partner_title_names(), ["小皮二"]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &renamed, 9, 0);
    let svc2 = restarted(&rig, true);
    svc2.reclaim().unwrap();
    assert_eq!(svc2.partner_term_id("小皮二"), Ok(id));
}

#[test]
fn _8320_重開時_pi_暫時接不回_改名也改到存檔的標題() {
    let rig = fixed_rig();
    let id = open_tagged_pi(&rig);
    let svc2 = restarted(&rig, true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    svc2.reclaim().unwrap();
    assert_eq!(svc2.partner_title_names(), ["小皮"]);
    assert_eq!(svc2.relabel_pi("小皮", "小皮二"), Relabel::Done { rows: 1 });
    assert_eq!(svc2.partner_title_names(), ["小皮二"]);
    assert_eq!(stored_title(&rig), format!("ASN:{id} 小皮二"));
}

#[test]
fn _8320_pi_和_claude_夥伴同名_改其中一位只動那一位的分頁標題() {
    let rig = fixed_rig();
    let claude = open_partner(&rig);
    let env: EnvVars = [("ASN_PI_NAME".to_string(), "小乙".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
    let (pi, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
    assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
    assert_eq!(rig.svc.partner_term_id("小丙"), Ok(claude));
    assert_eq!(rig.svc.partner_term_id("小乙"), Ok(pi.clone()), "pi 還是原本的名字");
    assert_eq!(rig.svc.relabel_partner("小丙", "小乙"), Relabel::Done { rows: 1 });
    assert_eq!(rig.svc.relabel_pi("小乙", "小皮"), Relabel::Done { rows: 1 });
    assert_eq!(rig.svc.partner_term_id("小皮"), Ok(pi));
    assert!(rig.svc.partner_term_id("小乙").is_ok(), "Claude 夥伴還是原本的名字");
    assert_eq!(rig.svc.relabel_pi("小皮", "小乙"), Relabel::Done { rows: 1 });
    let svc2 = restarted(&rig, true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    svc2.reclaim().unwrap();
    assert_eq!(svc2.relabel_pi("小乙", "小皮"), Relabel::Done { rows: 1 });
    assert_eq!(svc2.partner_title_names(), ["小乙", "小皮"], "暫時接不回的也只動那一位");
    assert_eq!(svc2.relabel_pi("小乙", "小丁"), Relabel::NoRows);
}

#[test]
fn _8320_兩位_pi_標題同名_分不出是哪一位時都不改() {
    let rig = fixed_rig();
    let a = open_tagged_pi(&rig);
    let b = open_tagged_pi(&rig);
    assert_ne!(a, b);
    let before = tab_titles(&rig);
    assert_eq!(rig.svc.relabel_pi("小皮", "小皮二"), Relabel::NoRows);
    assert_eq!(tab_titles(&rig), before);
    assert_eq!(rig.svc.partner_title_names(), ["小皮"]);
    let svc2 = restarted(&rig, true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    svc2.reclaim().unwrap();
    assert_eq!(svc2.relabel_pi("小皮", "小皮二"), Relabel::NoRows, "暫時接不回的也一樣");
}

#[test]
fn _8320_兩位_claude_夥伴標題同名_照舊都改() {
    let rig = fixed_rig();
    open_partner(&rig);
    open_partner(&rig);
    assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 2 });
}

#[test]
fn _8320_守門_pi_改名的出口在正式建置接到終端服務() {
    let part = |file: &str, from: &str, end: &str| {
        let src = crate::settings::src_scan::module_source(file).replace("\r\n", "\n");
        let at = src.rfind(from).unwrap_or_else(|| panic!("{file} 要有 {from}"));
        src[at..].split(end).next().unwrap().to_string()
    };
    assert!(part("bridge/partner_ops.rs", "    fn relabel_pi_terminal(&self, old: &str, new: &str) {\n        #[cfg(desktop)]", "\n    }\n").contains("crate::launch::term::relabel_pi(old, new)"));
    assert!(part("launch/term.rs", "pub(crate) fn relabel_pi(old: &str, new: &str) -> Relabel {", "\n}\n").contains("relabel_on_service(|t| t.relabel_pi(old, new))"));
    assert!(part("launch/term.rs", "fn relabel_on_service(", "#[cfg(not(all(term_host, not(test))))]").contains("GLOBAL.get().map(|t| apply(t))"));
}

#[test]
fn _8320_終端面板開的_grok_標題剛好同名_夥伴改名不動它() {
    let rig = fixed_rig();
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.rename(&id, "小皮").unwrap();
    assert!(rig.svc.partner_title_names().is_empty());
    assert_eq!(rig.svc.relabel_partner("小皮", "小皮二"), Relabel::NoRows);
    assert_eq!(rig.svc.relabel_pi("小皮", "小皮二"), Relabel::NoRows);
    assert_eq!(stored_title(&rig), format!("ASN:{id} 小皮"));
}

#[test]
fn _8320_終端面板不列_asn_開的_pi_也不能從那裡讀畫面_送字_代答_改名_關閉() {
    for rig in [fixed_rig(), make(default_profiles(), vec![])] {
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
        assert!(rig.svc.list().is_empty());
        let before = rig.runner.args().len();
        let refused = "這個夥伴視窗還不能從終端面板操作";
        assert_eq!(rig.svc.read(&id, 10).unwrap_err(), refused);
        assert_eq!(rig.svc.confirm_send(&id, "x", true).unwrap_err(), refused);
        assert_eq!(rig.svc.status(&id).unwrap_err(), refused);
        assert_eq!(rig.svc.answer(&id, "menu", 1).unwrap_err(), refused);
        assert_eq!(rig.svc.rename(&id, "改").unwrap_err(), refused);
        assert_eq!(rig.svc.stop(&id).unwrap_err(), refused);
        assert_eq!(rig.runner.args().len(), before, "拒絕時不下任何指令");
        assert!(rig.runner.killed().is_empty());
    }
}

#[test]
fn _8320_終端面板不列之後_看_pi_的畫面_看歷史_打字_關閉都照常() {
    use crate::launch::term_port::TermPort;
    let rig = fixed_rig();
    let id = open_tagged_pi(&rig);
    *rig.runner.inner.screen.borrow_mut() = "pi 的畫面".into();
    *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
    let (text, meta) = crate::launch::term_port::read_screen(&rig.svc, "小皮", Duration::from_secs(2)).unwrap();
    assert_eq!((text.as_str(), meta.cols, meta.rows), ("pi 的畫面", 120, 40));
    assert_eq!(rig.svc.view_history(&id, 200).unwrap().0, "pi 的畫面");
    let sent = count_cmd(&rig.runner, "send-text");
    TermPort::send(&rig.svc, &id, "好", false).unwrap();
    assert_eq!(count_cmd(&rig.runner, "send-text"), sent + 1, "字真的送進 pi 的窗格");
    assert_eq!(rig.svc.stop_partner(&id), Ok(()));
    assert_eq!(kill_panes(&rig.runner), 1);
}

#[test]
fn _8320_使用者自己開的_pi_接手後照舊列在終端面板_讀得到畫面() {
    let rig = make_adopt(100, 9, "pi", false);
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    let listed = rig.svc.list();
    assert_eq!((listed.len(), listed[0].profile.as_str(), listed[0].adopted), (1, "pi", true));
    *rig.runner.inner.screen.borrow_mut() = "自己開的 pi".into();
    assert_eq!(rig.svc.read(&id, 10).unwrap(), "自己開的 pi");
}
