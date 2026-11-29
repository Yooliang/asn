//! 「已通知過」記錄的鍵（#2479 步驟 1）：有對話編號就用對話編號，沒有才退回視窗名。
//!
//! 對話編號在改名之後不變，所以同一段對話的「已通知過」自然延續，不必在改名時搬。
//! 適用三份存檔：`wait-alerts.json`、`login-alerts.json`、`stuck-prompt-state.json`。
//! 鍵長相：`s:<對話編號>`、`n:<視窗名>`（名字只是退路）。存檔帶 `version:2`；沒有版本欄的是舊檔，鍵是裸的視窗名，讀進來時一律當 `n:` 鍵。
use super::roster::valid_sid;

/// 存檔格式版本（三份共用）
pub const FILE_VERSION: u64 = 2;

/// 對話編號鍵
fn by_session(sid: &str) -> String {
    format!("s:{sid}")
}

/// 視窗名鍵（沒有對話編號的退路，也是舊檔讀進來的樣子）
pub fn by_name(name: &str) -> String {
    format!("n:{name}")
}

/// 這個視窗的鍵：對話編號格式正確就用它，否則用名字
pub fn of(name: &str, session_id: Option<&str>) -> String {
    match session_id {
        Some(s) if valid_sid(s) => by_session(s),
        _ => by_name(name),
    }
}

/// 舊檔對回：這個視窗有對話編號時，若表裡只有舊的名字鍵，就換成對話編號鍵（值原樣搬）。
/// 已經有對話編號鍵的不動（新的比舊的準）。回傳有沒有搬
pub fn upgrade<V>(map: &mut std::collections::HashMap<String, V>, name: &str, session_id: Option<&str>) -> bool {
    let (new, old) = (of(name, session_id), by_name(name));
    if new == old || map.contains_key(&new) {
        return false;
    }
    match map.remove(&old) {
        Some(v) => {
            map.insert(new, v);
            true
        }
        None => false,
    }
}

/// 同 [`upgrade`]，給只有鍵的集合
pub fn upgrade_set(set: &mut std::collections::HashSet<String>, name: &str, session_id: Option<&str>) -> bool {
    let (new, old) = (of(name, session_id), by_name(name));
    if new == old || set.contains(&new) {
        return false;
    }
    if set.remove(&old) {
        set.insert(new);
        true
    } else {
        false
    }
}

/// 讀進來的鍵：新檔原樣；舊檔（沒有版本欄）一律當名字
pub fn from_file(version: Option<u64>, key: &str) -> String {
    if version.is_some_and(|v| v >= FILE_VERSION) {
        key.to_string()
    } else {
        by_name(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn 有對話編號用編號_沒有或格式不對退回名字() {
        assert_eq!(of("甲", Some("sess-0001")), "s:sess-0001");
        assert_eq!(of("甲", None), "n:甲");
        assert_eq!(of("甲", Some("")), "n:甲");
        assert_eq!(of("甲", Some("含 空格")), "n:甲");
    }

    #[test]
    fn 改名後鍵不變() {
        assert_eq!(of("舊名", Some("sess-0001")), of("新名", Some("sess-0001")));
        assert_ne!(of("舊名", None), of("新名", None));
    }

    #[test]
    fn 舊的名字鍵對回編號鍵_已有編號鍵的不蓋() {
        let mut m: HashMap<String, u64> = HashMap::new();
        m.insert(by_name("甲"), 7);
        assert!(upgrade(&mut m, "甲", Some("sess-0001")));
        assert_eq!(m.get("s:sess-0001"), Some(&7));
        assert!(!m.contains_key("n:甲"));
        // 沒有編號：不動
        m.insert(by_name("乙"), 1);
        assert!(!upgrade(&mut m, "乙", None));
        // 已有編號鍵：舊的留著不蓋
        m.insert(by_name("丙"), 1);
        m.insert(by_session("sess-0003"), 9);
        assert!(!upgrade(&mut m, "丙", Some("sess-0003")));
        assert_eq!(m.get("s:sess-0003"), Some(&9));
    }

    #[test]
    fn 讀檔_舊檔鍵當名字_新檔原樣() {
        assert_eq!(from_file(None, "甲"), "n:甲");
        assert_eq!(from_file(Some(1), "甲"), "n:甲");
        assert_eq!(from_file(Some(FILE_VERSION), "s:x1"), "s:x1");
    }
}
