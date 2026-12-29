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

fn resources() -> Vec<(String, String)> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let mut out: Vec<(String, String)> = conf["bundle"]["resources"].as_object().unwrap().iter().map(|(from, to)| (from.clone(), to.as_str().unwrap().to_string())).collect();
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

#[test]
fn 執行檔裡附的就是安裝檔附的那些檔_一個不少_內容一樣() {
    let want = resources();
    let mut have: Vec<&str> = PACKED.iter().map(|(to, _)| *to).collect();
    have.sort_unstable();
    assert_eq!(have, want.iter().map(|(_, to)| to.as_str()).collect::<Vec<_>>());
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    for (from, to) in &want {
        let bytes = PACKED.iter().find(|(t, _)| t == to).unwrap().1;
        assert_eq!(bytes, std::fs::read(dir.join(from)).unwrap().as_slice(), "{to}");
    }
}

#[test]
fn 執行檔旁邊沒有附的資料夾_就把執行檔裡附的放到使用者資料夾用_8607() {
    let d = tempfile::tempdir().unwrap();
    let (bin, home) = (d.path().join("bin"), d.path().join("asn"));
    std::fs::create_dir_all(&bin).unwrap();
    for folder in ["claude-mod", "pi-extension"] {
        let got = resolve_packed(&bin, folder, Some(d.path().join("share")), false, &home);
        assert_eq!(got, home.join("bundled").join(folder));
        let tree = read_tree(&got).unwrap();
        assert_eq!(tree, packed_of(PACKED, folder));
        assert!(!tree.is_empty(), "{folder} 是空的");
    }
    assert!(home.join("bundled/claude-mod/.claude-plugin/plugin.json").is_file());
    assert!(home.join("bundled/pi-extension/index.ts").is_file());
    assert!(!d.path().join("share").exists());
}

#[test]
fn 執行檔旁邊有附的資料夾_照舊用旁邊那份_不放執行檔裡的() {
    let d = tempfile::tempdir().unwrap();
    let (bin, home) = (d.path().join("bin"), d.path().join("asn"));
    put(&bin, "claude-mod/.claude-plugin/plugin.json", "旁邊");
    assert_eq!(resolve_packed(&bin, "claude-mod", Some(d.path().join("share")), false, &home), bin.join("claude-mod"));
    assert!(!home.join("bundled").exists());
}

#[test]
fn 放出來的跟執行檔裡一樣就不重寫_換版會換掉_多的舊檔會拿掉() {
    let d = tempfile::tempdir().unwrap();
    let keep = d.path().join("bundled/x");
    let one: &[(&str, &[u8])] = &[("x/a.txt", b"1"), ("x/sub/b.txt", b"2"), ("y/c.txt", b"3")];
    let two: &[(&str, &[u8])] = &[("x/a.txt", b"9")];
    assert_eq!(unpacked(&packed_of(one, "x"), keep.clone()), Some(keep.clone()));
    assert_eq!(read_tree(&keep).unwrap().len(), 2);
    let touched = std::fs::metadata(&keep).unwrap().modified().unwrap();
    assert_eq!(unpacked(&packed_of(one, "x"), keep.clone()), Some(keep.clone()));
    assert_eq!(std::fs::metadata(&keep).unwrap().modified().unwrap(), touched);
    assert_eq!(unpacked(&packed_of(two, "x"), keep.clone()), Some(keep.clone()));
    assert_eq!(read_tree(&keep).unwrap(), BTreeMap::from([(PathBuf::from("a.txt"), b"9".to_vec())]));
    assert_eq!(std::fs::read_dir(d.path().join("bundled")).unwrap().count(), 1, "沒有留下暫存資料夾");
}

#[test]
fn 同時有好幾處要放同一個資料夾_都拿得到完整的那份() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().join("asn");
    let bin = d.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let got: Vec<PathBuf> = std::thread::scope(|s| (0..8).map(|_| s.spawn(|| resolve_packed(&bin, "pi-extension", None, false, &home))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).collect());
    for g in got {
        assert_eq!(read_tree(&g).unwrap(), packed_of(PACKED, "pi-extension"));
    }
}

#[test]
fn 執行檔裡沒附就不放_照舊回旁邊那個路徑() {
    let d = tempfile::tempdir().unwrap();
    let bin = d.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    assert_eq!(unpacked(&BTreeMap::new(), d.path().join("k")), None);
    assert_eq!(resolve(&bin, "claude-mod", &[], None, false, &d.path().join("asn")), locate(&bin, "claude-mod"));
    assert!(!d.path().join("k").exists());
}
