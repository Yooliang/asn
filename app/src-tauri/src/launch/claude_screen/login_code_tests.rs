use super::*;
use ClaudeScreenKind as K;

const GO_BACK: &str = include_str!("../../../tests/fixtures/login-code/claude-login-code-go-back.txt");
const CANCEL: &str = include_str!("../../../tests/fixtures/login-code/claude-login-code-cancel.txt");
const BAD_CODE: &str = include_str!("../../../tests/fixtures/login-code/claude-login-code-bad-code.txt");
const AFTER_MENU: &str = include_str!("../../../tests/fixtures/login-code/claude-login-code-after-menu.txt");
const METHOD: &str = include_str!("../../../tests/fixtures/term-screens/claude-login-method.txt");
const URL_FAKE: &str = "https://claude.ai/oauth/authorize?code=true&client_id=00000000-0000-0000-0000-000000000000&response_type=code&redirect_uri=https%3A%2F%2Fexample.test%2Fcb&scope=x&state=FAKE";
const RULE: &str = "────────────────────────────────────────";

fn kind_of(text: &str) -> Option<K> {
    classify(&text.replace("\r\n", "\n")).map(|s| s.kind)
}

fn with(from: &str, to: &str) -> String {
    assert!(GO_BACK.contains(from), "{from}");
    GO_BACK.replacen(from, to, 1)
}

#[test]
fn _3867_單上真畫面的四種樣子都認成等授權碼() {
    for (name, text) in [("上手前選第一項後", GO_BACK), ("上手後打登入指令", CANCEL), ("貼錯碼之後", BAD_CODE), ("選單捲在上面", AFTER_MENU)] {
        let s = classify(text).unwrap_or_else(|| panic!("{name} 認不出來"));
        assert_eq!(s.kind, K::LoginCode, "{name}");
        assert_eq!(status_code(s.kind), "login_code");
        assert!(s.question.is_empty() && s.options.is_empty() && s.allow_once.is_none() && s.deny.is_none() && !s.pickable && s.submit.is_none(), "{name}");
    }
}

#[test]
fn _3867_認出來也不給按鈕_不送手機_不放進沒進名單的視窗() {
    for text in [GO_BACK, CANCEL, BAD_CODE, AFTER_MENU] {
        let s = classify(text).unwrap();
        assert!(phone_options(&s, true).is_empty());
        assert!(phone_options_full(&s).is_empty());
        assert!(phone_text(text).is_none());
        assert!(!login_needs_command(&s));
    }
    assert!(!goes_to_phone("login_code") && !goes_to_window_ask("login_code"));
}

#[test]
fn _3867_只有登入方式選單仍是登入選單_不被新種類吞掉() {
    assert_eq!(kind_of(METHOD), Some(K::Login));
    let real = include_str!("../../../tests/fixtures/term-screens/claude-login-method-2.1.346.txt");
    assert_eq!(kind_of(real), Some(K::Login));
}

