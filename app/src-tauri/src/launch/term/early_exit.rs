//! 夥伴開窗後很快就結束時，怎麼把畫面尾巴整理成給人看的失敗說明。
use super::*;
use crate::launch::claude_screen::hidden_key_line;

/// 夥伴程式一開就結束時給使用者看的白話（各廠牌共用；自帶終端與退路原生主控台都用這一句）。
/// 只講發生什麼、怎麼辦：不放英文原文、不放系統用語；原文在 [`early_exit_failure`] 寫進 ui.log
pub(crate) fn early_exit_text(shown: &DisplayName, code: i32) -> String {
    let text = shown.to_string();
    let who = if text.trim().is_empty() { "夥伴" } else { text.trim() };
    format!("{who} 一開就結束了（結束碼 {code}），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。")
}

/// 結束標記以外、窗格最後留下的行數（寫 log 用）
pub(super) const EXIT_TAIL_LINES: usize = 20;

/// log 裡每行最多保留幾個字
pub(super) const EXIT_TAIL_LINE_CHARS: usize = 300;

fn hide_key_words(line: &str) -> String {
    line.split(' ').map(|w| if w.contains("sk-ant-") { "…略…" } else { w }).collect::<Vec<_>>().join(" ")
}

/// 窗格畫面的最後約 [`EXIT_TAIL_LINES`] 行：去控制字元、每行限長、拿掉結束標記那行與暗號（標記的暗號不進 log）、去掉尾端空行。純函式
pub(in crate::launch) fn screen_tail(text: &str, nonce: &str) -> Vec<String> {
    let cleaned: Vec<String> = text
        .lines()
        .map(|l| {
            let l = hidden_key_line(l).unwrap_or_else(|| l.to_string());
            let l = if nonce.is_empty() { l } else { l.replace(nonce, "…") };
            let clean: String = l.chars().filter(|c| !c.is_control()).collect();
            hide_key_words(clean.trim_end())
        })
        .collect();
    // 畫面尾段可能有登入代碼、key 片段、權杖，ui.log 夥伴讀得到：先套全專案同一條遮罩規則，再限長。
    // 終端會照欄寬把長權杖折成兩行以上：上一行結尾與下一行開頭都是權杖字元的行先接起來，只用來「找」權杖落在哪些字上（寧可多遮）；
    // 找到之後照原本的分行寫回，每行只把落在權杖範圍內的那段換成記號，其他字原樣保留，不把一組併成一行
    let is_tok = |c: char| c.is_ascii_alphanumeric() || "-_.+/=".contains(c);
    let cap = |s: String| s.chars().take(EXIT_TAIL_LINE_CHARS).collect::<String>();
    let mut masked_lines: Vec<String> = Vec::new();
    let mut i = 0;
    while i < cleaned.len() {
        let mut j = i + 1;
        while j < cleaned.len() && cleaned[j - 1].chars().last().is_some_and(is_tok) && cleaned[j].chars().next().is_some_and(is_tok) {
            j += 1;
        }
        masked_lines.extend(crate::relay::mask_group_keep_lines(&cleaned[i..j]).into_iter().map(cap));
        i = j;
    }
    let mut lines: Vec<String> = masked_lines.into_iter().filter(|l| !l.contains("[asn-exit ")).collect();
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let skip = lines.len().saturating_sub(EXIT_TAIL_LINES);
    lines.split_off(skip)
}

const ROOT_REFUSED: &str = "cannot be used with root/sudo privileges";
pub(crate) const ROOT_REFUSED_TEXT: &str = "Claude 不讓 root 帳號開夥伴。請在那台電腦換成一般使用者，安裝並登入 ASN 之後再開";

pub(in crate::launch) fn early_exit_failure(shown: &DisplayName, code: i32, screen: &str, nonce: &str) -> String {
    env_log(&format!("開「{shown}」：夥伴一開就結束（結束碼 {code}），窗格最後的畫面："));
    for l in screen_tail(screen, nonce) {
        env_log(&format!("    {l}"));
    }
    let packed = |s: &str| s.split_whitespace().collect::<String>();
    if packed(screen).contains(&packed(ROOT_REFUSED)) {
        return ROOT_REFUSED_TEXT.into();
    }
    early_exit_text(shown, code)
}

#[cfg(test)]
#[path = "early_exit_tests.rs"]
mod tests;
