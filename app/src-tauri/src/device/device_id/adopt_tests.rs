use super::*;
use crate::auth::PlainFile;

#[test]
fn 收編_寫成設備金鑰檔_讀回的公鑰就是那一把() {
    let d = tempfile::tempdir().unwrap();
    let p = generate_pending().unwrap();
    let work = d.path().join("machine-t1");
    assert_eq!(live::adopt(&work, &p, &PlainFile).unwrap(), Adopted::Written);
    assert_eq!(load_or_create(&work, &PlainFile).unwrap().public_b64(), p.public_b64());
    assert!(valid_sign_pub(p.public_b64()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(work.join(KEY_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert!(!format!("{p:?}").contains("secret\": \"") && format!("{p:?}").contains("<不顯示>"));
}

#[test]
fn 收編_資料夾已有設備金鑰就沿用_不覆蓋() {
    let d = tempfile::tempdir().unwrap();
    let old = load_or_create(d.path(), &PlainFile).unwrap().public_b64();
    let before = std::fs::read(d.path().join(KEY_FILE)).unwrap();
    let mtime = std::fs::metadata(d.path().join(KEY_FILE)).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    let p = generate_pending().unwrap();
    assert_ne!(p.public_b64(), old);
    assert_eq!(live::adopt(d.path(), &p, &PlainFile).unwrap(), Adopted::Kept);
    assert_eq!(std::fs::read(d.path().join(KEY_FILE)).unwrap(), before, "內容不變");
    assert_eq!(std::fs::metadata(d.path().join(KEY_FILE)).unwrap().modified().unwrap(), mtime, "沒有被重寫");
    assert_eq!(load_or_create(d.path(), &PlainFile).unwrap().public_b64(), old);
}

#[test]
fn 收編_保護失敗回白話_不留半個檔() {
    struct Refuse;
    impl crate::auth::Protector for Refuse {
        fn protect(&self, _: &[u8]) -> Result<Vec<u8>, String> {
            Err("金鑰庫不收".into())
        }
        fn unprotect(&self, b: &[u8]) -> Result<Vec<u8>, String> {
            Ok(b.to_vec())
        }
    }
    let d = tempfile::tempdir().unwrap();
    let p = generate_pending().unwrap();
    assert!(live::adopt(d.path(), &p, &Refuse).is_err());
    assert!(!d.path().join(KEY_FILE).exists());
}