#[test]
fn _3867_缺任何一項整頁結構就不認() {
    let cases = [
        ("缺貼碼提示行", with("Paste code here if prompted\n", "")),
        ("缺輸入列", with("> \n", "")),
        ("缺頁尾", with("esc to go back\n", "")),
        ("頁尾不是三種之一", with("esc to go back", "esc to quit")),
        ("缺標題", with("Login\n", "")),
        ("缺瀏覽器那一句", with("Browser didn't open? Use the URL below to sign in (c to copy)\n", "")),
        ("缺網址", with(URL_FAKE, "")),
        ("貼錯碼只有一行說明", BAD_CODE.replacen("Copy all of it, including the # in the middle.\n", "", 1)),
        ("貼錯碼缺第一行", BAD_CODE.replacen("✘ That doesn't look like the full code.\n", "", 1)),
        ("多出不認得的一行", with("> \n", "> \nsomething else\n")),
    ];
    for (name, text) in cases {
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
}

#[test]
fn _3867_網址不合格就不認_非官方網域_路徑不對_不是_https() {
    let cases = [
        ("非官方網域", with("https://claude.ai/", "https://claude.ai.example.test/")),
        ("完全不同網域", with("https://claude.ai/", "https://example.test/")),
        ("網域藏在帳號段", with("https://claude.ai/", "https://claude.ai@example.test/")),
        ("路徑不是授權", with("/oauth/authorize", "/login/start")),
        ("路徑只是前綴相似", with("/oauth/authorize", "/oauth/authorized")),
        ("授權路徑在查詢字串裡", with("https://claude.ai/oauth/authorize?", "https://claude.ai/x?p=/oauth/authorize&")),
        ("沒有路徑", with(URL_FAKE, "https://claude.ai")),
        ("不是 https", with("https://claude.ai/", "http://claude.ai/")),
        ("網址中間夾空白", with("response_type=code", "response_type=co de")),
    ];
    for (name, text) in cases {
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
    assert_eq!(kind_of(&with("https://claude.ai/oauth/authorize?", "https://claude.ai/oauth/authorize#")), Some(K::LoginCode));
}

#[test]
fn _3867_每一行都要在行首_前面有別的字就不認() {
    let heads = [
        "Login",
        "Browser didn't open?",
        "https://claude.ai",
        "Paste code here",
        "esc to go back",
    ];
    for head in heads {
        let text = with(head, &format!("● {head}"));
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{head}");
        let text = with(head, &format!("see {head}"));
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{head}");
    }
    let bad = BAD_CODE.replacen("✘ That", "see That", 1);
    assert_ne!(kind_of(&bad), Some(K::LoginCode));
    let indented = GO_BACK.lines().map(|l| if l.is_empty() { String::new() } else { format!(" {l}") }).collect::<Vec<_>>().join("\n");
    assert_eq!(kind_of(&indented), Some(K::LoginCode), "前面只有空白可以");
}

#[test]
fn _3867_網址折成兩行不認_折行還沒在真終端量過() {
    let (first, second) = URL_FAKE.split_at(100);
    let text = with(URL_FAKE, &format!("{first}\n{second}"));
    assert_ne!(kind_of(&text), Some(K::LoginCode));
    let (first, second) = URL_FAKE.split_at(110);
    let text = with(URL_FAKE, &format!("{first}\n{second}"));
    assert_ne!(kind_of(&text), Some(K::LoginCode));
}

#[test]
fn _3867_不在畫面最底下就不認_引用在回覆或輸入框上方() {
    let below_input = format!("{GO_BACK}\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n");
    assert_ne!(kind_of(&below_input), Some(K::LoginCode));
    let quoted: String = GO_BACK.lines().map(|l| if l.is_empty() { String::new() } else { format!("  {l}") }).collect::<Vec<_>>().join("\n");
    let in_reply = format!("● 登入頁長這樣：\n\n{quoted}\n\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n");
    assert_ne!(kind_of(&in_reply), Some(K::LoginCode));
    let in_tool = format!("● Bash(cat page.txt)\n  ⎿  Login\n     Browser didn't open? Use the URL below to sign in\n     {URL_FAKE}\n     Paste code here if prompted\n     >\n     esc to go back\n");
    assert_ne!(kind_of(&in_tool), Some(K::LoginCode));
    let trailing = format!("{GO_BACK}\n● 好的\n");
    assert_ne!(kind_of(&trailing), Some(K::LoginCode));
}

#[test]
fn _3867_貼碼提示和輸入符號同一行也認() {
    let text = with("Paste code here if prompted\n> \n", "Paste code here if prompted >\n");
    assert_eq!(kind_of(&text), Some(K::LoginCode));
    let wrong = BAD_CODE.replacen("Paste code here if prompted\n> FAKECODE#FAKESTATE\n", "Paste code here if prompted > FAKECODE#FAKESTATE\n", 1);
    assert_eq!(kind_of(&wrong), Some(K::LoginCode));
}

#[test]
fn _3867_既有的登入逾時畫面照舊() {
    assert_eq!(kind_of("  ⎿  Login reached its time limit · Please run /login\n"), Some(K::Login));
}
