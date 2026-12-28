use super::MAX_FILE_BYTES;
use std::time::Duration;

const TRANSFER_BASE: Duration = Duration::from_secs(120);
const BYTES_PER_SEC: u64 = 50 * 1024;

pub fn size_time(bytes: u64) -> Duration {
    Duration::from_millis(bytes.min(MAX_FILE_BYTES as u64) * 1000 / BYTES_PER_SEC)
}

pub fn transfer_time(bytes: u64) -> Duration {
    TRANSFER_BASE + size_time(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn _8486_等多久跟著檔案大小走_跟畫面同一張表() {
        let v: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/attach-time.json")).unwrap();
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() >= 5);
        for c in cases {
            assert_eq!(transfer_time(c["bytes"].as_u64().unwrap()).as_millis() as u64, c["ms"].as_u64().unwrap(), "{c}");
        }
    }
}
