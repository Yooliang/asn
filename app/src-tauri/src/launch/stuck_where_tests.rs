use super::*;

macro_rules! screen {
    ($dir:literal, $name:literal) => {
        include_str!(concat!("../../tests/fixtures/", $dir, "/", $name, ".txt")).replace("\r\n", "\n")
    };
}

fn term(file: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{file}")).unwrap().replace("\r\n", "\n")
}

#[test]
fn _3786_真畫面逐種判斷_沿用清單裡的代號() {
    let cases: [(String, &str); 9] = [
        (screen!("term-screens", "claude-trust-folder"), "trust"),
        (screen!("term-screens", "claude-bypass-warning.synthetic"), "bypass_warning"),
        (screen!("term-screens", "claude-login-method"), "login"),
        (screen!("term-screens", "claude-firstrun-theme"), "attention"),
        (screen!("term-screens", "claude-permission-bash"), "permission"),
        (screen!("term-screens", "claude-limit-menu.real"), "usage_menu"),
        (screen!("term-screens", "claude-plan-approval"), "plan_approval"),
        (screen!("other-account", "claude-other-account-menu.synthetic"), "other_account"),
        (screen!("term-screens", "claude-ask-user-question"), "question"),
    ];
    for (text, want) in cases {
        let got = where_stuck(&text);
        assert_eq!(got.code, want, "{}", got.excerpt);
        assert!(got.why.is_empty());
        assert!(got.excerpt.is_empty(), "認得出代號的不留畫面文字：{}", got.excerpt);
    }
}

#[test]
fn _3786_空畫面是_blank_不是_unknown() {
    for text in ["", "\n\n\n", "   \n  \n"] {
        assert_eq!(where_stuck(text).code, "blank", "{text:?}");
    }
}

#[test]
fn _3786_長得像確認畫面的別種文字_不誤報成信任或略過權限_判不出來一律_unknown() {
    for name in ["claude-lookalike-model-text.txt", "claude-lookalike-tool-output.txt"] {
        let got = where_stuck(&term(name));
        assert_eq!(got.code, "unknown", "{name}");
        assert_ne!(got.code, "trust");
        assert_ne!(got.code, "bypass_warning");
    }
    for name in ["claude-idle-after-reply.txt", "claude-idle-auto-mode.txt", "claude-running.txt", "claude-running-pair-1.txt", "claude-running-pair-2.txt"] {
        assert_eq!(where_stuck(&term(name)).code, "unknown", "{name}：認不得就不猜");
    }
    assert_eq!(where_stuck("隨便一段不是 Claude 畫面的文字\n第二行").code, "unknown");
}

#[test]
fn _3786_判斷出的代號都在清單裡_新增四碼不重複() {
    use crate::launch::screen_catalog::{label_of, PEEK_ONLY, SCREEN_CATALOG};
    let mut all: Vec<&str> = SCREEN_CATALOG.iter().map(|e| e.code).chain(PEEK_ONLY.iter().map(|(c, _)| *c)).collect();
    let n = all.len();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), n, "代號不能重複");
    assert_eq!(PEEK_ONLY.map(|(c, _)| c), ["unknown", "blank", "no_window", "read_failed"]);
    for (code, label) in PEEK_ONLY {
        assert_eq!(label_of(code), None, "只在開窗判斷用，不進名單的說明");
        assert!(label.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) && !label.contains('_'), "{label}");
    }
}

#[test]
fn _3786_摘錄只留最後_24_行_最多_300_字元() {
    let many: String = (1..=40).map(|i| format!("第{i}行\n")).collect();
    let got = where_stuck(&many);
    assert!(got.excerpt.contains("第40行") && got.excerpt.contains("第17行"), "{}", got.excerpt);
    assert!(!got.excerpt.contains("第16行"), "只留最後 24 行：{}", got.excerpt);
    let wide = format!("{}\n", "字".repeat(1000));
    let got = where_stuck(&wide);
    assert_eq!(got.excerpt.chars().count(), EXCERPT_CHARS);
    let tail_blank = format!("{many}\n\n\n\n");
    assert!(where_stuck(&tail_blank).excerpt.contains("第40行"), "結尾的空行不算那 24 行");
}

