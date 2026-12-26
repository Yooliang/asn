use std::sync::Mutex;

const KEEP_MS: u64 = 24 * 60 * 60 * 1000;
const MAX_ENTRIES: usize = 32;

#[derive(Debug, Default)]
pub(crate) struct Windows {
    rows: Vec<(String, String, u64)>,
}

fn key(title: &str) -> String {
    title.trim().to_lowercase()
}

pub(crate) fn valid_id(id: &str) -> bool {
    let parts: Vec<&str> = id.split('-').collect();
    parts.len() == 5
        && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

impl Windows {
    pub(crate) fn bind(&mut self, title: &str, launch_id: &str, now_ms: u64) {
        if key(title).is_empty() || !valid_id(launch_id) {
            return;
        }
        self.rows.retain(|(n, _, at)| *n != key(title) && now_ms.saturating_sub(*at) < KEEP_MS);
        self.rows.push((key(title), launch_id.to_string(), now_ms));
        if self.rows.len() > MAX_ENTRIES {
            self.rows.remove(0);
        }
    }

    pub(crate) fn lookup(&self, title: &str, now_ms: u64) -> Option<String> {
        self.rows.iter().find(|(n, _, at)| *n == key(title) && now_ms.saturating_sub(*at) < KEEP_MS).map(|(_, id, _)| id.clone())
    }

    pub(crate) fn forget(&mut self, title: &str) {
        self.rows.retain(|(n, _, _)| *n != key(title));
    }
}

static WINDOWS: Mutex<Windows> = Mutex::new(Windows { rows: Vec::new() });

fn now_ms() -> u64 {
    crate::heartbeat::now_ms()
}

pub(crate) fn bind(title: &str, launch_id: &str) {
    WINDOWS.lock().unwrap_or_else(|p| p.into_inner()).bind(title, launch_id, now_ms());
}

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn lookup(title: &str) -> Option<String> {
    WINDOWS.lock().unwrap_or_else(|p| p.into_inner()).lookup(title, now_ms())
}

pub(crate) fn forget(title: &str) {
    WINDOWS.lock().unwrap_or_else(|p| p.into_inner()).forget(title);
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "0a1b2c3d-1111-4222-8333-444455556666";
    const B: &str = "ffeeddcc-9999-4888-8777-666655554444";

    #[test]
    fn 開窗編號對得上視窗名_大小寫與前後空白不分() {
        let mut w = Windows::default();
        w.bind("小乙 ", A, 1000);
        assert_eq!(w.lookup("小乙", 1001).as_deref(), Some(A));
        w.bind("Bob", B, 1000);
        assert_eq!(w.lookup(" bob", 1001).as_deref(), Some(B));
        assert_eq!(w.lookup("沒有", 1001), None);
    }

    #[test]
    fn 同名再開一次換成新的編號_忘掉就沒有() {
        let mut w = Windows::default();
        w.bind("小乙", A, 1000);
        w.bind("小乙", B, 2000);
        assert_eq!(w.lookup("小乙", 2001).as_deref(), Some(B));
        w.forget("小乙");
        assert_eq!(w.lookup("小乙", 2001), None);
    }

    #[test]
    fn 格式不對的編號與空名字不記() {
        let mut w = Windows::default();
        for bad in ["", "abc", "0A1B2C3D-1111-4222-8333-444455556666", "0a1b2c3d-1111-4222-8333-44445555666", "0a1b2c3d11114222833344445555666677"] {
            w.bind("小乙", bad, 1000);
        }
        w.bind(" ", A, 1000);
        assert_eq!(w.lookup("小乙", 1001), None);
        assert!(w.rows.is_empty());
    }

    #[test]
    fn 過了一天就不認_數量有上限() {
        let mut w = Windows::default();
        w.bind("甲", A, 0);
        assert_eq!(w.lookup("甲", KEEP_MS - 1).as_deref(), Some(A));
        assert_eq!(w.lookup("甲", 23 * 60 * 60 * 1000).as_deref(), Some(A), "開窗那邊會等一天，編號也要記一天");
        assert_eq!(w.lookup("甲", KEEP_MS), None);
        for i in 0..40 {
            w.bind(&format!("視窗{i}"), A, 10 + i);
        }
        assert!(w.rows.len() <= MAX_ENTRIES);
        assert_eq!(w.lookup("視窗39", 100).as_deref(), Some(A));
        assert_eq!(w.lookup("視窗0", 100), None);
    }
}
