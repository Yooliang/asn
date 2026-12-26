use super::*;

fn put(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

#[test]
fn windows_在執行檔旁邊() {
    let d = tempfile::tempdir().unwrap();
    put(d.path(), "ASN/claude-mod/README.md", "x");
    put(d.path(), "lib/ASN/claude-mod/README.md", "別的");
    assert_eq!(locate(&d.path().join("ASN"), "claude-mod"), d.path().join("ASN").join("claude-mod"));
}

#[cfg(not(windows))]
#[test]
fn linux_安裝檔放在_lib_底下也找得到_都沒有就回執行檔旁邊() {
    let d = tempfile::tempdir().unwrap();
    put(d.path(), "usr/bin/asn", "x");
    put(d.path(), "usr/lib/ASN/claude-mod/.claude-plugin/plugin.json", "{}");
    let bin = d.path().join("usr/bin");
    assert_eq!(locate(&bin, "claude-mod"), d.path().join("usr/lib/ASN/claude-mod"));
    assert_eq!(locate(&bin, "pi-extension"), bin.join("pi-extension"));
}

#[test]
fn 資料夾名跟安裝檔的產品名一樣_附的檔也都在這兩個資料夾裡() {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert_eq!(conf["productName"], PRODUCT);
    let to: Vec<&str> = conf["bundle"]["resources"].as_object().unwrap().values().map(|v| v.as_str().unwrap()).collect();
    for name in ["claude-mod/", "pi-extension/"] {
        assert!(to.iter().any(|t| t.starts_with(name)), "{name} 沒有跟著安裝檔走");
    }
}

#[test]
fn 複製出來的跟安裝檔一樣_換版會換掉_多的舊檔會拿掉() {
    let d = tempfile::tempdir().unwrap();
    let (old, new, keep) = (d.path().join("a"), d.path().join("b"), d.path().join("share/ASN/bundled/claude-mod"));
    put(&old, ".claude-plugin/plugin.json", "1");
    put(&old, "hooks/gone.ts", "舊");
    put(&new, ".claude-plugin/plugin.json", "2");
    assert_eq!(settled(old.clone(), Some(keep.clone())), keep);
    assert_eq!(read_tree(&keep).unwrap(), read_tree(&old).unwrap());
    let touched = std::fs::metadata(&keep).unwrap().modified().unwrap();
    assert_eq!(settled(old, Some(keep.clone())), keep);
    assert_eq!(std::fs::metadata(&keep).unwrap().modified().unwrap(), touched, "內容一樣就不重寫");
    assert_eq!(settled(new.clone(), Some(keep.clone())), keep);
    assert_eq!(read_tree(&keep).unwrap(), read_tree(&new).unwrap());
    assert_eq!(std::fs::read_dir(keep.parent().unwrap()).unwrap().count(), 1, "不留暫存資料夾");
}

#[test]
fn 沒有附檔或寫不進去就用原本的位置() {
    let d = tempfile::tempdir().unwrap();
    let missing = d.path().join("沒有");
    assert_eq!(settled(missing.clone(), Some(d.path().join("k"))), missing);
    assert!(!d.path().join("k").exists());
    let src = d.path().join("src");
    put(&src, "a", "1");
    std::fs::write(d.path().join("file"), "x").unwrap();
    assert_eq!(settled(src.clone(), Some(d.path().join("file/claude-mod"))), src);
    assert_eq!(settled(src.clone(), None), src);
}

#[test]
fn 只有從_appimage_跑才複製出來_裝在系統裡的直接用原本的() {
    let base = Path::new("/home/a/.local/share");
    assert_eq!(keep_in(true, Some(base.into()), "pi"), Some(base.join("ASN/bundled/pi")));
    assert_eq!(keep_in(false, Some(base.into()), "pi"), None);
    assert_eq!(keep_in(true, None, "pi"), None);
}
