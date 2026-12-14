use super::tests::{dir_of, fake_who, login, setup};
use super::*;
use std::fs;

#[cfg(unix)]
fn mode_of(p: PathBuf) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[cfg(unix)]
#[test]
fn 庫裡的權杖檔只有本人讀得到_新存與回存與隔離檔都是0600_舊的寬權限也被收緊() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    for e in ["a@x.test", "b@x.test"] {
        assert_eq!(mode_of(dir_of(h, e).join(CRED)), 0o600, "新存進庫的權杖檔：{e}");
    }
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(dir_of(h, "a@x.test").join(CRED), fs::Permissions::from_mode(0o644)).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    switch_impl(h, "b@x.test", Fault::None, &fake_who).unwrap();
    assert_eq!(mode_of(dir_of(h, "a@x.test").join(CRED)), 0o600, "切走時回存：舊的寬權限要收緊");
    login(h, "u-b", "b@x.test", "B2");
    switch_impl(h, "a@x.test", Fault::None, &|_| Lookup::Timeout).unwrap();
    assert_eq!(mode_of(dir_of(h, "b@x.test").join(QUAR)), 0o600, "隔離檔");
}

#[cfg(unix)]
#[test]
fn 切換前的備份檔走帳號庫同一個存檔設定_每次寫都是0600() {
    use std::os::unix::fs::PermissionsExt;
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    switch_impl(h, "b@x.test", Fault::None, &fake_who).unwrap();
    let bk = backup_dir(h).join("credentials.json");
    assert_eq!(mode_of(bk.clone()), 0o600, "新寫的備份檔");
    fs::set_permissions(&bk, fs::Permissions::from_mode(0o644)).unwrap();
    switch_impl(h, "a@x.test", Fault::None, &fake_who).unwrap();
    assert_eq!(mode_of(bk), 0o600, "再寫一次也是同一個設定");
}

#[cfg(unix)]
#[test]
fn 切回有隔離檔的帳號_轉正寫回庫也是同一個存檔設定() {
    use std::os::unix::fs::PermissionsExt;
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B2");
    switch_impl(h, "a@x.test", Fault::None, &|_| Lookup::Timeout).unwrap();
    let (cred_b, quar_b) = (dir_of(h, "b@x.test").join(CRED), dir_of(h, "b@x.test").join(QUAR));
    assert!(quar_b.exists(), "先造出隔離檔");
    fs::set_permissions(&cred_b, fs::Permissions::from_mode(0o644)).unwrap();
    switch_impl(h, "b@x.test", Fault::None, &fake_who).unwrap();
    assert!(!quar_b.exists(), "隔離檔已轉正");
    assert_eq!(fs::read_to_string(&cred_b).unwrap(), super::tests::cred("B2"), "庫裡改成隔離檔那份");
    assert_eq!(mode_of(cred_b), 0o600);
}
