use super::*;
use ClaudeScreenKind as K;

const METHOD: &str = include_str!("../../../tests/fixtures/term-screens/claude-login-method.txt");
const URL_FAKE: &str = "https://claude.ai/oauth/authorize?code=true&client_id=00000000-0000-0000-0000-000000000000&response_type=code&redirect_uri=https%3A%2F%2Fexample.test%2Fcb&scope=x&state=FAKE";
const RULE: &str = "────────────────────────────────────────";

fn lf(raw: &str) -> String {
    raw.replace("\r\n", "\n")
}

fn go_back() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-go-back.txt"))
}

fn cancel() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-cancel.txt"))
}

fn bad_code() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-bad-code.txt"))
}

fn after_menu() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-after-menu.txt"))
}

fn first_start() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-first-start.txt"))
}

fn first_bad() -> String {
    lf(include_str!("../../../tests/fixtures/login-code/claude-login-code-first-start-bad-code.txt"))
}

fn kind_of(text: &str) -> Option<K> {
    classify(&lf(text)).map(|s| s.kind)
}

fn with(from: &str, to: &str) -> String {
    assert!(go_back().contains(from), "{from}");
    go_back().replacen(from, to, 1)
}

#[test]
fn _3867_單上真畫面的四種樣子都認成等授權碼() {
    for (name, text) in [("上手前選第一項後", go_back()), ("上手後打登入指令", cancel()), ("貼錯碼之後", bad_code()), ("選單捲在上面", after_menu())] {
        let s = classify(&text).unwrap_or_else(|| panic!("{name} 認不出來"));
        assert_eq!(s.kind, K::LoginCode, "{name}");
        assert_eq!(status_code(s.kind), "login_code");
        assert!(s.question.is_empty() && s.options.is_empty() && s.allow_once.is_none() && s.deny.is_none() && !s.pickable && s.submit.is_none(), "{name}");
    }
}

#[test]
fn _3867_認出來不給按鈕_只傳固定句子_網址只綁進雜湊不進文字() {
    for text in [go_back(), cancel(), bad_code(), after_menu(), first_start(), first_bad()] {
        let s = classify(&text).unwrap();
        assert!(phone_options(&s, true).is_empty());
        assert!(phone_options_full(&s).is_empty());
        assert!(!login_needs_command(&s));
        let p = phone_text(&text).expect("認得的這一頁要有固定句子");
        assert_eq!(p.text, LOGIN_CODE_PHONE_TEXT);
        assert!(p.complete && !p.countdown_allowed);
        assert!(p.bind.starts_with("https://claude.ai/oauth/authorize?"), "網址只放在綁定欄，拿去算雜湊");
        assert!(!p.text.contains("http") && !p.text.contains("FAKE"));
    }
    assert!(goes_to_phone("login_code") && goes_to_window_ask("login_code"), "名單上的夥伴和還沒進名單的視窗都要出貼授權碼的框（#7526）");
}

#[test]
fn _3867_打了字或貼錯碼_綁定的網址不變_雜湊不會因輸入列內容變() {
    let bind = |t: &str| phone_text(t).unwrap().bind;
    assert_eq!(bind(&go_back()), bind(&bad_code()));
    assert_eq!(bind(&go_back()), bind(&with("> \n", "> FAKECODE#FAKESTATE\n")));
    assert_ne!(bind(&go_back()), bind(&with("response_type=code", "response_type=token")));
}

#[test]
fn _8042_全新的電腦_打了字最下面換成_esc_to_clear_還是同一頁() {
    let typed = lf(include_str!("../../../tests/fixtures/claude-2.1.358/first-start-code-typed.txt"));
    assert_eq!(kind_of(&typed), Some(K::LoginCode));
    let page = login_code_page(&typed).unwrap();
    assert!(!page.input_empty && !page.wrong);
    assert_eq!(phone_text(&typed).unwrap().bind, phone_text(&first_start()).unwrap().bind, "跟沒打字的時候算同一框");
}

