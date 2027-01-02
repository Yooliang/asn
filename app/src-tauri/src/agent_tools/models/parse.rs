use super::ModelEntry;
use crate::vendor_adapter::ModelRows;

pub const MAX_MODELS: usize = 300;
pub const REPORT_MAX_MODELS: usize = 50;
pub const REPORT_MAX_BYTES: usize = 24_000;
pub const REPORT_FLOOR_BYTES: usize = 3_000;
const NAME_MAX_CHARS: usize = 80;

use crate::model_id::valid_model_id;

pub fn is_format_char(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB
        | 0x110BD | 0x110CD | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

pub(crate) fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

fn clean_name(raw: &str, id: &str) -> String {
    let n: String = raw.chars().filter(|c| !c.is_control() && !is_format_char(*c)).collect::<String>().trim().chars().take(NAME_MAX_CHARS).collect();
    if n.is_empty() {
        id.to_string()
    } else {
        n
    }
}

pub(crate) fn push_unique(out: &mut Vec<ModelEntry>, id: &str, name: &str) -> bool {
    if out.len() >= MAX_MODELS {
        return false;
    }
    if valid_model_id(id) && !out.iter().any(|m| m.id == id) {
        out.push(ModelEntry { id: id.to_string(), name: clean_name(name, id) });
    }
    true
}

pub(crate) fn collect(rows: ModelRows) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    rows.iter().all(|(id, name)| push_unique(&mut out, id, name));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(text: &str) -> Vec<ModelEntry> {
        super::super::VendorModels::from_text(super::super::Vendor::Gemini, text).models
    }

    #[test]
    fn 顯示名拿掉格式字元_雙向_零寬_bom_軟連字號() {
        let raw = "A\u{202e}B\u{200b}C\u{200f}D\u{2066}E\u{feff}F\u{00ad}G\u{2060}H\u{e0041}I";
        let m = listed(&format!("x-1\t{raw}\n"));
        assert_eq!(m[0].name, "ABCDEFGHI");
        assert_eq!(listed("x-2\t\u{200b}\u{202e}\n")[0].name, "x-2");
        assert_eq!(listed("x-3\t繁體 モデル 🚀\n")[0].name, "繁體 モデル 🚀");
        assert!(is_format_char('\u{200d}') && !is_format_char('a') && !is_format_char('中'));
    }

    #[test]
    fn 筆數有上限() {
        let big: String = (0..500).map(|i| format!("m{i}\tN{i}\n")).collect();
        assert_eq!(listed(&big).len(), MAX_MODELS);
    }
}
