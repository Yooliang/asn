use super::tests::*;
use super::*;
use std::fs;

fn cred_until(tag: &str, at: i64) -> String {
    cred(tag).replace("\"expiresAt\":1", &format!("\"expiresAt\":{at}"))
}
fn later() -> i64 {
    crate::auth::now_ms() as i64 + 3_600_000
}
fn two_saved(h: &Path) {
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
}
fn live(h: &Path, uuid: &str, email: &str, cred: &str) {
    login(h, uuid, email, "x");
    fs::write(cred_path(h), cred).unwrap();
}
fn only_401(c: &[u8]) -> Lookup {
    let _ = c;
    Lookup::Unauthorized
}

#[test]
fn _7644_放到過期才切走_新的登入留得住_切回來用它() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("A2", 5));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "查不出來就不動存的那份");
    assert_eq!(read(quar(h)), cred_until("A2", 5), "過期的 401 不是失效，先留著");
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(cred_path(h)), cred_until("A2", 5), "切回來用比較新的那份，A1 已經換掉了");
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "還沒核對過，不轉正");
    let renewed = cred_until("A3", later());
    fs::write(cred_path(h), &renewed).unwrap();
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), renewed, "Claude 換新後核對相符才轉正");
    assert!(!quar(h).exists());
}

#[test]
fn _7644_還沒過期就_401_照舊當失效_不留() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("A2", later()));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!quar(h).exists());
    fs::write(quar(h), cred_until("A2", later())).unwrap();
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(cred_path(h)), cred("A1"));
    assert!(!quar(h).exists());
}

#[test]
fn _7644_先用了沒核對過的_結果是別人的_存的那份還在_不再用它() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("B2", 5));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    fs::write(cred_path(h), cred_until("B3", later())).unwrap();
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
    assert!(!quar(h).exists(), "核對出來不是他的，不能再拿來用");
    assert!(read(cred_path(h)).contains("ACCESS-B3"), "存回乙，切過去用的也是新的");
}

#[test]
fn _7644_開著的視窗把甲的登入寫回來_切走時存回甲_不丟掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    fs::write(quar(h), cred("A0")).unwrap();
    live(h, "u-b", "b@x.test", &cred_until("A2", 9));
    sw(h, "a@x.test").unwrap();
    assert_eq!(read(cred_path(h)), cred_until("A2", 9), "切過去用的是剛存回的那份，不是切之前讀的舊副本");
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred_until("A2", 9));
    assert_eq!(read(dir_of(h, "b@x.test").join(CRED)), cred("B1"));
    assert!(!quar(h).exists() && read_usable_at(&dir_of(h, "a@x.test")).is_some());
}

#[test]
fn _7644_查出來是別的帳號_比存的舊_不在庫裡_沒有_refresh_token_都不存() {
    for live_cred in [cred("A0"), cred_until("C1", 9), cred_until("A2", 9).replace("FAKE-REFRESH-A2", "")] {
        let d = setup();
        let h = d.path();
        two_saved(h);
        live(h, "u-b", "b@x.test", &live_cred);
        sw(h, "a@x.test").unwrap();
        assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "{live_cred}");
        assert_eq!(read(cred_path(h)), cred("A1"));
        assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
    }
}

#[test]
fn _7644_查不到但跟存的一樣_不多留一份_重新登入後舊的隔離檔清掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred("A1"));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!quar(h).exists());
    fs::write(quar(h), cred_until("A2", 9)).unwrap();
    live(h, "u-a", "a@x.test", &cred_until("A9", 99));
    save_current(h).unwrap();
    assert!(!quar(h).exists(), "剛登入的才算數");
}

fn timeout(c: &[u8]) -> Lookup {
    let _ = c;
    Lookup::Timeout
}

