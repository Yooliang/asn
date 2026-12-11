use crate::headless_remote::{self, RemoteCmd};
use super::pair_cmd::PairCmd;

const HEADLESS: &str = include_str!("../../headless.rs");
const AGENT: &str = include_str!("agent.rs");
const RUN: &str = include_str!("run.rs");
const PAIR_CMD: &str = include_str!("pair_cmd.rs");
const WORDS: &str = include_str!("words.rs");

fn body_of<'a>(src: &'a str, head: &str) -> &'a str {
    let start = src.find(head).unwrap_or_else(|| panic!("找不到 {head}"));
    let rest = &src[start..];
    let end = rest[head.len()..].find("\nfn ").or_else(|| rest[head.len()..].find("\npub fn ")).map(|i| i + head.len()).unwrap_or(rest.len());
    &rest[..end]
}

fn at(src: &str, needle: &str) -> usize {
    src.find(needle).unwrap_or_else(|| panic!("找不到 {needle}"))
}

#[test]
fn 無視窗橋的兩種模式各自只起一次授權代理() {
    assert_eq!(HEADLESS.matches("crate::login_phone::Agent::new(").count(), 1, "整個檔案只在共用函式裡建一次");
    assert_eq!(HEADLESS.matches("spawn_presence(&relay, agent, &work_dir)").count(), 2);
    assert_eq!(body_of(HEADLESS, "fn run(o: RunOpts)").matches("spawn_presence(").count(), 1);
    assert_eq!(body_of(HEADLESS, "fn run_inbox(").matches("spawn_presence(").count(), 1);
    assert_eq!(HEADLESS.matches("spawn_headless(").count(), 1, "在線回報迴圈只在共用函式裡起");
    let helper = body_of(HEADLESS, "fn spawn_presence(");
    assert!(at(helper, "login.reap_stale()") < at(helper, "spawn_headless("), "先收上次的殘留再開始接請求");
    assert!(at(helper, "update.on_report()") < at(helper, "authorize.on_report()"));
}

#[test]
fn 取請求前先過閘_處理順序固定() {
    let on_report = body_of(AGENT, "pub async fn on_report(");
    assert!(at(on_report, "(self.gate)()") < at(on_report, "take_setup_request_for_mode(MODE)"));
    let decide = body_of(AGENT, "async fn decide_and_run(");
    let order = ["(self.gate)()", "check_unseen_in(", "key_exists(", "verify::evaluate(", "record_in(", "binary::check(", "run::run(plan)"];
    let positions: Vec<usize> = order.iter().map(|n| at(decide, n)).collect();
    assert!(positions.windows(2).all(|w| w[0] < w[1]), "{positions:?}");
}

#[test]
fn 授權代理從不上傳設備公鑰_上傳只在配對命令() {
    assert!(!AGENT.contains("publish"));
    assert!(!RUN.contains("publish"));
    assert_eq!(PAIR_CMD.matches("live::publish(").count(), 1);
    let pair_branch = body_of(PAIR_CMD, "pub fn execute(");
    assert!(at(pair_branch, "(s.publish)()") > at(pair_branch, "PairCmd::Pair =>"));
    assert!(at(pair_branch, "(s.publish)()") < at(pair_branch, "record::issue("), "上傳成功才發碼");
}

#[test]
fn 能力只經一個出口送_由遠端管理開關決定() {
    assert_eq!(AGENT.matches("set_caps_source(").count(), 1);
    let ctor = body_of(AGENT, "pub fn with_config(");
    assert!(ctor.contains("gate().then("));
}

#[test]
fn 記錄與畫面的格式字串不帶授權碼與配對碼() {
    for (name, src) in [("agent", AGENT), ("run", RUN), ("pair_cmd", PAIR_CMD)] {
        for line in src.lines().filter(|l| ["self.say(", "log.line(", ".line(&format!", "elog!("].iter().any(|k| l.contains(k))) {
            for banned in ["{code", "&code", "(code", "l.code", "secret", "Secret", "payload", "sig}"] {
                assert!(!line.contains(banned), "{name}: {line}");
            }
        }
    }
}

