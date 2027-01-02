use super::ClaudeScreenKind as K;
use super::*;

const PLAIN: &str = include_str!("../../../tests/fixtures/plain-permission/claude-2.1.358-auto-mode.txt");
const NUMBERED: &str = include_str!("../../../tests/fixtures/term-screens/claude-permission-tab-footer.txt");

fn on_yes() -> String {
    PLAIN.replace(" ❯ No", "   No").replace("   Yes", " ❯ Yes")
}

#[test]
fn _8005_先_no_再_yes_沒有編號的框也是權限框_同意只算這一次() {
    for (text, cursor) in [(PLAIN.to_string(), 0), (on_yes(), 1)] {
        let s = classify(&text).expect("認得出來");
        assert_eq!((s.kind, s.cursor, s.allow_once, s.deny), (K::Permission, cursor, Some(2), Some(1)), "{text}");
        let full: Vec<(u32, String, OptionKind)> = phone_options_full(&s).into_iter().map(|o| (o.n, o.label, o.kind)).collect();
        assert_eq!(full, [(1, "No".to_string(), OptionKind::Deny), (2, "Yes".to_string(), OptionKind::AllowOnce)]);
        let old: Vec<(u32, String)> = phone_options(&s, true).into_iter().map(|o| (o.n, o.label)).collect();
        assert_eq!(old, [(1, PHONE_DENY.to_string()), (2, PHONE_ALLOW_ONCE.to_string())]);
    }
}

#[test]
fn _8005_框裡看得到要跑的指令與原因_游標移動字不變() {
    let p = permission_text(PLAIN).unwrap();
    assert!(p.complete);
    for part in ["touch /tmp/w/fkr/pp2", "so this one needs your approval", "Do you want to proceed?"] {
        assert!(p.text.contains(part), "{part}：{}", p.text);
    }
    assert!(!p.text.contains('❯') && !p.text.contains("I will run it"), "{}", p.text);
    assert_eq!(p.text, permission_text(&on_yes()).unwrap().text);
}

#[test]
fn _8005_有編號的照舊送數字_字也照舊帶游標() {
    let s = classify(NUMBERED).unwrap();
    assert_eq!((s.kind, s.allow_once), (K::Permission, Some(1)));
    assert!(!needs_arrows(&s) && permission_text(NUMBERED).unwrap().text.contains("❯ 1. Yes"));
    assert!(needs_arrows(&classify(PLAIN).unwrap()));
}

#[test]
fn _8005_不是剛好這兩項_或上面不是在問要不要做_不當權限框() {
    for other in [
        PLAIN.replace("   Yes", "   Yes\n   Yes, and don't ask again"),
        PLAIN.replace("   Yes", "   Yes, always"),
        PLAIN.replace(" ❯ No", " ❯ Yes").replacen("   Yes", "   No", 1),
        PLAIN.replace("Do you want to proceed?", "Pick one"),
    ] {
        let s = classify(&other);
        assert_ne!(s.as_ref().map(|s| s.kind), Some(K::Permission), "{other}");
        assert!(permission_text(&other).is_none());
    }
}

fn running(cmd: &str) -> String {
    PLAIN.replacen("╌\n touch /tmp/w/fkr/pp2\n╌", &format!("╌\n{cmd}\n╌"), 1)
}

#[test]
fn _8005_指令尾端有編號清單_框照樣認得() {
    for cmd in [
        " cat > notes.md << 'EOF'\n 1. 改名單\n 2. 改提示\n EOF",
        " gh pr create --body \"做了：\n 1. 改名單\n 2. 改提示\"",
        " cat > notes.md << 'EOF'\n     1. 改名單\n     2. 改提示\n EOF",
    ] {
        let text = running(cmd);
        assert!(text.contains(cmd), "樣本換到了指令");
        let s = classify(&text).expect("認得出來");
        assert_eq!((s.kind, s.allow_once, s.deny), (K::Permission, Some(2), Some(1)), "{cmd}");
        assert!(permission_text(&text).unwrap().text.contains("1. 改名單"));
    }
}

#[test]
fn _8005_指令裡自己的游標照原樣給_只拿掉選單那一行的() {
    let text = running(" cat << E\n ❯ No\n   Yes\n E");
    let shown = permission_text(&text).unwrap().text;
    assert_eq!(shown.matches('❯').count(), 1, "{shown}");
    assert!(shown.contains(" cat << E\n ❯ No\n   Yes\n E"));
}
