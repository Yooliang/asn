use crate::vendor_adapter::{asn_terminal_id, by_asn_terminal_id, by_launch_key, by_program, for_asn_terminal, ModelList, Resting, ADAPTERS};
use std::collections::BTreeSet;

fn table_of(id: &str) -> &'static str {
    match id {
        "codex" => include_str!("../../../../shared/vendors/codex.json"),
        "gemini" => include_str!("../../../../shared/vendors/gemini.json"),
        "grok" => include_str!("../../../../shared/vendors/grok.json"),
        "minimax" => include_str!("../../../../shared/vendors/minimax.json"),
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
    for not in ["", "AGY", "agy.exe", " agy", "Grok", "grok.exe", "claude", "Codex", "codex.exe"] {
        assert!(by_program(not).is_none() && for_asn_terminal(not).is_none(), "{not:?}");
    }
    assert!(by_launch_key("agy").is_none());
}

#[test]
fn _1917_各家自己那一側只描述_不開程式_不讀寫檔_不連線() {
    for src in [include_str!("gemini/agy.rs"), include_str!("grok/adapter.rs"), include_str!("grok/menu.rs"), include_str!("grok/screen.rs"), include_str!("codex/adapter.rs"), include_str!("minimax/adapter.rs"), include_str!("minimax/menu.rs"), include_str!("minimax/screen.rs")] {
        for banned in ["std::fs", "std::process", "std::net", "tokio::", "crate::relay", "crate::launch", "crate::bridge", "WezTerm"] {
            assert!(!src.contains(banned), "{banned}");
        }
    }
}

#[test]
fn _1918_遠端開_asn_終端的三個代號和顯示名照舊_別的一律不收() {
    let rows: Vec<_> = ADAPTERS.into_iter().filter(|a| a.in_asn_terminal()).map(|a| (asn_terminal_id(a), a.label(), a.program(), a.launch_key())).collect();
    assert_eq!(rows, [("gemini-term".into(), "Gemini", "agy", "gemini"), ("grok-term".into(), "Grok", "grok", "grok"), ("mcode-term".into(), "MiniMax", "mcode", "mcode")]);
    for (id, _, program, _) in &rows {
        assert_eq!(by_asn_terminal_id(id).map(|a| a.program()), Some(*program));
    }
    for not in ["", "-term", "grok", "agy-term", "claude-term", "codex-term", "GROK-term", "grok-term "] {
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
fn _1918_選單長得不一樣的那一家自己認_給的是要按的鍵_別家走共用的判讀() {
    let screen = "┃ 要刪掉嗎？\n┃ 1 (○) 要\n┃ 2 (●) 不要\nTab:next option";
    let menu = by_program("grok").unwrap().menu(screen).unwrap();
    assert_eq!((menu.text.as_str(), menu.options, menu.cursor), ("要刪掉嗎？", vec![('1', "要".to_string()), ('2', "不要".to_string())], 2));
    let many = by_program("grok").unwrap().menu(&screen.replace("(○)", "[ ]").replace("(●)", "[x]")).unwrap();
    assert!(many.options.is_empty() && many.text.contains("要刪掉嗎？"), "可以複選的不替人按");
    for other in ["agy", "codex"] {
        assert!(by_program(other).unwrap().menu(screen).is_none(), "{other}");
    }
}

#[test]
fn 輸入框那一行的原樣() {
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯         │"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯ …       │"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("  │ ❯ cargo test │"), Resting::Typing));
    assert!(matches!(crate::vendor_grok::screen::input_box("│ ❯ …"), Resting::Ready));
    assert!(matches!(crate::vendor_grok::screen::input_box("│ ❯ /"), Resting::Typing));
}

#[test]
fn _1918_codex_搬過來之後_照舊不開在_asn_終端_別台也不能開它的背景夥伴() {
    let codex = by_program("codex").unwrap();
    assert_eq!((codex.label(), codex.launch_key()), ("Codex", "codex"));
    assert!(for_asn_terminal("codex").is_none() && !codex.remote_background() && !codex.terminal_keeps_exit());
    assert_eq!(codex.resting("│ ❯ │"), None);
}

#[test]
fn _1918_列型號的指令_各家自己說() {
    let asks: Vec<_> = ADAPTERS.iter().map(|a| (a.id(), a.model_list())).collect();
    let ask = |args, with_stderr| ModelList { args, with_stderr };
    assert_eq!(asks, [("codex", ask(&["debug", "models"], false)), ("gemini", ask(&["models"], false)), ("grok", ask(&["models"], true)), ("minimax", ask(&[], false))]);
    assert!(by_program("mcode").unwrap().model_rows("M3").unwrap_err().contains("mcode"), "還沒搬的那家說得出原因");
}

#[test]
fn _1918_codex_的清單_只留給人選的_照順序_讀不懂就說原因() {
    let codex = by_program("codex").unwrap();
    let listed = r#"{"models":[{"slug":" b ","visibility":"list"},{"slug":"x","visibility":"hide"},{"visibility":"list"},{"slug":"a","visibility":"list","priority":1,"display_name":"A"}]}"#;
    assert_eq!(codex.model_rows(listed).unwrap(), [("a".to_string(), "A".to_string()), ("b".to_string(), String::new())]);
    assert!(codex.model_rows("You are logged in").unwrap_err().contains("JSON"));
    assert!(codex.model_rows("{}").unwrap_err().contains("models"));
}
