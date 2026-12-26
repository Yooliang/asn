use super::*;
use crate::launch::claude_screen::hidden_key_line;

pub(crate) fn early_exit_text(shown: &DisplayName, code: i32) -> String {
    let text = shown.to_string();
    let who = if text.trim().is_empty() { "夥伴" } else { text.trim() };
    format!("{who} 一開就結束了（結束碼 {code}），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。")
}

pub(super) const EXIT_TAIL_LINES: usize = 20;

pub(super) const EXIT_TAIL_LINE_CHARS: usize = 300;

fn hide_key_words(line: &str) -> String {
    line.split(' ').map(|w| if w.contains("sk-ant-") { "…略…" } else { w }).collect::<Vec<_>>().join(" ")
}

pub(in crate::launch) fn screen_tail(text: &str, nonce: &str) -> Vec<String> {
    let cleaned: Vec<String> = text
        .lines()
        .map(|l| {
            let l = hidden_key_line(l).unwrap_or_else(|| l.to_string());
            let l = if nonce.is_empty() { l } else { l.replace(nonce, "…") };
            let clean: String = l.chars().filter(|c| !c.is_control()).collect();
            clean.trim_end().to_string()
        })
        .collect();
    let is_tok = |c: char| c.is_ascii_alphanumeric() || "-_.+/=".contains(c);
    let cap = |s: String| s.chars().take(EXIT_TAIL_LINE_CHARS).collect::<String>();
    let mut masked_lines: Vec<String> = Vec::new();
    let mut i = 0;
    while i < cleaned.len() {
        let mut j = i + 1;
        while j < cleaned.len() && cleaned[j - 1].chars().last().is_some_and(is_tok) && cleaned[j].chars().next().is_some_and(is_tok) {
            j += 1;
        }
        masked_lines.extend(crate::relay::mask_group_keep_lines(&cleaned[i..j]).into_iter().map(|l| cap(hide_key_words(&l))));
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
