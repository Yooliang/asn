use super::*;

fn ids(text: &str) -> Vec<String> {
    VendorModels::from_text(Vendor::Muse, text).models.into_iter().map(|m| m.id).collect()
}

#[test]
fn muse_一行一個型號_重複和說明文字不收() {
    assert_eq!(ids("muse-spark-1.2\r\nmuse-ember-1.1\n\nmuse-spark-1.2\nSign in to see more\n"), ["muse-spark-1.2", "muse-ember-1.1"]);
    assert_eq!(ids("Models:\nmuse-spark-1.2 (default)\n  muse-ember-1.1\nDone.\nlatest\n3 models available\nmeta/muse-9\n"), ["muse-spark-1.2", "muse-ember-1.1"]);
    assert_eq!((Vendor::Muse.id(), Vendor::Muse.binary()), ("muse", "muse"));
}

#[test]
fn muse_沒有輸出是沒登入_看不懂是讀不到() {
    let empty = VendorModels::from_text(Vendor::Muse, " \n");
    assert_eq!((empty.status, empty.code), (Status::Unavailable, Some(Code::NotLoggedIn)));
    let odd = VendorModels::from_text(Vendor::Muse, "Please sign in first\n");
    assert_eq!((odd.status, odd.code), (Status::Error, Some(Code::ParseFailed)));
}
