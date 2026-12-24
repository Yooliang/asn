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
