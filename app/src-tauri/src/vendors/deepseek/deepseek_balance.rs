use crate::quota_core::iso_secs;
use crate::quota_readers::{client, get_json, Failure};
use serde_json::{json, Value};
use std::sync::Mutex;

const KEEP_MS: i64 = 60 * 60_000;
const KEY_MAX: usize = 512;
const BAD_KEY: &str = "bad_key";
const REJECTED: &str = "rejected";
const OFFLINE: &str = "offline";
const UNREADABLE: &str = "unreadable";
const NOT_SAVED: &str = "not_saved";
const NO_KEY: &str = "no_key";

pub(crate) trait Vault: Sync {
    fn supported(&self) -> bool;
    fn read(&self) -> Option<String>;
    fn write(&self, key: &str) -> Result<(), String>;
    fn delete(&self);
}

#[derive(Default)]
struct Last {
    round: u64,
    read: Option<(Value, i64)>,
    failure: Option<&'static str>,
}

pub(crate) struct Desk<'a> {
    vault: &'a dyn Vault,
    url: &'a str,
    last: &'a Mutex<Last>,
}

fn clean_key(key: &str) -> Option<&str> {
    let k = key.trim();
    (!k.is_empty() && k.len() <= KEY_MAX && k.chars().all(|c| c.is_ascii_graphic())).then_some(k)
}

fn currency(v: &Value) -> Option<&str> {
    v.as_str().filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
}

fn amount(v: &Value) -> Option<&str> {
    let text = v.as_str()?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let plain = text.strip_prefix('-').unwrap_or(text);
    let ok = match plain.split_once('.') {
        Some((whole, part)) => digits(whole) && digits(part),
        None => digits(plain),
    };
    (ok && text.len() <= 32).then_some(text)
}

fn nothing_left(left: &str) -> bool {
    left.starts_with('-') || left.bytes().all(|b| matches!(b, b'0' | b'.'))
}

pub(crate) fn parse(v: &Value, now_ms: i64) -> Option<Value> {
    let rows = v["balance_infos"].as_array().filter(|r| !r.is_empty())?;
    let amounts = rows.iter().map(|r| Some((currency(&r["currency"])?, amount(&r["total_balance"])?))).collect::<Option<Vec<_>>>()?;
    let usable = v["is_available"].as_bool().unwrap_or_else(|| !amounts.iter().all(|(_, left)| nothing_left(left)));
    let amounts: Vec<Value> = amounts.into_iter().map(|(currency, left)| json!({ "currency": currency, "left": left })).collect();
    Some(json!({ "usable": usable, "amounts": amounts, "read_at": iso_secs(now_ms) }))
}

async fn fetch(url: &str, key: &str, now_ms: i64) -> Result<Value, &'static str> {
    let told = |f: Failure| {
        elog!("[ASN] 讀 DeepSeek 餘額失敗：{}", f.text());
        match f {
            Failure::Auth => REJECTED,
            Failure::Other(why) if crate::err_code::is_connect_failed(&why) => OFFLINE,
            Failure::Other(_) => UNREADABLE,
        }
    };
    let req = client().map_err(told)?.get(url).bearer_auth(key).header("user-agent", "asn-quota-reader");
    let body = get_json(req).await.map_err(told)?;
    parse(&body, now_ms).ok_or_else(|| told(Failure::Other("unexpected answer format".into())))
}

