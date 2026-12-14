//! 整封核對（#2945）：沒有走原文替換的轉交，模型是用 SendMessage 把信重打一次。
//! 以前 hook 只比第一行的指紋，第二行以後模型改了橋也不知道（信尾整行不見、信尾代號被換、內文中段被改都發生過）。
//! 現在橋登記時另存一份「帶編號的全文」（`forward-full/<編號>`），hook 在送出前把模型要送的 message 和它逐字比對，
//! 兩邊先照 `normalize_body` 統一（換行種類、行尾空白、結尾空白、BOM），統一後不同就擋下（送出前擋＝沒送出，重送不會變兩份），並告訴模型第一個不同的行號。
//! 這個檔只給「退回重打」的路徑用；原文替換（`forward-body`）的流程完全不碰，兩個資料夾分開，
//! 因為 worker 提示詞的分流看的是 inflight 該編號有沒有 body 欄位，不能因為這裡存了檔就被誤判成原文替換。
use super::{file_of, first_line, normalize_body, private_dir, strip_frame, trailing_id, Verdict};
use serde_json::Value;
use std::path::Path;

/// 整封核對用的全文資料夾（放在 worker 資料夾）：檔名是信件編號；清理時機與內文檔、已套用紀錄相同
pub const FULL_DIR: &str = "forward-full";

pub fn write_full(dir: &Path, id: &str, text: &str) -> std::io::Result<()> {
    let f = file_of(dir, FULL_DIR, id).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad id"))?;
    private_dir(dir, FULL_DIR);
    crate::settings::atomic::write(&f, text.as_bytes(), crate::settings::atomic::STATE)
}

pub fn read_full(dir: &Path, id: &str) -> Option<String> {
    std::fs::read_to_string(file_of(dir, FULL_DIR, id)?).ok()
}

/// 兩份文字第一個不同的行號（從 1 算）、原信行數、對方送的行數；統一寫法之後完全相同回 None。
/// 統一寫法就是量測用的那一支 `normalize_body`（換行、行尾空白、結尾空白、BOM，見它的註解）；
/// 行號與行數也照統一後的文字算：`\r\n` 與單獨的 `\r` 都算一行，行號才和模型看得到的信文對得上
pub fn first_diff(expected: &str, got: &str) -> Option<(usize, usize, usize)> {
    let (e, g) = (normalize_body(expected), normalize_body(got));
    if e == g {
        return None;
    }
    let (el, gl): (Vec<&str>, Vec<&str>) = (e.split('\n').collect(), g.split('\n').collect());
    let same = el.iter().zip(&gl).take_while(|(a, b)| a == b).count();
    Some((same + 1, el.len(), gl.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 開頭_bom_統一掉_行號照統一後算() {
        assert_eq!(first_diff("\u{feff}甲\r\n乙", "甲\n乙"), None);
        assert_eq!(first_diff("甲\r乙\r\n丙", "甲\n乙\n丁"), Some((3, 3, 3)));
        assert_eq!(first_diff("甲\u{feff}乙", "甲乙"), Some((1, 1, 1)), "行中的 BOM 不處理");
    }
}

/// 退回給模型的話：寫第一個不同處的行號，請它照原文逐字貼。「內容和原信不一致」這幾個字是分類用的固定句，不能改
pub fn mismatch_reason(line: usize, expected_lines: usize, got_lines: usize) -> String {
    format!("訊息內容和原信不一致：從第 {line} 行開始不一樣（原信共 {expected_lines} 行、你送的共 {got_lines} 行）。請照 <<<MAIL 與 MAIL>>> 中間的原文逐字貼，不要改寫，也不要增減任何一個字（包括最後一行）")
}

/// hook 的第二道判斷：前面的判斷放行（或只拿掉外框）時，再核對整封。沒有存全文的（舊的進行中紀錄、檔案寫不進去）照舊放行
pub fn gate(dir: &Path, input: &Value, v: Verdict, log: String) -> (Verdict, String) {
    let got = match &v {
        Verdict::Allow => input.pointer("/tool_input/message").and_then(Value::as_str).map(String::from),
        Verdict::Strip(t) => Some(t.clone()),
        _ => None,
    };
    let Some(got) = got else { return (v, log) };
    let Some(id) = trailing_id(first_line(strip_frame(&got))) else { return (v, log) };
    let Some(full) = read_full(dir, &id) else { return (v, log) };
    match first_diff(&full, &got) {
        None => (v, log),
        Some((line, e, g)) => (Verdict::Deny(mismatch_reason(line, e, g)), format!("deny id={id}: body mismatch line={line} expected_lines={e} got_lines={g}")),
    }
}
