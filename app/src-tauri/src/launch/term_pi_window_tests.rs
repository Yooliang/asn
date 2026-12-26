use super::*;
use crate::launch::win_term::WinOpenError;

mod mux_down { include!("term_pi_mux_down_tests.rs"); }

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
    assert!(include_str!("term/facade.rs").contains("TermService::start_pi_with(self, cwd, argv, env, hidden)?"), "背景開的意思要交進開窗那支");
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
    assert_ne!(rig.svc.stop_partner(&id), Err("這個視窗不在共用的終端服務裡".to_string()));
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
    assert!(rig.svc.list().iter().any(|t| t.id == id), "終端面板照舊列出這個 pi");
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
