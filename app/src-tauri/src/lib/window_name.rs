//! 視窗名的規則：預設值、自動節點代號辨識、合格判斷、讀設定檔。
use super::*;

/// 視窗名：預設 `<節點>-ASN`；設定檔 settings.json 的 window_name 可改
pub fn default_window_name(node: &str) -> String {
    format!("{node}-ASN")
}

/// 登入時由後台自動產生的節點代號：`t<序號>-` 或 `n` 開頭，後面剛好 8 碼小寫十六進位（見 asn_node_create）。
/// 使用者不取也不會看到這種代號；舊電腦手動取的代號（H、w02…）不是這個格式，照舊。
pub fn is_auto_node_id(id: &str) -> bool {
    let rest = if let Some(r) = id.strip_prefix('t') {
        let digits = r.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        match r[digits..].strip_prefix('-') {
            Some(x) => x,
            None => return false,
        }
    } else if let Some(r) = id.strip_prefix('n') {
        r
    } else {
        return false;
    };
    rest.len() == 8 && rest.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// 視窗名預設值：手動取代號的舊電腦＝`<代號>-ASN`；自動產生代號的新電腦改用電腦名稱（`<電腦名>-ASN`），畫面上不會出現節點代號
#[cfg(feature = "gui")]
pub fn default_window_name_for(node: &str, computer: &str) -> String {
    if is_auto_node_id(node) {
        let c: String = computer.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(36).collect();
        let c = if c.is_empty() { account::DEVICE_FALLBACK.to_string() } else { c };
        return format!("{c}-ASN");
    }
    default_window_name(node)
}

pub fn valid_window_name(s: &str) -> bool {
    !s.is_empty() && s.chars().count() <= 60 && s.trim() == s && !s.chars().any(|c| c.is_control())
}

pub fn read_settings_name(data_dir: &Path) -> Option<String> {
    settings::load_in::<settings::NamesDoc>(data_dir).value.window_name
}

#[cfg(feature = "gui")]
const OLD_DEFAULT_KEEP_MS: u64 = 3600 * 1000;

#[cfg(feature = "gui")]
pub(super) fn start_names(data_dir: &Path, node: &str, computer: &str, now: u64) -> (String, Vec<names::OldName>) {
    let mut old = names::read_old_names(data_dir);
    let name = read_settings_name(data_dir).unwrap_or_else(|| {
        let before = default_window_name_for(node, account::DEVICE_FALLBACK);
        old.push(names::OldName { name: before, t: now.saturating_sub(names::OLD_KEEP_MS - OLD_DEFAULT_KEEP_MS) });
        default_window_name_for(node, computer)
    });
    let old = names::prune(&old, &name, now);
    (name, old)
}
