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
pub(super) fn start_names(data_dir: &Path, node: &str, env: impl Fn(&str) -> Option<String>, now: u64) -> (String, Vec<names::OldName>) {
    let saved = settings::load_in::<settings::NamesDoc>(data_dir).value;
    if let Some(title) = saved.window_name {
        let old = names::prune(&saved.old_names, &title, now);
        return (title, old);
    }
    let title = default_window_name_for(node, &account::computer_name(&env));
    let before = saved.default_title.clone().unwrap_or_else(|| default_window_name_for(node, &account::computer_name_from_env(&env)));
    let mut old = saved.old_names;
    if before != title {
        old.push(names::OldName { name: before, t: now.saturating_sub(names::OLD_KEEP_MS - OLD_DEFAULT_KEEP_MS) });
    }
    let old = names::prune(&old, &title, now);
    if saved.default_title.as_ref() != Some(&title) {
        let kept = settings::update_in::<settings::NamesDoc, _>(data_dir, |d| {
            d.default_title = Some(title.clone());
            d.old_names = old.clone();
        });
        if let Err(e) = kept {
            elog!("[ASN] 記不下預設的視窗名稱：{e}");
        }
    }
    (title, old)
}
