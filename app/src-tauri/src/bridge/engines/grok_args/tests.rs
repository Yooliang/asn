use super::*;

fn plan_of(a: &[&str]) -> (Option<String>, Vec<String>) {
    let c = plan(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    (c.mode, c.dropped)
}

#[test]
fn _6523_每次都問的權限模式要帶_不然接回後會少問() {
    for (a, want) in [(&["--permission-mode", "default"][..], "default"), (&["--permission-mode=plan"], "plan"), (&["--permission-mode", "plan", "--permission-mode", "default"], "default")] {
        assert_eq!(plan_of(a), (Some(want.into()), vec![]), "{a:?}");
    }
}

#[test]
fn _6523_放寬的權限不自動帶_列進沒帶過來() {
    for bad in ["acceptEdits", "auto", "dontAsk", "bypassPermissions", "a;rm -rf", "--yolo", ""] {
        assert_eq!(plan_of(&["--permission-mode", bad]).0, None, "{bad}");
        assert!(plan_of(&["--permission-mode", bad]).1.contains(&"--permission-mode".to_string()), "{bad}");
    }
    assert_eq!(plan_of(&["--always-approve"]), (None, vec!["--always-approve".to_string()]));
}

#[test]
fn _6523_型號與思考強度對話自己記得_不帶也不列() {
    for a in [&["-m", "grok-4.7"][..], &["--model", "grok-4.7"], &["--model=grok-4.7"], &["-m=grok-4.7"], &["--effort", "high"], &["--reasoning-effort=low"]] {
        assert_eq!(plan_of(a), (None, vec![]), "{a:?}");
    }
}

#[test]
fn _6523_不認得的列名字不列值_第一句話與選對話的不算() {
    let (mode, dropped) = plan_of(&["--always-approve", "--rules=sk-secret", "--sandbox", "strict", "-r", "01a16c6d", "--resume=abc", "--cwd", "/p", "-c", "幫我看這個", "--", "--api-key"]);
    assert_eq!(mode, None);
    assert_eq!(dropped, ["--always-approve", "--rules", "--sandbox"]);
}