#[test]
fn _8042_只有登入成功那一頁停在最下面才算() {
    let done = lf(include_str!("../../../tests/fixtures/claude-2.1.358/login-done.txt"));
    assert!(login_code::login_done(&done));
    assert!(!login_code::login_done(&format!("{done}\n❯ \n")), "已經回到輸入框");
    assert!(!login_code::login_done("❯ /login\n  ⎿  Login successful\n"));
    assert!(!login_code::login_done("● 看到「Login successful. Press Enter to continue」就按 Enter"));
    assert!(!login_code::login_done(""));
}

#[test]
fn _3867_頁面狀態_網址原樣取出_貼錯碼與輸入列有沒有字分得出來() {
    let page = |t: &str| login_code_page(t).unwrap_or_else(|| panic!("認不出來"));
    let fresh = page(&go_back());
    assert!(fresh.url.starts_with("https://claude.ai/oauth/authorize?code=true&client_id="));
    assert!(fresh.input_empty && !fresh.wrong);
    let bad = page(&bad_code());
    assert!(!bad.input_empty && bad.wrong, "輸入列還留著打錯的碼");
    let bad_first = page(&first_bad());
    assert!(!bad_first.input_empty && bad_first.wrong);
    let typed = page(&with("> \n", "> FAKECODE#FAKESTATE\n"));
    assert!(!typed.input_empty && !typed.wrong);
    assert!(login_code_page("沒有這一頁").is_none());
    assert!(login_code_page(METHOD).is_none());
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
        ("缺瀏覽器那一句", with("Browser didn't open? Use the URL below to sign in (c to copy)\n", "")),
        ("缺網址", with(URL_FAKE, "")),
        ("貼錯碼只有一行說明", bad_code().replacen("Copy all of it, including the # in the middle.\n", "", 1)),
        ("貼錯碼缺第一行", bad_code().replacen("✘ That doesn't look like the full code.\n", "", 1)),
        ("多出不認得的一行", with("> \n", "> \nsomething else\n")),
    ];
    for (name, text) in cases {
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
}

