use super::{Fail, R};
use std::ffi::OsString;

const HOW: &str = "內文不是 UTF-8 文字，寄出去會變亂碼，所以沒有寄。請把內文存成 UTF-8 的檔案，再用 --body-file 寄";

fn utf16(bytes: &[u8], pair: fn([u8; 2]) -> u16) -> Option<String> {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| pair([c[0], c[1]])).collect();
    (bytes.len() % 2 == 0).then(|| String::from_utf16(&units).ok())?
}

pub(super) fn text_of(bytes: &[u8]) -> R<String> {
    match bytes {
        [0xFF, 0xFE, rest @ ..] => utf16(rest, u16::from_le_bytes),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, u16::from_be_bytes),
        [0xEF, 0xBB, 0xBF, rest @ ..] | rest => String::from_utf8(rest.to_vec()).ok(),
    }
    .ok_or_else(|| Fail::new(1, HOW))
}

pub(super) fn text_file(path: &str) -> R<String> {
    let bytes = std::fs::read(path).map_err(|e| Fail::new(1, format!("讀不到 --body-file {path}：{e}")))?;
    text_of(&bytes).map_err(|e| Fail::new(e.code, format!("{path}：{}", e.msg)))
}

pub fn args_text(args: impl Iterator<Item = OsString>) -> Result<Vec<String>, String> {
    args.map(|a| a.into_string().map_err(|a| format!("錯誤：「{}」不是 UTF-8 文字，沒有執行。檔名請先改名；內文請存成 UTF-8 的檔案，再用 --body-file 寄", a.to_string_lossy()))).collect()
}
