//! 「已通知過」記錄的鍵（#2479）：有對話編號就用對話編號，沒有才用夥伴代號；名字不當鍵。
//!
//! 兩種鍵改名之後都不變，所以同一段對話、同一位夥伴的「已通知過」自然延續。
//! 適用三份存檔：`wait-alerts.json`、`login-alerts.json`、`stuck-prompt-state.json`。
use super::roster::valid_sid;
use crate::partner::id::PartnerId;
use serde::Serialize;
use std::collections::HashMap;

/// 存檔格式版本（三份共用）
pub const FILE_VERSION: u64 = 2;

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
pub struct AlertKey(String);

impl AlertKey {
    /// 這扇視窗的鍵：對話編號格式正確就用它，否則用夥伴代號；兩樣都沒有＝沒有鍵（認不出是哪一扇，不記）
    pub fn of(partner: Option<&PartnerId>, session_id: Option<&str>) -> Option<AlertKey> {
        match session_id {
            Some(s) if valid_sid(s) => Some(AlertKey(format!("s:{s}"))),
            _ => partner.map(|id| AlertKey(format!("p:{id}"))),
        }
    }

    pub fn from_file(version: Option<u64>, key: &str) -> Option<AlertKey> {
        let current = version.is_some_and(|v| v >= FILE_VERSION);
        (current && ["s:", "p:", "v:"].iter().any(|k| key.starts_with(k))).then(|| AlertKey(key.to_string()))
    }

    pub fn of_vendor(vendor: &str) -> AlertKey {
        AlertKey(format!("v:{vendor}"))
    }

    pub fn about(&self, what: &str) -> AlertKey {
        AlertKey(format!("{}|{what}", self.0))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 夥伴代號換號（向後台要到正式編號、後台併號）：以代號當鍵（`p:`）的換成新代號，以對話編號當鍵的不動
    pub fn rekeyed(&self, from: &PartnerId, to: &PartnerId) -> AlertKey {
        if self.0 == format!("p:{from}") { AlertKey(format!("p:{to}")) } else { self.clone() }
    }
}

/// 一整張「鍵 → 值」表換號（見 [`AlertKey::rekeyed`]）
pub fn rekey_map<V>(map: &mut HashMap<AlertKey, V>, from: &PartnerId, to: &PartnerId) {
    *map = std::mem::take(map).into_iter().map(|(k, v)| (k.rekeyed(from, to), v)).collect();
}

#[cfg(test)]
mod rekey_tests;

/// 有夥伴代號與對話編號的視窗：「已通知過」的記錄就靠這兩樣認視窗
pub trait Windowed {
    /// （夥伴代號, 對話編號）
    fn identity(&self) -> (Option<&PartnerId>, Option<&str>);

    /// 「已通知過」記錄的鍵（改名不影響）；認不出是哪一扇就沒有鍵
    fn alert_key(&self) -> Option<AlertKey> {
        let (partner, session_id) = self.identity();
        AlertKey::of(partner, session_id)
    }
}

/// 通知送出後的記帳（登入、等待兩種通知共用）：沒有鍵的視窗什麼都不記；有鍵就先交給 `tell` 記下「這次已通知」，再記上次通知的時間
pub fn mark_sent(w: &impl Windowed, last_sent: &mut HashMap<AlertKey, u64>, now: u64, tell: impl FnOnce(AlertKey)) {
    let Some(key) = w.alert_key() else { return };
    tell(key.clone());
    last_sent.insert(key, now);
}

/// 存檔裡 `field` 那個「鍵 → 數字」的物件：鍵要是這個版本認得的格式才收（舊格式、名字鍵丟掉），值不是整數的也丟掉
pub fn read_keyed_u64s(v: &serde_json::Value, field: &str, version: Option<u64>) -> HashMap<AlertKey, u64> {
    v.get(field).and_then(serde_json::Value::as_object).into_iter().flatten().filter_map(|(key, x)| Some((AlertKey::from_file(version, key)?, x.as_u64()?))).collect()
}

/// 測試用：每個標籤固定對到一個代號
#[cfg(test)]
pub fn test_partner(label: &str) -> PartnerId {
    let n = label.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    format!("p_{n:020x}").parse().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "sess-0001-aaaa";

    #[test]
    fn _2479_鍵先用對話編號_沒有才用代號_兩樣都沒有就沒有鍵() {
        let who = test_partner("甲");
        assert_eq!(AlertKey::of(Some(&who), Some(S)).unwrap().as_str(), format!("s:{S}"));
        assert_eq!(AlertKey::of(Some(&who), Some("壞 編號")).unwrap().as_str(), format!("p:{who}"));
        assert_eq!(AlertKey::of(Some(&who), None).unwrap().as_str(), format!("p:{who}"));
        assert_eq!(AlertKey::of(None, None), None);
    }

    #[test]
    fn _2479_存檔只認新格式的鍵() {
        assert_eq!(AlertKey::from_file(Some(2), "s:x").unwrap().as_str(), "s:x");
        assert!(AlertKey::from_file(Some(2), "p:p_00000000000000000001").is_some());
        assert_eq!(AlertKey::from_file(Some(2), AlertKey::of_vendor("codex").as_str()), Some(AlertKey::of_vendor("codex")));
        for (version, key) in [(Some(2), "n:甲"), (Some(2), "甲"), (None, "s:x"), (None, "甲")] {
            assert_eq!(AlertKey::from_file(version, key), None, "{version:?} {key}");
        }
    }
}
