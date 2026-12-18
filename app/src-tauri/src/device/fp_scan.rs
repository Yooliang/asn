pub const PREFIX: &str = "asn-fp:v1:";

pub fn payload(node: &str, fp16: &str) -> String {
    format!("{PREFIX}{node}:{fp16}")
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn qr_rows(node: &str, fp16: &str) -> Result<serde_json::Value, String> {
    use qrcode::{Color, EcLevel, QrCode};
    let code = QrCode::with_error_correction_level(payload(node, fp16).as_bytes(), EcLevel::M).map_err(|e| format!("做不出 QR code：{e}"))?;
    let size = code.width();
    let colors = code.to_colors();
    let rows: Vec<String> = colors.chunks(size).map(|r| r.iter().map(|c| if *c == Color::Dark { '1' } else { '0' }).collect()).collect();
    Ok(serde_json::json!({ "size": size, "rows": rows }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FP: &str = "a93cc5191f2e3b4d";

    #[test]
    fn 舊版手機掃的字_格式不變() {
        assert_eq!(payload("pc-1", FP), "asn-fp:v1:pc-1:a93cc5191f2e3b4d");
    }

    #[test]
    fn 守門_這裡不寫日誌_不發事件_不碰檔案_不當掉() {
        let src = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("device/fp_scan.rs")).unwrap().replace("\r\n", "\n");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["elog!", "olog!", concat!("print", "ln!"), concat!("db", "g!"), "log::", "tracing::", "emit(", "ui_log", "std::fs", "fs::", "File::", ".unwrap()", ".expect("] {
            assert!(!code.contains(bad), "fp_scan.rs 不能有：{bad}");
        }
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    #[test]
    fn qr_格子_方形_只有一和零_有留白以外的深色_同樣的字同樣的格子() {
        let v = qr_rows("pc-1", FP).unwrap();
        let size = v["size"].as_u64().unwrap() as usize;
        let rows: Vec<&str> = v["rows"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
        assert!(size >= 21 && (size - 21) % 4 == 0, "QR code 的邊長是 21＋4n：{size}");
        assert_eq!(rows.len(), size);
        assert!(rows.iter().all(|r| r.len() == size && r.bytes().all(|b| b == b'0' || b == b'1')));
        assert!(rows[0].starts_with("1111111"), "{}", rows[0]);
        assert_eq!(qr_rows("pc-1", FP).unwrap(), v);
        assert_ne!(qr_rows("pc-2", FP).unwrap()["rows"], v["rows"]);
    }
}
