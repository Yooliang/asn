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

fn hold(rig: &Rig, id: &str, who: &str) {
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().partner_id = Some(who.parse().unwrap());
}

fn typed(rig: &Rig) -> Vec<String> {
    rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.last().cloned()).collect()
}

#[test]
fn _6565_pi_的視窗_照名字與代號都找得到_看得到畫面也打得進字() {
    let rig = fixed_rig();
    let id = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap().0;
    hold(&rig, &id, "p_00000000000000000001");
    let who: PartnerId = "p_00000000000000000001".parse().unwrap();
    assert_eq!(rig.svc.partner_term_id("小皮"), Ok(id.clone()), "別台送來的是名字");
    assert_eq!(rig.svc.term_id_of_partner(Some(&who)), Ok(id.clone()), "這台照代號找");
    assert!(rig.svc.in_service_of_partner(Some(&who)));
    assert_eq!(rig.svc.partner_term_state(Some(&who)).state, crate::launch::term::TermState::Ok, "對話頁問終端在不在");
    *rig.runner.inner.screen.borrow_mut() = "pi 的畫面\n".into();
    let (shown, _) = crate::launch::term_port::read_screen(&rig.svc, "小皮", crate::launch::term::REMOTE_META_MAX_AGE).unwrap();
    assert!(shown.contains("pi 的畫面"), "{shown}");
    for key in ["你好", "\r"] {
        rig.svc.view_input(&id, key, false).unwrap();
    }
    assert_eq!(typed(&rig), ["你好", "\r"]);
}

#[test]
fn _6565_終端面板自己開的列不是夥伴_照舊找不到() {
    let rig = fixed_rig();
    let id = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap().0;
    hold(&rig, &id, "p_00000000000000000001");
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().profile = "grok".into();
    assert!(rig.svc.partner_term_id("小皮").is_err());
    assert!(!rig.svc.in_service_of_partner(Some(&"p_00000000000000000001".parse().unwrap())));
}

#[test]
fn _6565_pi_改名後終端標題跟著改_用新名字找得到() {
    let rig = fixed_rig();
    let id = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env()).unwrap().0;
    assert_eq!(rig.svc.relabel_partner("小皮", "小波"), Relabel::Done { rows: 1 });
    assert_eq!(rig.svc.partner_term_id("小波"), Ok(id));
    assert!(rig.svc.partner_term_id("小皮").is_err());
}
