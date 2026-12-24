use super::*;

fn plan_of(a: &[&str]) -> (Option<String>, Vec<String>) {
    let c = plan(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    (c.model, c.dropped)
}

#[test]
fn _6523_型號三種寫法都帶_給兩次用最後一個() {
    for a in [&["-m", "grok-4.7"][..], &["--model", "grok-4.7"], &["--model=grok-4.7"], &["-m=grok-4.7"], &["-m", "grok-4.6", "--model", "grok-4.7"]] {
        assert_eq!(plan_of(a), (Some("grok-4.7".into()), vec![]), "{a:?}");
    }
}

#[test]
fn _6523_不認得的列名字不列值_第一句話與選對話的不算() {
    let (model, dropped) = plan_of(&["--always-approve", "--rules=sk-secret", "--effort", "high", "-r", "01a16c6d", "--resume=abc", "--cwd", "/p", "-c", "幫我看這個", "--", "--api-key"]);
    assert_eq!(model, None);
    assert_eq!(dropped, ["--always-approve", "--rules", "--effort"]);
}

#[test]
fn _6523_型號的值不合格或沒給就不帶_列進沒帶過來() {
    for a in [&["-m"][..], &["-m", "--yolo"], &["--model", "a;rm -rf"], &["--model="], &["--model=$(id)"]] {
        let (model, dropped) = plan_of(a);
        assert_eq!(model, None, "{a:?}");
        assert!(dropped.contains(&"--model".to_string()), "{a:?} {dropped:?}");
    }
}
