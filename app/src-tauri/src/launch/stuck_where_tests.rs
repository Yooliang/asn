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
        assert!(!got.excerpt.is_empty());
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
    for name in ["claude-idle-after-reply.txt", "claude-idle-auto-mode.txt", "claude-running.txt"] {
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
