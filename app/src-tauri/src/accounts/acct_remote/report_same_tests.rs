use super::tests::{acct, codex};
use super::*;
use sha2::{Digest, Sha256};

const GOLDEN: &str = include_str!("../../../tests/golden/acct-report.json");

#[derive(Clone, Copy, Default)]
struct Case {
    claude: usize,
    codex: usize,
    grok: usize,
    gemini: usize,
    codex_saved: usize,
    minimax: usize,
    claude_extra: usize,
    own: usize,
    trouble: bool,
}

fn windows(left: usize) -> Vec<Value> {
    vec![json!({ "name": "weekly", "left_pct": left })]
}

fn read_for(emails: impl Iterator<Item = String>) -> HashMap<String, Vec<Value>> {
    emails.enumerate().map(|(i, email)| (email, windows(40 + i))).collect()
}

fn claude_list(n: usize) -> Vec<AccountInfo> {
    (0..n).map(|i| AccountInfo { login_incomplete: i == 1, usable_at_ms: (i == 2).then_some(1_792_832_400_000), ..acct(&format!("c{i}@x.test"), i == 0) }).collect()
}

fn own(n: usize) -> Vec<Value> {
    [("claude", "c1@x.test"), ("claude", "mine@x.test"), ("grok", "mine@x.test"), ("minimax", "mine@x.test")].iter().take(n).enumerate().map(|(i, (vendor, email))| json!({ "vendor": vendor, "email": email, "plan": "", "windows": windows(10 + i) })).collect()
}

fn sent(case: Case) -> Vec<Value> {
    let list = claude_list(case.claude);
    let login = [None, Some(codex("o@x.test", "plus", "chatgpt")), Some(codex("o@x.test", "plus", "apikey"))].into_iter().nth(case.codex).unwrap();
    let grok: Vec<_> = (0..case.grok).map(|i| crate::grok_accounts::GrokAccount { email: format!("g{i}@x.test"), current: i == 0, saved: true }).collect();
    let gemini: Vec<Value> = (0..case.gemini).map(|i| json!({ "vendor": "gemini", "email": format!("m{i}@x.test"), "plan": "Google AI Pro", "current": i == 0, "windows": windows(30) })).collect();
    let saved: Vec<_> = (0..case.codex_saved).map(|i| crate::codex_library::CodexAccount { email: if i == 1 { "o@x.test".into() } else { format!("o{i}@x.test") }, plan: "pro".into(), current: false }).collect();
    let fail = crate::claude_quota::FailReport { email: "C0@x.test".into(), fail: crate::claude_quota::QuotaFail::Timeout, ok_at_ms: Some(1_792_832_400_000) };
    let claude_windows: HashMap<_, _> = (case.claude > 0).then(|| ("c0@x.test".to_string(), windows(90))).into_iter().collect();
    let grok_read = read_for((1..case.grok).map(|i| format!("g{i}@x.test")));
    let minimax_read = read_for((0..case.minimax).map(|i| format!("x{i}@x.test")));
    let extra_read = read_for((0..case.claude_extra).map(|i| format!("c{}@x.test", i * 24)));
    let told = crate::claude_report::Told { windows: claude_windows, login_failed: case.trouble, sub: (case.trouble.then(|| "C0@x.test".into()), Sub::Lapsed), fail: case.trouble.then_some(fail) };
    let groups = [crate::claude_report::report_rows(&list, &told), crate::codex_report::report_rows(login.as_ref(), &windows(50), &saved), crate::grok_report::report_rows(&grok), crate::gemini_report::report_rows(gemini)];
    every_attempt(&groups, &crate::quota_readers::ReadWindows::from([("grok", grok_read), ("minimax", minimax_read), ("claude", extra_read)]), own(case.own))
}

fn show(attempts: &[Value]) -> Vec<String> {
    attempts.iter().map(Value::to_string).collect()
}

fn named() -> Vec<(&'static str, Case)> {
    let four = Case { claude: 3, codex: 1, grok: 2, gemini: 2, ..Default::default() };
    vec![
        ("什麼都沒有", Case::default()),
        ("只有 Claude", Case { claude: 3, ..Default::default() }),
        ("只有 Claude、登入失效又讀不到額度", Case { claude: 3, trouble: true, ..Default::default() }),
        ("只有 Gemini", Case { gemini: 2, ..Default::default() }),
        ("四家都有", four),
        ("四家都有、登入失效又讀不到額度", Case { trouble: true, ..four }),
        ("Codex 用金鑰", Case { codex: 2, ..four }),
        ("再加 Claude 額外帳號、MiniMax、另存的 Codex、代理自己的帳號", Case { codex_saved: 2, minimax: 1, claude_extra: 3, own: 4, ..four }),
        ("超過二十筆", Case { claude: 25, codex: 1, grok: 7, gemini: 2, codex_saved: 2, minimax: 2, claude_extra: 3, own: 4, trouble: true }),
    ]
}

fn every() -> impl Iterator<Item = Case> {
    let sizes = |list: &'static [usize]| list.iter().copied();
    sizes(&[0, 1, 3, 14, 19, 25]).flat_map(move |claude| {
        sizes(&[0, 1, 2]).flat_map(move |codex| {
            sizes(&[0, 2, 7]).flat_map(move |grok| {
                sizes(&[0, 2, 6]).flat_map(move |gemini| {
                    sizes(&[0, 2, 7]).flat_map(move |codex_saved| {
                        sizes(&[0, 2]).flat_map(move |minimax| {
                            sizes(&[0, 3]).flat_map(move |claude_extra| sizes(&[0, 4]).flat_map(move |own| [false, true].map(|trouble| Case { claude, codex, grok, gemini, codex_saved, minimax, claude_extra, own, trouble })))
                        })
                    })
                })
            })
        })
    })
}

fn produced() -> Value {
    let mut all = Sha256::new();
    let mut count = 0;
    for case in every() {
        all.update(show(&sent(case)).join("\n"));
        all.update(b"\n\n");
        count += 1;
    }
    let cases: serde_json::Map<String, Value> = named().into_iter().map(|(name, case)| (name.to_string(), json!(show(&sent(case))))).collect();
    json!({ "cases": cases, "combinations": { "count": count, "sha256": format!("{:x}", all.finalize()) } })
}

#[test]
fn 送給後台的每一份和重送順序_跟改成登記之前逐字相同() {
    let (now, before) = (produced(), serde_json::from_str::<Value>(GOLDEN).unwrap());
    for (name, attempts) in before["cases"].as_object().unwrap() {
        assert_eq!(&now["cases"][name], attempts, "{name}");
    }
    assert_eq!(now, before, "{now}");
}

#[test]
fn 多登記一家就會一起回報_舊後台的那兩份不帶() {
    let row = json!({ "vendor": "someone", "email": "s@x.test", "plan": "", "current": true });
    let someone = VendorRows { vendor: "someone", rows: vec![row.clone()], places: Some(1), backend: Backend::Newest, ..Default::default() };
    let list = claude_list(25);
    let login = codex("o@x.test", "plus", "chatgpt");
    let groups = [crate::claude_report::report_rows(&list, &Default::default()), crate::codex_report::report_rows(Some(&login), &[], &[]), someone];
    let sent = every_attempt(&groups, &Default::default(), vec![]);
    let rows = |i: usize| sent[i]["accounts"].as_array().unwrap();
    assert_eq!((sent.len(), rows(0).len(), rows(0).last()), (3, 20, Some(&row)));
    assert!(!rows(1).contains(&row) && !rows(2).contains(&row));
}