impl Desk<'_> {
    fn last(&self) -> std::sync::MutexGuard<'_, Last> {
        self.last.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn turn(&self) -> u64 {
        let mut last = self.last();
        last.round += 1;
        last.round
    }

    fn settle(&self, round: u64, got: Result<Value, &'static str>, now_ms: i64) {
        let mut last = self.last();
        if last.round != round {
            return;
        }
        (last.read, last.failure) = match got {
            Ok(balance) => (Some((balance, now_ms)), None),
            Err(why) => (None, Some(why)),
        };
    }

    pub fn usable(&self, now_ms: i64) -> Option<bool> {
        self.last().read.as_ref().filter(|(_, at)| now_ms - at < KEEP_MS).and_then(|(b, _)| b["usable"].as_bool())
    }

    pub fn view(&self, now_ms: i64) -> Value {
        let has_key = self.vault.read().is_some();
        let last = self.last();
        let balance = last.read.as_ref().filter(|(_, at)| has_key && now_ms - at < KEEP_MS).map(|(b, _)| b.clone());
        json!({ "supported": self.vault.supported(), "has_key": has_key, "balance": balance, "failure": last.failure.filter(|_| has_key) })
    }

    pub async fn save(&self, key: &str, now_ms: i64) -> Result<(), &'static str> {
        let key = clean_key(key).ok_or(BAD_KEY)?;
        let round = self.turn();
        let balance = fetch(self.url, key, now_ms).await?;
        let mut last = self.last();
        if last.round != round {
            elog!("[ASN] 核對 DeepSeek 金鑰時，這台的金鑰被移除或換掉了，這次不存");
            return Err(NOT_SAVED);
        }
        self.vault.write(key).map_err(|why| {
            elog!("[ASN] 存 DeepSeek 金鑰失敗：{why}");
            NOT_SAVED
        })?;
        (last.read, last.failure) = (Some((balance, now_ms)), None);
        Ok(())
    }

    pub async fn read(&self, now_ms: i64) -> Result<(), &'static str> {
        let round = self.turn();
        let key = self.vault.read().ok_or(NO_KEY)?;
        let got = fetch(self.url, &key, now_ms).await;
        self.settle(round, got, now_ms);
        Ok(())
    }

    pub fn forget(&self) {
        let mut last = self.last();
        self.vault.delete();
        *last = Last { round: last.round + 1, ..Default::default() };
    }
}

#[cfg(all(desktop, feature = "gui"))]
pub(crate) mod cmds {
    use super::*;

    const URL: &str = "https://api.deepseek.com/user/balance";
    #[cfg(all(windows, not(test)))]
    const CRED: &str = "ASN/quota-deepseek";
    #[cfg(all(windows, test))]
    const CRED: &str = "ASN-TEST/quota-deepseek";

    struct SystemVault;

    #[cfg(windows)]
    impl Vault for SystemVault {
        fn supported(&self) -> bool {
            true
        }
        fn read(&self) -> Option<String> {
            crate::quota_readers::cred::read(CRED)
        }
        fn write(&self, key: &str) -> Result<(), String> {
            crate::quota_readers::cred::write(CRED, key)
        }
        fn delete(&self) {
            crate::quota_readers::cred::delete(CRED)
        }
    }

    #[cfg(not(windows))]
    impl Vault for SystemVault {
        fn supported(&self) -> bool {
            false
        }
        fn read(&self) -> Option<String> {
            None
        }
        fn write(&self, _key: &str) -> Result<(), String> {
            Err("no Windows Credential Manager on this computer".into())
        }
        fn delete(&self) {}
    }

    static LAST: Mutex<Last> = Mutex::new(Last { round: 0, read: None, failure: None });

    fn desk() -> Desk<'static> {
        Desk { vault: &SystemVault, url: URL, last: &LAST }
    }

    pub fn usable(now_ms: i64) -> Option<bool> {
        desk().usable(now_ms)
    }

    fn now() -> i64 {
        crate::heartbeat::now_ms() as i64
    }

    #[cfg_attr(feature = "gui", tauri::command)]
    pub fn deepseek_balance_get() -> Value {
        desk().view(now())
    }

    #[cfg_attr(feature = "gui", tauri::command)]
    pub async fn deepseek_balance_read() -> Result<Value, String> {
        desk().read(now()).await?;
        Ok(desk().view(now()))
    }

    #[cfg_attr(feature = "gui", tauri::command)]
    pub async fn deepseek_key_save(key: String) -> Result<Value, String> {
        desk().save(&key, now()).await?;
        Ok(desk().view(now()))
    }

    #[cfg_attr(feature = "gui", tauri::command)]
    pub fn deepseek_key_remove() -> Value {
        desk().forget();
        desk().view(now())
    }
}

#[cfg(test)]
#[path = "deepseek_balance/tests.rs"]
mod tests;
