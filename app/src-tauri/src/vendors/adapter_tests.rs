use crate::vendor_adapter::{by_launch_key, by_program, for_asn_terminal, ADAPTERS};
use std::collections::BTreeSet;

fn table_of(id: &str) -> &'static str {
    match id {
        "gemini" => include_str!("../../../../shared/vendors/gemini.json"),
        other => panic!("{other} 搬過來了，這裡也要加它的狀態表"),
    }
}

#[test]
fn _1917_每一家的代號_都對得到狀態表那一個檔_而且不重複() {
    let ids: BTreeSet<_> = ADAPTERS.iter().map(|a| a.id()).collect();
    assert_eq!(ids.len(), ADAPTERS.len());
    for a in ADAPTERS {
        let table: serde_json::Value = serde_json::from_str(table_of(a.id())).unwrap();
        assert_eq!(table["id"], a.id());
        assert_eq!(by_program(a.program()).map(|x| x.id()), Some(a.id()));
        assert_eq!(by_launch_key(a.launch_key()).map(|x| x.id()), Some(a.id()));
    }
}

#[test]
fn _1917_名字要一字不差才認得() {
    for not in ["", "AGY", "agy.exe", " agy", "grok", "claude"] {
        assert!(by_program(not).is_none() && for_asn_terminal(not).is_none(), "{not:?}");
    }
    assert!(by_launch_key("agy").is_none());
}

#[test]
fn _1917_各家自己那一側只描述_不開程式_不讀寫檔_不連線() {
    let src = include_str!("gemini/agy.rs");
    for banned in ["std::fs", "std::process", "std::net", "tokio::", "crate::relay", "crate::launch", "crate::bridge", "WezTerm"] {
        assert!(!src.contains(banned), "{banned}");
    }
}
