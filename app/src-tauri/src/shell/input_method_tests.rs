use super::*;

#[test]
fn 使用者設的輸入法排在最前面_後面一定接內建的() {
    assert_eq!(order(Some("ibus"), None, None), "ibus:gtk-im-context-simple");
    assert_eq!(order(None, Some("fcitx"), None), "fcitx:gtk-im-context-simple");
    assert_eq!(order(Some("fcitx"), Some("ibus"), Some("@im=fcitx")), "fcitx:ibus:gtk-im-context-simple");
}

#[test]
fn 什麼都沒設就用內建的_不讓_gtk_照語言挑到_xim() {
    assert_eq!(order(None, None, None), "gtk-im-context-simple");
    assert_eq!(order(Some(""), Some(" : "), Some("")), "gtk-im-context-simple");
}

#[test]
fn 設成_xim_的改用_xmodifiers_說的那一個() {
    assert_eq!(order(Some("xim"), None, Some("@im=fcitx")), "fcitx:gtk-im-context-simple");
    assert_eq!(order(Some("xim:ibus"), Some("xim"), None), "ibus:gtk-im-context-simple");
    assert_eq!(order(Some("xim"), None, Some("@im=none")), "gtk-im-context-simple");
    assert_eq!(order(None, None, Some("@im=hime")), "hime:gtk-im-context-simple");
}

#[test]
fn 只有環境變數寫_xim_才需要改環境變數() {
    assert!(asks_for_xim(Some("xim")));
    assert!(asks_for_xim(Some("ibus:xim")));
    assert!(!asks_for_xim(Some("ibus")));
    assert!(!asks_for_xim(None));
}
