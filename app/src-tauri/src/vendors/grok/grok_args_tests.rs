use super::*;

fn of(line: &str) -> Carried {
    plan(&line.split(' ').filter(|w| !w.is_empty()).map(String::from).collect::<Vec<_>>())
}

#[test]
fn _6523_每次都問和先規劃帶過去_兩種寫法都認_給兩次用最後一個() {
    assert_eq!(of("--permission-mode default"), Carried { mode: Some("default"), dropped: vec![] });
    assert_eq!(of("--permission-mode=plan"), Carried { mode: Some("plan"), dropped: vec![] });
    assert_eq!(of("--permission-mode default --permission-mode=plan").mode, Some("plan"));
    assert_eq!(of(""), Carried::default());
}

#[test]
fn _6523_會放寬權限的都不帶_列進沒帶過來() {
    for loose in ["acceptEdits", "auto", "dontAsk", "bypassPermissions", "--always-approve"] {
        assert_eq!(of(&format!("--permission-mode {loose}")).mode, None, "{loose}");
        assert!(of(&format!("--permission-mode {loose}")).dropped.contains(&"--permission-mode".to_string()), "{loose}");
    }
    assert_eq!(of("--always-approve"), Carried { mode: None, dropped: vec!["--always-approve".into()] });
}

#[test]
fn _6523_對話自己會記得的型號與思考強度_選對話的_第一句話_都不列() {
    assert_eq!(of("-m grok-4.7 --effort high --model=x --reasoning-effort=low -r abc -c --cwd /a 幫我看這個"), Carried::default());
}

#[test]
fn _6523_不認得的只列名字不列值_雙減號之後不看() {
    assert_eq!(of("--rules=sk-secret --add-dir /home/我 -- --always-approve").dropped, ["--rules", "--add-dir"]);
}
