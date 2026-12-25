use super::*;
use crate::launch::win_term::WinOpenError;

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

#[test]
fn _7855_終端服務裡的_pi_算進監看名單_沒有名字的_pi_面板不算_改名跟著改() {
    let rig = fixed_rig();
    let member = crate::launch::mux_watch::Member::from("小皮");
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &[("PATH".to_string(), "C:/bin".to_string())].into()).unwrap();
    rig.svc.test_tag_rows();
    let seen = rig.svc.mux_snapshot().unwrap();
    assert_eq!(seen.partners, [member]);
    assert_eq!(seen.keyless, 0);
    assert!(matches!(rig.svc.relabel_partner("小皮", "小乙"), Relabel::Done { rows: 1 }));
    assert_eq!(rig.svc.mux_snapshot().unwrap().partners.iter().map(|m| m.label.as_str()).collect::<Vec<_>>(), ["小乙"]);
}

#[test]
fn _7855_名字只算這次終端服務裡的夥伴列() {
    let of = |live, mux, partner| live_partner_label(live, mux, partner, (7, Some(9)), "3", "ASN:3 小皮");
    assert_eq!(of(Some((7, 9)), true, true), Some("小皮"));
    assert_eq!(of(None, true, true), Some("小皮"));
    assert_eq!(of(Some((7, 8)), true, true), None);
    assert_eq!(of(Some((7, 9)), false, true), None);
    assert_eq!(of(Some((7, 9)), true, false), None);
}

#[test]
fn _7886_關_pi_的窗格不推回去_換了終端服務以後舊列收掉_面板開的留著() {
    let rig = fixed_rig();
    let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    rig.svc.stop_partner(&id).unwrap();
    assert!(rig.svc.inner.lock().unwrap().sessions.is_empty());
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap();
    let (panel, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &[("PATH".to_string(), "C:/bin".to_string())].into()).unwrap();
    let dir = rig.svc.dir().unwrap();
    assert_eq!(rig.svc.sweep_missing(&dir, Some((MUX_PID + 1, 9_999)), false), 1);
    assert_eq!(rig.svc.inner.lock().unwrap().sessions.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [panel]);
}