fn b_kept_then_old_one_live(h: &Path) -> PathBuf {
    two_saved(h);
    let kept = dir_of(h, "b@x.test").join(QUAR);
    live(h, "u-b", "b@x.test", &cred_until("B2", later()));
    switch_impl(h, "a@x.test", Fault::None, &timeout).unwrap();
    assert!(read(kept.clone()).contains("ACCESS-B2"));
    switch_impl(h, "b@x.test", Fault::None, &timeout).unwrap();
    assert_eq!(read(cred_path(h)), cred("B1"), "還沒過期又查不出來：先用存的，留著的下次再查");
    kept
}

#[test]
fn _7644_留著的那份沒拿出來用過_登入檔變成別人的_不刪它() {
    let d = setup();
    let h = d.path();
    let kept = b_kept_then_old_one_live(h);
    fs::write(cred_path(h), cred_until("A2", later())).unwrap();
    sw(h, "a@x.test").unwrap();
    assert!(read(kept.clone()).contains("ACCESS-B2"), "登入檔是甲的，不代表留著的也是甲的");
    assert!(read(dir_of(h, "a@x.test").join(CRED)).contains("ACCESS-A2"));
    sw(h, "b@x.test").unwrap();
    assert!(read(cred_path(h)).contains("ACCESS-B2"), "切回乙，用的是乙最新的那份");
    assert!(!kept.exists());
}

#[test]
fn _7644_舊的那份還核對得過_比它新的留著的不刪() {
    let d = setup();
    let h = d.path();
    let kept = b_kept_then_old_one_live(h);
    sw(h, "a@x.test").unwrap();
    assert!(read(kept.clone()).contains("ACCESS-B2"));
    sw(h, "b@x.test").unwrap();
    assert!(read(cred_path(h)).contains("ACCESS-B2"));
    assert!(!kept.exists());
}

#[test]
fn _7644_拿出來用過的記號_切走或換一份就清掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    let mark = dir_of(h, "a@x.test").join(QUAR_IN_USE);
    live(h, "u-a", "a@x.test", &cred_until("A2", 5));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!mark.exists());
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    assert!(mark.exists(), "先用了沒核對過的，記下來");
    fs::write(cred_path(h), cred_until("A3", 6)).unwrap();
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!mark.exists() && read(quar(h)).contains("ACCESS-A3"));
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    sw(h, "b@x.test").unwrap();
    assert!(!mark.exists() && !quar(h).exists(), "核對相符就都清掉");
}

#[test]
fn _7644_留在乙名下的那份其實是甲的_查出來時存回甲_不刪掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    let (kept, a) = (dir_of(h, "b@x.test").join(QUAR), dir_of(h, "a@x.test"));
    live(h, "u-b", "b@x.test", &cred_until("A2", later()));
    switch_impl(h, "a@x.test", Fault::None, &timeout).unwrap();
    assert!(read(kept.clone()).contains("ACCESS-A2") && read(a.join(CRED)) == cred("A1"));
    sw(h, "b@x.test").unwrap();
    assert!(!kept.exists());
    assert_eq!(read(cred_path(h)), cred("B1"), "切到乙用的是乙的");
    assert!(read(a.join(CRED)).contains("ACCESS-A2"), "甲換新的登入存回甲");
    sw(h, "a@x.test").unwrap();
    assert!(read(cred_path(h)).contains("ACCESS-A2"), "切回甲不用重新登入");
}

#[test]
fn _7644_留在乙名下的那份比甲存的舊_不蓋掉甲() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    let (kept, a) = (dir_of(h, "b@x.test").join(QUAR), dir_of(h, "a@x.test"));
    fs::write(&kept, cred_until("A2", later())).unwrap();
    let newest = cred_until("A9", later() + 3_600_000);
    fs::write(a.join(CRED), &newest).unwrap();
    live(h, "u-a", "a@x.test", &newest);
    sw(h, "b@x.test").unwrap();
    assert!(!kept.exists());
    assert_eq!(read(a.join(CRED)), newest);
}