#[test]
fn _3786_摘錄去掉控制與藏字字元_長字串遮掉_空白壓成一格() {
    let secret = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef";
    let text = format!("\u{1b}[31m紅字\u{1b}[0m\u{200b}隱\u{202e}藏\n   多    空白\t格\nkey {secret} end\n");
    let got = where_stuck(&text);
    assert!(!got.excerpt.contains('\u{1b}') && !got.excerpt.contains('\u{200b}') && !got.excerpt.contains('\u{202e}'), "{:?}", got.excerpt);
    assert!(!got.excerpt.contains(secret) && got.excerpt.contains("…略…"), "{}", got.excerpt);
    assert!(got.excerpt.contains("多 空白 格"), "{}", got.excerpt);
    assert!(!got.excerpt.contains('\n') && !got.excerpt.contains("  "));
    let again = where_stuck(&got.excerpt);
    assert_eq!(again.excerpt, got.excerpt, "重複套用不變");
}

#[test]
fn _3786_失敗結果不帶畫面_原因也過同一道遮罩() {
    let f = WhereStuck::failed("read_failed", &format!("WezTerm 失敗：\u{1b}[1m{}", "x".repeat(60)));
    assert_eq!((f.code, f.excerpt.as_str()), ("read_failed", ""));
    assert!(f.why.contains("…略…") && !f.why.contains('\u{1b}'), "{}", f.why);
}

#[test]
fn _3786_判斷全程唯讀_原始碼沒有任何送字或按鍵的呼叫() {
    let me = include_str!("stuck_notice.rs").split("#[cfg(test)]").next().unwrap();
    let region = me.split("pub(crate) const EXCERPT_LINES").nth(1).unwrap();
    for bad in ["send_", "send-text", "type_text", "send_keys", "confirm_send", "view_input", "answer(", "kill_pane"] {
        assert!(!region.contains(bad), "{bad}");
    }
}

#[test]
fn _3786_登入畫面只回代號_畫面文字不進摘錄() {
    let got = where_stuck(&screen!("term-screens", "claude-login-method"));
    assert_eq!(got.code, "login");
    assert!(got.excerpt.is_empty() && got.why.is_empty(), "{got:?}");
    let unknown = where_stuck(&term("claude-running.txt"));
    assert_eq!(unknown.code, "unknown");
    assert!(!unknown.excerpt.is_empty(), "判不出來的才留摘錄");
}

#[test]
fn _3786_終端折行的長字串_折成兩行三行都整段遮掉() {
    let key = "sk-ant-api03-Zk9QvX2mLp7RtYb4NcWd8HsJf1GaUe6OiTyBn3KxMq5VhCrEl0DwSzPjAu";
    assert!(key.len() > 64);
    let (a, b) = key.split_at(40);
    let two = format!("貼上的金鑰\n{a}\n{b}\n");
    let got = where_stuck(&two);
    assert_eq!(got.code, "unknown");
    assert!(!got.excerpt.contains(b) && !got.excerpt.contains(&a[20..]) && got.excerpt.contains("…略…"), "{}", got.excerpt);
    let (x, rest) = key.split_at(30);
    let (y, z) = rest.split_at(30);
    assert!(x.len() < 32 && y.len() < 32 && z.len() < 32);
    let three = format!("貼上的金鑰\n{x}\n{y}\n{z}\n");
    let got = where_stuck(&three);
    assert!(!got.excerpt.contains(x) && !got.excerpt.contains(y) && !got.excerpt.contains(z) && got.excerpt.contains("…略…"), "{}", got.excerpt);
    assert!(got.excerpt.contains("貼上的金鑰"));
}

#[test]
fn _3786_信箱位址與家目錄路徑在摘錄與原因裡都遮掉() {
    let got = where_stuck("帳號 someone.real@corp.example.com 的資料夾 /home/alice/.config/x 出錯\n");
    assert_eq!(got.code, "unknown");
    assert!(!got.excerpt.contains("someone.real") && !got.excerpt.contains("corp.example.com") && !got.excerpt.contains("alice"), "{}", got.excerpt);
    assert!(got.excerpt.contains("<email>") && got.excerpt.contains("~/.config/x"), "{}", got.excerpt);
    let f = WhereStuck::failed("read_failed", "WezTerm 失敗：打不開 /home/alice/.local/wezterm.sock，帳號 someone.real@corp.example.com");
    assert!(!f.why.contains("alice") && !f.why.contains("someone.real") && f.why.contains("~/.local/wezterm.sock") && f.why.contains("<email>"), "{}", f.why);
    let w = WhereStuck::failed("read_failed", r"打不開 C:\Users\Bob\AppData\x");
    assert!(!w.why.contains("Bob") && w.why.contains('~'), "{}", w.why);
}

