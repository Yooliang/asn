//! 把 asn-cli 的位置記在 `~/.asn/cli.json`，給 Claude 外掛與 pi 擴充找（它們在別的程式裡跑，問不到 ASN 裝在哪）。
//! AppImage 每次打開的位置都不同，所以 ASN 每次啟動都要記一次。
use std::path::Path;

pub const FILE: &str = "cli.json";

/// 啟動時叫一次。測試不得呼叫（會寫進真的家目錄）
pub fn note_here() {
    let Some(cli) = super::cli_exe() else { return };
    if let Err(e) = note_in(&crate::identity::home_dir().join(crate::home::NEW_NAME), &cli) {
        elog!("記不下 asn-cli 的位置：{e}");
    }
}

fn note_in(dir: &Path, cli: &Path) -> std::io::Result<()> {
    let Some(cli) = cli.to_str() else { return Ok(()) };
    let (file, text) = (dir.join(FILE), serde_json::json!({ "path": cli }).to_string());
    if std::fs::read_to_string(&file).is_ok_and(|old| old == text) {
        return Ok(());
    }
    crate::settings::atomic::write(&file, text.as_bytes(), crate::settings::atomic::SETTINGS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_the_place_and_follows_a_move() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(".asn");
        for at in ["/tmp/.mount_a/usr/bin/asn-cli", "/tmp/.mount_b/usr/bin/asn-cli", "/opt/牧 陽/asn-cli"] {
            note_in(&dir, Path::new(at)).unwrap();
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(FILE)).unwrap()).unwrap();
            assert_eq!(v["path"], at);
        }
    }

    #[test]
    fn same_place_is_not_written_again() {
        let d = tempfile::tempdir().unwrap();
        let at = Path::new("/opt/asn/asn-cli");
        note_in(d.path(), at).unwrap();
        let first = std::fs::metadata(d.path().join(FILE)).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        note_in(d.path(), at).unwrap();
        assert_eq!(std::fs::metadata(d.path().join(FILE)).unwrap().modified().unwrap(), first);
    }
}
