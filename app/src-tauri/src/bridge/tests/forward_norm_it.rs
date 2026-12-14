//! 整封核對的「統一寫法」（#2952 修改要求）：核對與量測共用 `normalize_body`。
//! 模型重打時必然會改掉的字（換行種類、行尾空白、結尾空白）要放行；真的改了字、或刻意不處理的字，仍然要擋。
//! 橋存的全文（forward-full）直接改寫成指定內容，第一行照原來的抬頭，後面接測試要的字。
use super::*;
use crate::bridge::forward_gate;

fn call(msg: &str) -> String {
    json!({"tool_name": "SendMessage", "tool_input": {"to": "T-乙", "message": msg, "summary": "轉交 relay 來信"}}).to_string()
}

/// 橋存的是「抬頭 + stored」，模型送「抬頭 + got」；回（放行與否, 退回理由）
async fn run(stored: &str, got: &str) -> (bool, String) {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"body": "x"})));
    h.core.pull("test", T0).await;
    let (_, full) = h.core.fwd_probe(&uid(1)).unwrap();
    let head = full.split('\n').next().unwrap().trim_end_matches('\r').to_string();
    forward_gate::write_full(h.work.path(), &uid(1), &format!("{head}{stored}")).unwrap();
    let (out, _) = forward_gate::run_hook(h.work.path(), &call(&format!("{head}{got}")));
    match out {
        None => (true, String::new()),
        Some(o) => {
            let v: Value = serde_json::from_str(&o).unwrap();
            (v["hookSpecificOutput"]["permissionDecision"] == "allow", v["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap_or("").to_string())
        }
    }
}

macro_rules! allowed {
    ($name:ident, $stored:expr, $got:expr) => {
        #[tokio::test]
        async fn $name() {
            let (allow, why) = run($stored, $got).await;
            assert!(allow, "應該放行：{why}");
        }
    };
}

macro_rules! blocked {
    ($name:ident, $stored:expr, $got:expr) => {
        #[tokio::test]
        async fn $name() {
            let (allow, why) = run($stored, $got).await;
            assert!(!allow, "應該擋下");
            assert!(why.contains("內容和原信不一致"), "{why}");
        }
    };
}

// ---- 處理了的字：統一之後相同就放行 ----
allowed!(放行_橋存_crlf_模型送_lf, "\r\n甲\r\n乙\r\n丙", "\n甲\n乙\n丙");
allowed!(放行_橋存_lf_模型送_crlf, "\n甲\n乙\n丙", "\r\n甲\r\n乙\r\n丙");
allowed!(放行_只差結尾空白_含全形空白與換行, "\n甲\n乙　\u{a0} \t", "\n甲\n乙\r\n\r\n  ");
allowed!(放行_混合換行, "\r\n甲\n乙\r\n丙\n丁", "\n甲\r\n乙\n丙\r\n丁");
allowed!(放行_單獨的_cr_當換行, "\n甲\r乙\r\n丙", "\n甲\n乙\n丙");
allowed!(放行_每行行尾的空格與_tab, "\n甲  \n乙\t\t\n丙 \t ", "\n甲\n乙\n丙");

// ---- 還是要擋：真的改了字（CRLF 信），行號對得上 ----
#[tokio::test]
async fn 擋下_crlf_信改了一個字_行號照統一後的文字算() {
    let (allow, why) = run("\r\n甲\r\n乙\r\n丙", "\n甲\n乙\n丁").await;
    assert!(!allow);
    assert!(why.contains("從第 4 行開始不一樣") && why.contains("原信共 4 行、你送的共 4 行"), "{why}");
}

#[tokio::test]
async fn 擋下_單獨的_cr_算一行_行號和模型看到的信文對得上() {
    let (allow, why) = run("\n甲\r乙\r丙", "\n甲\n乙\n丁").await;
    assert!(!allow);
    assert!(why.contains("從第 4 行開始不一樣") && why.contains("原信共 4 行"), "{why}");
}

#[tokio::test]
async fn 擋下_crlf_信信尾不見_行號是少掉的那一行() {
    let (allow, why) = run("\r\n甲\r\n乙\r\n丙", "\n甲\n乙").await;
    assert!(!allow);
    assert!(why.contains("從第 4 行開始不一樣") && why.contains("原信共 4 行、你送的共 3 行"), "{why}");
}

// ---- 刻意不處理的字：改了就是竄改，照樣擋 ----
blocked!(擋下_行中的_tab_變空格, "\n甲\t乙", "\n甲 乙");
blocked!(擋下_零寬字元不見, "\n甲\u{200b}乙", "\n甲乙");
blocked!(擋下_nul_不見, "\n甲\u{0}乙", "\n甲乙");
blocked!(擋下_垂直定位字元不見, "\n甲\u{b}乙", "\n甲乙");
blocked!(擋下_反斜線變斜線, "\n路徑 C:\\Users\\a\\b.txt", "\n路徑 C:/Users/a/b.txt");
blocked!(擋下_行首縮排不見, "\n甲\n  乙", "\n甲\n乙");
blocked!(擋下_行尾全形空白不見_不在整份結尾, "\n甲　\n乙", "\n甲\n乙");
blocked!(擋下_行尾不換行空格不見_不在整份結尾, "\n甲\u{a0}\n乙", "\n甲\n乙");
blocked!(擋下_空行數量不同, "\n甲\n\n乙", "\n甲\n乙");
blocked!(擋下_行中的空格數量不同, "\n甲  乙", "\n甲 乙");
