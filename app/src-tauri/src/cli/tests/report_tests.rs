use super::*;
use crate::inbox_mode::report::{read, Report};

fn inbox_node(on: bool) -> Fx {
    let mut f = fx("http://127.0.0.1:9", None);
    f.env.unattended = on;
    f
}

fn said(f: &Fx) -> Report {
    read(&crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"))).unwrap()
}

fn run(f: &Fx, line: &str) -> (i32, String, String) {
    let argv: Vec<&str> = std::iter::once("report").chain(line.split(' ').filter(|p| !p.is_empty())).collect();
    go(&f.env, &argv, "")
}

#[test]
fn _9240_額度用完_登入失效_做完一輪_各記各的() {
    let f = inbox_node(true);
    assert_eq!(run(&f, "limit --until 4102444800").0, 0);
    assert!(!said(&f).limit.unwrap().known, "太遠的時間不當真");
    assert_eq!(run(&f, "limit --login").0, 0);
    assert!(said(&f).limit.unwrap().login);
    assert_eq!(run(&f, "ok"), (0, "noted ok\n".into(), String::new()));
    assert_eq!(said(&f).limit, None);
}

#[test]
fn _9240_第一次回報額度要講是哪一家_之後記得() {
    let f = inbox_node(true);
    let (code, _, err) = run(&f, "quota --weekly-used 60");
    assert_eq!(code, 1);
    assert!(err.contains("--vendor") && err.contains("muse"), "{err}");
    assert!(said(&f).quota.is_empty(), "沒講清楚就不記");
    assert_eq!(run(&f, "quota --vendor muse --weekly-used 60").0, 0);
    let who = said(&f).account.unwrap();
    assert_eq!((who.vendor.as_str(), who.email.as_str()), ("muse", "muse@t.asn.local"));
    assert_eq!(run(&f, "quota --weekly-used 75").0, 0);
    let now = said(&f);
    assert_eq!(now.account.unwrap().email, "muse@t.asn.local");
    assert_eq!(now.quota.iter().map(|w| (w.span.as_str(), w.left_pct)).collect::<Vec<_>>(), [("weekly", 25)]);
    let (code, _, err) = run(&f, "quota --five-hour-used 10");
    assert!(code == 1 && err.contains("每週"), "後台不收的當場講，不要說記好了：{err}");
    assert_eq!(said(&f).quota.len(), 1);
}

#[test]
fn _9240_型號和用量分次回報不互相洗掉() {
    let f = inbox_node(true);
    assert_eq!(run(&f, "usage --model spark-1 --context-used 5 --context-limit 10").0, 0);
    assert_eq!(run(&f, "usage --session conv-12345678 --new 1 --output 2 --cache-read 3 --compact 0").0, 0);
    let r = said(&f);
    assert_eq!((r.model.as_deref(), r.context_pct()), (Some("spark-1"), Some(50)));
    assert_eq!(run(&f, "usage --context-limit 0").0, 0);
    assert_eq!(said(&f).context_limit, None, "0 送出去會連用了多少都不顯示");
    let u = r.usage.unwrap();
    assert_eq!((u.new_tokens, u.output_tokens, u.cache_read_tokens, u.sub_tokens, u.compact), (1, 2, 3, 0, Some(0)));
}

#[test]
fn 寫錯的講得出哪裡錯_而且什麼都不記() {
    let f = inbox_node(true);
    for (line, hint) in [
        ("", "ok、limit、quota、usage"),
        ("usage", "沒有給任何要記的內容"),
        ("usage --nope 1", "--nope"),
        ("usage --model", "--model"),
        ("ok --login", "--login"),
        ("usage --session short --new 1 --output 1 --cache-read 1", "8 到 80"),
        ("usage --new 1", "--session"),
        ("limit --until 明天", "--until"),
        ("quota --vendor muse --weekly-used 101", "100"),
        ("quota --vendor 沒這家 --weekly-used 1", "claude"),
        ("quota --vendor muse --account 不是信箱 --weekly-used 1", "信箱"),
        ("quota --vendor muse --five-hour-used 10", "每週"),
        ("quota --vendor muse --account a@b@c.d --weekly-used 1", "信箱"),
        ("quota --vendor muse --weekly-until 1798764630", "百分比"),
        ("quota --vendor muse --weekly-used 1 --weekly-until 1798764630000", "毫秒"),
    ] {
        let (code, _, err) = run(&f, line);
        assert!(code == 1 && err.contains(hint), "{line}：{code} {err}");
    }
    assert_eq!(said(&f), Report::default());
}

#[test]
fn 不是收件匣模式的電腦不收() {
    let f = inbox_node(false);
    let (code, _, err) = run(&f, "ok");
    assert!(code == 2 && err.contains("run --inbox"), "{err}");
    assert_eq!(run(&f, "--help").0, 0);
}

#[test]
fn _9240_換了帳號_前一個帳號的額度不算到新的頭上() {
    let f = inbox_node(true);
    assert_eq!(run(&f, "quota --vendor claude --account A@x.test --weekly-used 90 --five-hour-used 10").0, 0);
    assert_eq!(run(&f, "quota --vendor claude --weekly-used 95").0, 0);
    let same = said(&f);
    assert_eq!((same.account.unwrap().email.as_str(), same.quota.len()), ("a@x.test", 2), "沒講信箱就是同一個帳號");
    assert_eq!(run(&f, "quota --vendor claude --account b@x.test --weekly-used 5").0, 0);
    let other = said(&f);
    assert_eq!(other.account.unwrap().email, "b@x.test");
    assert_eq!(other.quota.iter().map(|w| (w.span.as_str(), w.left_pct)).collect::<Vec<_>>(), [("weekly", 95)]);
}