const LOGIN_PICK: &str = "Welcome back\n\n Select login method:\n\n ❯ 1. Claude account with subscription\n   2. Anthropic Console account\n";
const LOGIN_URL: &str = "Login\n\nBrowser didn't open? Use the URL below to sign in (c to copy)\n\nhttps://claude.ai/oauth/authorize?code=true&client_id=fake-id&state=fake\n\nPaste code here if prompted\n> \n\nesc to go back\n";
const LOGIN_BAD_CODE: &str = "Login\n\nBrowser didn't open? Use the URL below to sign in (c to copy)\n\nhttps://claude.ai/oauth/authorize?code=true&client_id=fake-id&state=fake\n\nPaste code here if prompted\n> abc\n✘ That doesn't look like the full code.\nCopy all of it, including the # in the middle.\n\nesc to continue without logging in\n";

#[test]
fn _3867_登入相關頁面不寫畫面摘錄() {
    for text in [LOGIN_PICK, LOGIN_URL, LOGIN_BAD_CODE] {
        let got = where_stuck(text);
        assert!(got.excerpt.is_empty() || got.excerpt == excerpt_omitted(), "{}", got.excerpt);
        for leaked in ["://", "oauth", "Paste code", "Browser didn't", "login method", "full code"] {
            assert!(!got.excerpt.contains(leaked), "{leaked}：{}", got.excerpt);
        }
    }
    for text in [LOGIN_URL, LOGIN_BAD_CODE] {
        let got = where_stuck(text);
        assert_eq!(got.code, "login_code");
        assert!(got.excerpt.is_empty() && got.why.is_empty(), "{got:?}");
    }
    let folded = LOGIN_URL.replace("&client_id", "\n&client_id");
    let got = where_stuck(&folded);
    assert_eq!(got.code, "unknown");
    assert_eq!(got.excerpt, excerpt_omitted());
    assert_eq!(where_stuck("授權碼貼這裡\n").excerpt, excerpt_omitted());
    assert_eq!(where_stuck("請先登入\n").excerpt, excerpt_omitted());
    assert_eq!(where_stuck("Please SIGN IN again\n").excerpt, excerpt_omitted());
    assert_eq!(WhereStuck::failed("read_failed", "連線到 http://127.0.0.1:9 失敗").why, excerpt_omitted());
}

#[test]
fn _3867_每條判斷單獨成立_只含網址或只含貼碼提示也省略() {
    assert_eq!(where_stuck("see https://example.test/a\nplain output\n").excerpt, excerpt_omitted());
    assert_eq!(where_stuck("Paste code here if prompted\n>\n").excerpt, excerpt_omitted());
    for word in ["login", "log in", "sign in", "oauth", "authorize", "paste code", "auth code", "authorization", "token", "授權", "登入", "驗證碼"] {
        assert!(login_related(&[format!("plain {word} plain")]), "{word}");
    }
    assert!(!login_related(&["plain output", "second line"]));
}

#[test]
fn _3867_不是登入的認不得畫面照舊寫摘錄() {
    let got = where_stuck("$ cargo build\n   Compiling asn v0.1.0\nwarning: unused variable\n");
    assert_eq!(got.code, "unknown");
    assert!(got.excerpt.contains("Compiling asn") && got.excerpt.contains("unused variable"), "{}", got.excerpt);
    assert!(!login_related(&["Compiling asn v0.1.0", "plain output"]));
}

#[test]
fn _3867_等授權碼的畫面_整份輸出不含網址與授權碼() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/login-code/");
    for name in ["claude-login-code-go-back", "claude-login-code-cancel", "claude-login-code-bad-code", "claude-login-code-after-menu"] {
        let text = std::fs::read_to_string(format!("{dir}{name}.txt")).unwrap().replace("\r\n", "\n");
        let got = where_stuck(&text);
        assert_eq!(got.code, "login_code", "{name}");
        assert!(got.excerpt.is_empty() && got.why.is_empty(), "{name}：{got:?}");
        let all = format!("{got:?}");
        for leaked in ["://", "oauth", "authorize", "client_id", "state=", "FAKE", "00000000", "Paste code", "full code", "Copy all"] {
            assert!(!all.contains(leaked), "{name} 的輸出含 {leaked}：{all}");
        }
    }
}