#[test]
fn 授權碼只經標準輸入_程式裡沒有把它放進參數或環境() {
    assert!(!RUN.contains(".arg(") && !RUN.contains(".env("));
    assert!(!AGENT.contains("Secret::") && !PAIR_CMD.contains("Secret::"));
    assert_eq!(RUN.matches("Secret::new(").count(), 1);
}

#[test]
fn 新增的程式不寫任何註解() {
    for (name, src) in [("agent", AGENT), ("run", RUN), ("pair_cmd", PAIR_CMD), ("words", WORDS)] {
        for l in src.lines() {
            let t = l.trim_start();
            assert!(!t.starts_with("//") && !t.starts_with("/*"), "{name}: {l}");
        }
    }
}

#[test]
fn 命令列_pair_與_fingerprint_認得_打錯回錯() {
    let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(headless_remote::parse(&a(&["pair"])).unwrap(), RemoteCmd::Pair(PairCmd::Pair));
    assert_eq!(headless_remote::parse(&a(&["fingerprint"])).unwrap(), RemoteCmd::Pair(PairCmd::Fingerprint));
    assert!(headless_remote::parse(&a(&["pair", "now"])).is_err());
    assert!(headless_remote::parse(&a(&["fingerprint", "x"])).is_err());
    let usage = crate::headless::usage();
    for k in ["remote pair", "remote fingerprint", "SSH", "夥伴視窗"] {
        assert!(usage.contains(k), "{k}");
    }
    let d = tempfile::tempdir().unwrap();
    assert_eq!(headless_remote::execute(d.path(), RemoteCmd::Pair(PairCmd::Pair)).unwrap_err(), headless_remote::PAIR_NEEDS_BACKEND);
}

#[test]
fn 遠端管理開了的回覆提到怎麼配對() {
    let d = tempfile::tempdir().unwrap();
    let out = headless_remote::execute(d.path(), RemoteCmd::Set(headless_remote::Which::Manage, true)).unwrap();
    assert!(out.contains("asn-bridge remote pair") && out.contains("SSH"), "{out}");
}

#[test]
fn 登入主機清單與桌面版的官方網域規則一致() {
    for h in crate::device_relay::CLAUDE_LOGIN_HOSTS {
        let url = format!("https://{h}/cai/oauth/authorize?x=1");
        assert!(crate::agent_setup::claude_login::host_allowed(&url), "{h}");
        assert!(crate::device_relay::url_ok(&url, "claude"), "{h}");
    }
    assert!(!crate::device_relay::url_ok("https://console.anthropic.com/x", "claude"));
    assert!(!crate::device_relay::url_ok("https://platform.claude.com/x", "claude"));
    assert!(!crate::device_relay::url_ok("https://claude.com.evil.example/x", "claude"));
}

#[test]
fn 看畫面的入口維持原樣_沒有金鑰庫就不能被看_先擋再上傳() {
    let view = include_str!("../../view/headless_view.rs");
    let serve = body_of(view, "pub async fn serve<");
    assert!(at(serve, "if !can_view(&data_dir)") < at(serve, "publish_until_ok("));
    assert!(view.contains("device_id::can_be_viewed_here(data_dir) && bridge::remote_management_on(data_dir)"));
}

#[test]
fn 回到手機的失敗句子只經對照表_沒有把原文或系統錯誤接進去() {
    let report = body_of(RUN, "pub fn report_of(");
    assert!(report.contains("words::for_failure("), "失敗一律走對照表");
    assert!(!report.contains("e.clone()"), "失敗原文不能原樣回報");
    for (name, src) in [("agent", AGENT), ("run", RUN), ("words", WORDS)] {
        for l in src.lines().filter(|l| l.contains("{e}") || l.contains("{original}") || l.contains("{raw}")) {
            let to_log = ["self.say(", "log.line(", "elog!(", ".line(&format!"].iter().any(|k| l.contains(k));
            assert!(to_log, "{name}: 原文只能寫進記錄：{l}");
        }
        for l in src.lines().filter(|l| l.contains("Failed(format!") || l.contains("Err(format!")) {
            assert!(!l.contains('{'), "{name}: 回報的失敗句子不能帶變數：{l}");
        }
    }
}
