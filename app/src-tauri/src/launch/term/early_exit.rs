//! 夥伴開窗後很快就結束時，怎麼把畫面尾巴整理成給人看的失敗說明。
use super::*;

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

/// 窗格畫面的最後約 [`EXIT_TAIL_LINES`] 行：去控制字元、每行限長、拿掉結束標記那行與暗號（標記的暗號不進 log）、去掉尾端空行。純函式
pub(in crate::launch) fn screen_tail(text: &str, nonce: &str) -> Vec<String> {
    let cleaned: Vec<String> = text
        .lines()
        .map(|l| {
            let l = if nonce.is_empty() { l.to_string() } else { l.replace(nonce, "…") };
            let clean: String = l.chars().filter(|c| !c.is_control()).collect();
            clean.trim_end().to_string()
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
        masked_lines.extend(mask_group_keep_lines(&cleaned[i..j]).into_iter().map(cap));
        i = j;
    }
    let mut lines: Vec<String> = masked_lines.into_iter().filter(|l| !l.contains("[asn-exit ")).collect();
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let skip = lines.len().saturating_sub(EXIT_TAIL_LINES);
    lines.split_off(skip)
}

/// 一組相連的行：接起來用 relay::long_token_ranges 找權杖範圍（唯一一份規則），再照原分行寫回，
/// 每行只把落在範圍內的那段換成「…略…」（同一個權杖跨兩行就兩行各自被遮），行數不變、其他字原樣
pub(super) fn mask_group_keep_lines(lines: &[String]) -> Vec<String> {
    let ranges = crate::relay::long_token_ranges(&lines.concat());
    let mut off = 0;
    lines
        .iter()
        .map(|l| {
            let chars: Vec<char> = l.chars().collect();
            let (s, e) = (off, off + chars.len());
            off = e;
            let (mut out, mut pos) = (String::new(), s);
            for &(a, b) in &ranges {
                let (a2, b2) = (a.max(s), b.min(e));
                if a2 >= b2 {
                    continue;
                }
                out.extend(&chars[pos - s..a2 - s]);
                out.push_str("…略…");
                pos = b2;
            }
            out.extend(&chars[pos - s..]);
            out
        })
        .collect()
}

/// 夥伴一開就結束：窗格最後的畫面（原文，例如程式自己印的錯誤句）寫進 ui.log，回給使用者看的白話。畫面不放原文
pub(in crate::launch) fn early_exit_failure(shown: &DisplayName, code: i32, screen: &str, nonce: &str) -> String {
    env_log(&format!("開「{shown}」：夥伴一開就結束（結束碼 {code}），窗格最後的畫面："));
    for l in screen_tail(screen, nonce) {
        env_log(&format!("    {l}"));
    }
    early_exit_text(shown, code)
}
