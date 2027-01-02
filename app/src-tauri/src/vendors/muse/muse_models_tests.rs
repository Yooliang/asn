use super::*;
use crate::muse_models::TEST_MUSE;

fn ids(text: &str) -> Vec<String> {
    VendorModels::from_text(Vendor::Muse, text).models.into_iter().map(|m| m.id).collect()
}

#[test]
fn _9231_muse_一行一個型號_重複和說明文字不收() {
    assert_eq!(ids("muse-spark-1.2\r\nmuse-ember-1.1\n\nmuse-spark-1.2\nSign in to see more\n"), ["muse-spark-1.2", "muse-ember-1.1"]);
    assert_eq!(ids("Models:\nmuse-spark-1.2 (default)\n  muse-ember-1.1\nDone.\nlatest\n3 models available\nmeta/muse-9\nmuse-spark-1.1.\n"), ["muse-spark-1.2", "muse-ember-1.1"]);
    assert_eq!((Vendor::Muse.id(), Vendor::Muse.binary()), ("muse", "muse"));
}

#[test]
fn _9231_muse_沒有輸出是沒登入_看不懂是讀不到() {
    let empty = VendorModels::from_text(Vendor::Muse, " \n");
    assert_eq!((empty.status, empty.code), (Status::Unavailable, Some(Code::NotLoggedIn)));
    let odd = VendorModels::from_text(Vendor::Muse, "Please sign in first\n");
    assert_eq!((odd.status, odd.code), (Status::Error, Some(Code::ParseFailed)));
}

#[test]
fn _9231_沒開_muse_code_的入口_不問它的型號也不回報_別家照舊() {
    let old = [Vendor::Claude, Vendor::Codex, Vendor::Gemini, Vendor::Grok, Vendor::Minimax, Vendor::Pi];
    TEST_MUSE.set(Some(false));
    assert_eq!(Vendor::here(), old);
    TEST_MUSE.set(Some(true));
    assert_eq!(Vendor::here(), Vendor::ALL);
    TEST_MUSE.set(None);
    assert_eq!(Vendor::here().contains(&Vendor::Muse), crate::launch::profiles::muse_code_wanted());
}

#[test]
fn _9545_muse_問型號的那一句() {
    let super::sources::Reads::Command { ask, .. } = crate::muse_models::SOURCE.reads else { panic!("Muse 要開指令問") };
    assert_eq!(ask(), crate::vendor_adapter::ModelList { args: &["exec", "--list-models"], with_stderr: false });
}
