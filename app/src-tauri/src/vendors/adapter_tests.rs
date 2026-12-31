use crate::vendor_adapter::{asn_terminal_id, by_asn_terminal_id, by_launch_key, by_program, for_asn_terminal, Resting, ADAPTERS};
use std::collections::BTreeSet;

fn table_of(id: &str) -> &'static str {
    match id {
        "gemini" => include_str!("../../../../shared/vendors/gemini.json"),
        "grok" => include_str!("../../../../shared/vendors/grok.json"),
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
    for not in ["", "AGY", "agy.exe", " agy", "Grok", "grok.exe", "claude"] {
        assert!(by_program(not).is_none() && for_asn_terminal(not).is_none(), "{not:?}");
    }
    assert!(by_launch_key("agy").is_none());
}

#[test]
fn _1917_各家自己那一側只描述_不開程式_不讀寫檔_不連線() {
    for src in [include_str!("gemini/agy.rs"), include_str!("grok/adapter.rs"), include_str!("grok/screen.rs")] {
        for banned in ["std::fs", "std::process", "std::net", "tokio::", "crate::relay", "crate::launch", "crate::bridge", "WezTerm"] {
            assert!(!src.contains(banned), "{banned}");
        }
    }
}

#[test]
fn _1918_遠端開_asn_終端的兩個代號和顯示名照舊_別的一律不收() {
    let rows: Vec<_> = ADAPTERS.into_iter().filter(|a| a.in_asn_terminal()).map(|a| (asn_terminal_id(a), a.label(), a.program(), a.launch_key())).collect();
    assert_eq!(rows, [("gemini-term".into(), "Gemini", "agy", "gemini"), ("grok-term".into(), "Grok", "grok", "grok")]);
    for (id, _, program, _) in &rows {
        assert_eq!(by_asn_terminal_id(id).map(|a| a.program()), Some(*program));
    }
    for not in ["", "-term", "grok", "agy-term", "claude-term", "GROK-term", "grok-term "] {
        assert!(by_asn_terminal_id(not).is_none(), "{not:?}");
    }
}

#[test]
fn _1918_grok_搬過來之後_結束時照舊不留畫面_也不多帶參數() {
    let grok = by_program("grok").unwrap();
    assert!(!grok.terminal_keeps_exit() && by_program("agy").unwrap().terminal_keeps_exit());
    assert_eq!(grok.terminal_args(&|| panic!("agy 的設定檔不該替 Grok 準備")), Vec::<String>::new());
    assert!(grok.remote_background());
}

#[test]
fn _1918_看畫面判斷有沒有空_各家自己說_沒有規則的回沒有() {
    let grok = by_program("grok").unwrap();
    let cases = [("│ ❯ │", Resting::Ready), ("│ ❯ 打到一半 │", Resting::Typing), ("一般的輸出", Resting::Unsure), ("│ ❯ │\n[stop]", Resting::Working)];
    for (screen, want) in cases {
        assert_eq!(grok.resting(screen), Some(want), "{screen}");
    }
    assert_eq!(by_program("agy").unwrap().resting("│ ❯ │"), None);
}

#[test]
fn 輸入框那一行的原樣() {
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯         │"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯ …       │"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯ cargo test │"), Resting::Typing));
    assert!(matches!(crate::vendor_grok::screen::input_box("│ ❯ …"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("│ ❯ /"), Resting::Typing));
}