#[test]
fn _3867_標題有沒有都認_第一次啟動的畫面沒有標題() {
    for (name, text) in [("第一次啟動", first_start()), ("第一次啟動貼錯碼", first_bad()), ("上手後少了標題", with("Login\n", ""))] {
        assert_eq!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
    assert_ne!(kind_of(&with("Login\n", "Login now\n")), Some(K::LoginCode));
    assert_ne!(kind_of(&with("Login\n", "Login again\n")), Some(K::LoginCode));
}

#[test]
fn _3867_第一次啟動的畫面仍要整頁結構都對() {
    let first = first_start();
    let cases = [
        ("沒有瀏覽器那一行", first.replacen("Browser didn't open? Use the URL below to sign in (c to copy)\n", "", 1)),
        ("沒有貼碼提示行", first.replacen("Paste code here if prompted\n", "", 1)),
        ("沒有輸入列", first.replacen("> \n", "", 1)),
        ("網址非官方", first.replacen("https://claude.ai/", "https://example.test/", 1)),
        ("頁尾不在最底", format!("{first}\n● 好的\n")),
        ("貼錯碼缺一行說明", first_bad().replacen("Copy all of it, including the # in the middle.\n", "", 1)),
    ];
    for (name, text) in cases {
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
}

#[test]
fn _3867_授權路徑兩種開頭都認_後面只接查詢或結尾() {
    let cai = with("https://claude.ai/oauth/authorize?", "https://claude.com/cai/oauth/authorize?");
    assert_eq!(kind_of(&cai), Some(K::LoginCode));
    assert_eq!(kind_of(&with("https://claude.ai/oauth/authorize?", "https://claude.com/cai/oauth/authorize#")), Some(K::LoginCode));
    let cases = [
        ("cai 路徑後面接字母", with("https://claude.ai/oauth/authorize?", "https://claude.com/cai/oauth/authorizeX?")),
        ("別的前綴", with("https://claude.ai/oauth/authorize?", "https://claude.com/other/oauth/authorize?")),
        ("非官方網域加 cai 路徑", with("https://claude.ai/oauth/authorize?", "https://example.test/cai/oauth/authorize?")),
        ("官方網域藏在別的網域前段", with("https://claude.ai/oauth/authorize?", "https://claude.com.example.test/cai/oauth/authorize?")),
        ("路徑後面接斜線", with("https://claude.ai/oauth/authorize?", "https://claude.ai/oauth/authorize/x?")),
        ("路徑後面接點點", with("https://claude.ai/oauth/authorize?", "https://claude.ai/oauth/authorize/../x?")),
        ("路徑後面接編碼點點", with("https://claude.ai/oauth/authorize?", "https://claude.ai/oauth/authorize/%2e%2e/x?")),
        ("cai 路徑後面接斜線", with("https://claude.ai/oauth/authorize?", "https://claude.com/cai/oauth/authorize/../x?")),
    ];
    for (name, text) in cases {
        assert_ne!(kind_of(&text), Some(K::LoginCode), "{name}");
    }
}

#[test]
fn _3867_貼錯碼那頁兩行說明換成別的字就不認() {
    for (name, text) in [("貼錯碼頁", bad_code()), ("第一次啟動貼錯碼頁", first_bad())] {
        assert_eq!(kind_of(&text), Some(K::LoginCode), "{name}");
        let tail = text.replacen("Copy all of it, including the # in the middle.", "Something else entirely.", 1);
        assert_ne!(kind_of(&tail), Some(K::LoginCode), "{name} 第二行換字");
        let head = text.replacen("That doesn't look like the full code.", "Something else entirely.", 1);
        assert_ne!(kind_of(&head), Some(K::LoginCode), "{name} 第一行換字");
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
    let bad = bad_code().replacen("✘ That", "see That", 1);
    assert_ne!(kind_of(&bad), Some(K::LoginCode));
    let indented = go_back().lines().map(|l| if l.is_empty() { String::new() } else { format!(" {l}") }).collect::<Vec<_>>().join("\n");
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
    let below_input = format!("{}\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n", go_back());
    assert_ne!(kind_of(&below_input), Some(K::LoginCode));
    let quoted: String = go_back().lines().map(|l| if l.is_empty() { String::new() } else { format!("  {l}") }).collect::<Vec<_>>().join("\n");
    let in_reply = format!("● 登入頁長這樣：\n\n{quoted}\n\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n");
    assert_ne!(kind_of(&in_reply), Some(K::LoginCode));
    let in_tool = format!("● Bash(cat page.txt)\n  ⎿  Login\n     Browser didn't open? Use the URL below to sign in\n     {URL_FAKE}\n     Paste code here if prompted\n     >\n     esc to go back\n\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n");
    assert_ne!(kind_of(&in_tool), Some(K::LoginCode));
    let trailing = format!("{}\n● 好的\n", go_back());
    assert_ne!(kind_of(&trailing), Some(K::LoginCode));
}

#[test]
fn _3867_貼碼提示和輸入符號同一行也認() {
    let text = with("Paste code here if prompted\n> \n", "Paste code here if prompted >\n");
    assert_eq!(kind_of(&text), Some(K::LoginCode));
    let wrong = bad_code().replacen("Paste code here if prompted\n> FAKECODE#FAKESTATE\n", "Paste code here if prompted > FAKECODE#FAKESTATE\n", 1);
    assert_eq!(kind_of(&wrong), Some(K::LoginCode));
}

#[test]
fn _3867_既有的登入逾時畫面照舊() {
    assert_eq!(kind_of("  ⎿  Login reached its time limit · Please run /login\n"), Some(K::Login));
}
