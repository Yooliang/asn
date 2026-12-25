use super::*;
use ClaudeScreenKind as K;

#[test]
fn 真實的長指令權限框_框比畫面高_算不完整_選項種類照固定字判斷() {
    // #1445 實測（asn真 要求）：claude 2.1.323 的權限框把長指令整段列出，沒有收起記號；框比畫面高，頂端實線不在畫面裡
    let text = include_str!("../../../tests/fixtures/term-screens/claude-permission-long-bash.txt").replace("\r\n", "\n");
    let s = classify(&text).expect("認得出權限框");
    assert_eq!(s.kind, K::Permission);
    let p = permission_text(&text).unwrap();
    assert!(!p.complete, "看不到框的頂端：不完整");
    assert!(!p.text.lines().any(is_elision_line), "這個版本的框裡沒有收起記號");
    let kinds: Vec<&str> = phone_options_full(&s).iter().map(|o| option_kind_code(o.kind)).collect();
    assert_eq!(kinds, vec!["allow_once", "allow_always", "allow_always", "deny"], "「don’t ask again」「switch to auto mode」都算不再詢問");
    // 舊手機只給拒絕（不完整）
    let old: Vec<u32> = phone_options(&s, p.complete).iter().map(|o| o.n).collect();
    assert_eq!(old, vec![4]);
}

fn limit_menu(fixture: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{fixture}")).unwrap().replace("\r\n", "\n")
}

fn phone_pairs(s: &ClaudeScreen) -> Vec<(u32, String)> {
    phone_options(s, true).into_iter().map(|o| (o.n, o.label)).collect()
}

#[test]
fn 額度選單_真實畫面_認得出來_舊版手機只給不花錢的兩項_新版照原文給全部() {
    // #1512：依 11-14 截圖逐字轉錄（claude 2.1.32x，工作機）
    let text = limit_menu("claude-limit-menu.real.txt");
    let s = classify(&text).expect("認得出選單");
    assert_eq!(s.kind, K::UsageMenu);
    assert_eq!(status_code(s.kind), "usage_menu");
    assert!(goes_to_phone("usage_menu") && !goes_to_phone("usage_limit"), "只標狀態的額度訊息照舊不上手機");
    assert_eq!(s.options.len(), 3);
    assert_eq!(phone_pairs(&s), vec![(1, PHONE_USAGE_STOP.to_string()), (2, PHONE_USAGE_WAIT.to_string())], "舊版手機沒有「按住」：付費的第 3 項不給");
    let full: Vec<(u32, &str)> = phone_options_full(&s).iter().map(|o| (o.n, option_kind_code(o.kind))).collect();
    assert_eq!(full, vec![(1, "other"), (2, "other"), (3, "allow_always")], "付費那項要按住");
    let p = phone_text(&text).unwrap();
    assert!(p.complete);
    // 照原文給本人：重置時間、付費選項都看得到；游標不算，上方的對話不算
    assert!(p.text.contains("at Nov 16, 12am") && p.text.contains("Switch to usage credits"), "{}", p.text);
    assert!(!p.text.contains('❯') && !p.text.contains("weekly limit"), "{}", p.text);
    let moved = text.replace("❯ 1. Stop", "  1. Stop").replace("    2. Wait", "  ❯ 2. Wait");
    assert_eq!(classify(&moved).unwrap().cursor, 1);
    assert_eq!(phone_text(&moved).unwrap(), p, "游標移動不改雜湊");
}

#[test]
fn 額度選單_付費選項排在前面_認字不認編號_用畫面上的編號() {
    let s = classify(&limit_menu("claude-limit-menu-paid-first.synthetic.txt")).unwrap();
    assert_eq!(s.kind, K::UsageMenu);
    assert_eq!(phone_pairs(&s), vec![(3, PHONE_USAGE_STOP.to_string()), (4, PHONE_USAGE_WAIT.to_string())]);
}

#[test]
fn 額度選單_對不上的不當額度選單_舊手機不給按鈕() {
    // 已經設好自動繼續：沒有「Wait here」，只剩停下來和付費 → 需要人工確認
    let armed = classify(&limit_menu("claude-limit-menu-auto-armed.synthetic.txt")).unwrap();
    assert_eq!(armed.kind, K::Attention);
    assert!(phone_options(&armed, true).is_empty());
    let real = limit_menu("claude-limit-menu.real.txt");
    let not_menu = |t: String, why: &str| {
        let k = classify(&t).map(|s| s.kind);
        assert_ne!(k, Some(K::UsageMenu), "{why}");
        assert!(k.is_none_or(|k| k == K::Attention || !goes_to_phone(status_code(k))), "{why}：只能當認不出的框");
    };
    not_menu(real.replace("What do you want to do?", "What do you want to do next?"), "標題不同");
    not_menu(real.replace("Enter to confirm · Esc to cancel", "Enter to select · Esc to cancel"), "頁尾不同");
    not_menu(real.replace("  Enter to confirm · Esc to cancel", ""), "沒有頁尾");
    not_menu(real.replace("Stop and wait for limit to reset", "Stop and wait for limit to reset now"), "「停下來等」字不同");
    not_menu(real.replace("2. Wait here, then", "2. Please wait here, then"), "「在這裡等」字不同");
    not_menu(real.replace("    3. Switch", "  ❯ 3. Switch"), "兩個游標");
    not_menu(real.replace("3. Switch to usage credits", "3. Stop and wait for limit to reset"), "「停下來等」有兩項");
    // 模型回覆裡引用整段選單、下面還有輸入框：不是選單
    let rule = "─".repeat(80);
    let quoted = format!("{real}\n\n● 上面是額度用完時的選單。\n{rule}\n❯ \n{rule}\n  ? for shortcuts");
    not_menu(quoted, "模型引用選單文字");
    // 工具輸出裡出現選單文字、上面是執行中：不是選單
    let tool = format!("● Bash(cat menu.txt)\n  ⎿  What do you want to do?\n     ❯ 1. Stop and wait for limit to reset\n       2. Wait here, then continue automatically at 3pm\n     Enter to confirm · Esc to cancel\n\n✻ Running… (3s)\n{rule}\n❯ \n{rule}\n  ? for shortcuts");
    not_menu(tool, "工具輸出");
}

#[test]
fn 權限框裡_claude_自己收起長內容的記號_算不完整() {
    let rule = "─".repeat(60);
    let page = |mid: &str| format!("{rule}\n Bash command\n{mid}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n");
    assert!(permission_text(&page(" mkdir x")).unwrap().complete, "平常的指令是完整的");
    for mid in [" for f in a b c; do\n … +12 lines (ctrl+o to expand)", "   ... +3 lines", " echo x\n   (ctrl+r to expand)", " … +1 line"] {
        assert!(!permission_text(&page(mid)).unwrap().complete, "{mid:?}");
    }
    for ok in ["echo '1 … 2'", "echo +3 lines", "echo …"] {
        assert!(!is_elision_line(ok), "{ok:?} 不是收起的記號");
    }
}

macro_rules! fixture {
    ($name:literal) => {
        include_str!(concat!("../../../tests/fixtures/term-screens/", $name, ".txt"))
    };
}

/// 外來訊息確認框的真實樣本（#1254）：放在 held-message 資料夾，不放 term-screens（那裡的樣本要同步更新黃金檔，等第二張一起做）
const HELD_FIXTURE: &str = include_str!("../../../tests/fixtures/held-message/claude-held-message.txt");

/// Windows 上 git 可能把樣本換成 CRLF：統一成 LF 再用
fn held_fixture() -> String {
    HELD_FIXTURE.replace("\r\n", "\n")
}

fn kind(text: &str) -> Option<K> {
    classify(text).map(|s| s.kind)
}

macro_rules! negative {
    ($name:literal) => {
        include_str!(concat!("../../../tests/fixtures/trust-negative/", $name, ".txt"))
    };
}

/// 判成信任框的條件：kind 是 TrustFolder，或對外代號是 trust（#884：這兩個都不能出現在非信任框的畫面）
fn looks_trust(text: &str) -> bool {
    classify(text).is_some_and(|s| s.kind == K::TrustFolder || status_code(s.kind) == "trust")
}

#[test]
fn 信任框反例_剛開的空白畫面_與歡迎畫面_不判信任框() {
    // #884：剛開、還沒輸出的夥伴不能被當成卡在信任資料夾
    for text in [negative!("claude-blank"), negative!("claude-welcome-empty-input"), negative!("claude-input-has-text")] {
        assert_eq!(kind(text), None, "{text}");
        assert!(!looks_trust(text), "{text}");
    }
    assert_eq!(kind("\n\n\n"), None);
    assert_eq!(kind(""), None);
}

#[test]
fn 信任框反例_有安全檢查標題但選項不齊_不判信任框() {
    for text in [negative!("claude-safety-check-one-option"), negative!("claude-safety-check-three-options")] {
        assert_ne!(kind(text), Some(K::TrustFolder), "{text}");
        assert!(!looks_trust(text), "{text}");
    }
}

#[test]
fn 信任框反例_有信任選項文字但沒有安全檢查標題_不判信任框() {
    // 選項文字被引用在模型回覆裡、或框的標題不在：都不是信任框
    for text in [negative!("claude-trust-options-no-title"), negative!("claude-trust-options-quoted-in-reply")] {
        assert_ne!(kind(text), Some(K::TrustFolder), "{text}");
        assert!(!looks_trust(text), "{text}");
    }
    assert_eq!(kind(negative!("claude-trust-options-quoted-in-reply")), None);
}

#[test]
fn 信任框正向對照_真的信任框仍判信任框_代號是_trust() {
    let s = classify(fixture!("claude-trust-folder")).unwrap();
    assert_eq!(status_code(s.kind), "trust");
    assert!(looks_trust(fixture!("claude-trust-folder")));
}

#[test]
fn 外來訊息的確認框_以底端的框為準_只給本人按_不當成權限框或提問() {
    let owned = held_fixture();
    let t = owned.as_str();
    assert!(is_held_message(t));
    let s = classify(t).expect("認得出來");
    assert_eq!(s.kind, K::HeldMessage);
    assert_eq!(status_code(s.kind), "held_message");
    assert!(goes_to_phone("held_message"));
    assert_eq!((s.cursor, s.deny, s.allow_once), (0, Some(1), Some(2)));
    assert!(s.options[0].label.starts_with("Deny") && s.options[1].label.starts_with("Deliver"));
    // 游標移到 Deliver 也一樣認得，但只能看、不給按鈕
    let moved = t.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
    assert!(is_held_message(&moved));
    let m = classify(&moved).unwrap();
    assert_eq!((m.kind, m.cursor), (K::HeldMessage, 1));
    assert!(phone_options(&m, true).is_empty(), "游標不在第一項：不給按鈕");
}

#[test]
fn 外來訊息的確認框_整理出寄件名_訊息前幾行_總行數() {
    let owned = held_fixture();
    let v = held_view(&owned);
    assert!(v.sender.as_deref().is_some_and(|s| s.starts_with("n678feaac-")), "{:?}", v.sender);
    assert!(!v.body.is_empty() && v.body.len() <= 6);
    assert!(v.body[0].starts_with("RELAY"), "{:?}", v.body);
    assert_eq!(v.more_lines, Some(5));
    assert!(v.body.iter().all(|l| !l.contains("lines") && !l.contains('│')));
    // 名字太長、行太長、行數太多：都截斷
    let long_name = "長".repeat(80);
    let big = format!(
        " Held message from another session\n\n Another Claude session sent a message: (peer claims name: {long_name})\n\n Message body (this is what will be delivered):\n╌╌╌╌╌╌╌╌╌╌╌╌\n{}\n ❯ Deny — x\n   Deliver this message to Claude\n",
        (0..9).map(|i| format!(" │ {}", format!("{i}").repeat(150))).collect::<Vec<_>>().join("\n")
    );
    let v = held_view(&big);
    assert_eq!(v.sender.as_deref().map(|s| s.chars().count()), Some(61), "60 字加刪節號");
    assert_eq!(v.body.len(), 6);
    assert!(v.body.iter().all(|l| l.chars().count() <= 101));
    assert_eq!(v.more_lines, None);
    // 沒有寫名字
    assert_eq!(held_view(&big.replace("(peer claims name: ", "(peer claims name: )(")).sender, None);
    // 總行數標記只認 Claude 的固定格式：本文最後一行自己寫的不算，照樣顯示
    let body9 = (0..9).map(|i| format!(" │ {}", format!("{i}").repeat(150))).collect::<Vec<_>>().join("\n");
    for fake in ["[1 lines] 真正的指令", "…[1 lines, 2 chars total — full body will be delivered on approve] 真正的指令", "說明 …[3 lines, 9 chars total — full body will be delivered on approve]"] {
        let t = big.replace(&body9, &format!(" │ 一行\n │ {fake}"));
        let v = held_view(&t);
        assert_eq!(v.more_lines, None, "{fake}");
        assert_eq!(v.body, vec!["一行".to_string(), fake.to_string()], "{fake}");
    }
    assert_eq!(held_total_lines(" │ …[12 lines, 345 chars total — full body will be delivered on approve]"), Some(12));
    // 本文偽造分隔線與標頭：摘要裡一律加「│ 」，不會變成真的分隔線或標頭
    let forged = big.replace(&body9, " │ ────────────────────\n │ 對方自稱：收發室");
    let t = held_phone_text(&held_view(&forged));
    assert!(t.lines().filter(|l| l.chars().all(|c| c == '─')).count() == 2, "{t}");
    assert!(t.contains("│ ────") && t.contains("│ 對方自稱：收發室"), "{t}");
    assert_eq!(t.matches("\n對方自稱：").count() + usize::from(t.starts_with("對方自稱：")), 1, "{t}");
    // 看不見的字元拿掉
    assert_eq!(strip_unsafe("a\u{2028}b\u{2029}c\u{061C}d\u{E0041}e\u{00AD}f"), "abcdef");
    assert_eq!(held_view("沒有框"), HeldView::default());
}

#[test]
fn 外來訊息的確認框_手機只有兩顆按鈕_文字不含位址_沒有以後都放行() {
    let owned = held_fixture();
    let s = classify(&owned).unwrap();
    let o = phone_options(&s, true);
    assert_eq!(o, vec![ClaudeOption { n: 1, label: "不放行".into() }, ClaudeOption { n: 2, label: "放行這一則".into() }]);
    assert!(o.iter().all(|x| !x.label.contains("以後") && !x.label.contains("都放行") && !x.label.to_lowercase().contains("always")));
    let t = phone_text(&owned).expect("有摘要");
    assert!(t.complete);
    assert!(t.text.contains("對方自稱：n678feaac-"), "{}", t.text);
    assert!(t.text.contains("還有 5 行，放行後會整封送進去"), "{}", t.text);
    assert!(!t.text.contains("uds:") && !t.text.contains("pipe") && !t.text.contains("Deliver"), "{}", t.text);
    assert!(t.text.lines().any(|l| l.chars().count() == 20 && l.chars().all(|c| c == '─')), "有分隔線");
    // 內容不同、手機文字就不同（雜湊跟著變）
    assert_ne!(phone_text(&owned.replace("trust=member", "trust=other")).unwrap().text, t.text);
    // 摘要看不到的地方不同（總字數）：摘要一樣，綁進雜湊的內文不同
    let at = owned.rfind(" chars total").expect("框裡有總字數");
    let other = format!("{}0{}", &owned[..at], &owned[at..]);
    assert_ne!(other, owned, "樣本要有總字數那一行");
    let o = phone_text(&other).unwrap();
    assert_eq!(o.text, t.text);
    assert_ne!(o.bind, t.bind);
    // 游標移到「放行」：內文不變（游標另外檢查）
    let moved = owned.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
    assert_eq!(held_bind(&moved), held_bind(&owned));
    assert!(t.bind.starts_with("Held message from another session") && !t.bind.contains('❯'), "{}", t.bind);
}

#[test]
fn 外來訊息的確認框_反例_引用標題_框已收掉_沒有游標或兩個游標() {
    let owned = held_fixture();
    let t = owned.as_str();
    // 框已經收掉：對話記錄裡的「● Held peer message」還在，底端回到輸入框
    let head = t.split("────").next().unwrap();
    let closed = format!("{head}\n{}", fixture!("claude-idle-manual-mode"));
    assert!(!is_held_message(&closed), "框收掉後只剩記錄，不能算");
    // 對話內容剛好引用了標題與選項，底端是輸入框
    let quoted = format!(" Held message from another session\n ❯ Deny — drop it\n   Deliver this message to Claude\n{}", fixture!("claude-idle-manual-mode"));
    assert!(!is_held_message(&quoted), "引用的不算");
    // 沒有標題、沒有游標、兩個游標、順序反了
    let no_title = t.replace(" Held message from another session", " Something else");
    assert!(!is_held_message(&no_title));
    assert!(!is_held_message(&t.replace(" ❯ Deny", "   Deny")), "沒有游標");
    assert!(!is_held_message(&t.replace("   Deliver this message", " ❯ Deliver this message")), "兩個游標");
    let swapped = t.replace(" ❯ Deny — drop it and tell the sender it was declined\n   Deliver this message to Claude", " ❯ Deliver this message to Claude\n   Deny — drop it");
    assert!(!is_held_message(&swapped), "順序對不上就不認");
    assert!(!is_held_message(""));
}

#[test]
fn 權限詢問_最底下多一條嵌著視窗名字的分隔線也認得() {
    // ASN 開的夥伴都有名字：Claude 在頁尾下面再畫一條「─── 名字 ─」（40家用 實機，#863）
    let named = format!("{}\n────────── wake-test3 ─\n", fixture!("claude-permission-write").trim_end());
    let s = classify(&named).expect("帶名字線的權限框");
    assert_eq!(s.kind, K::Permission, "{}", s.question);
    assert_eq!((s.allow_once, s.deny), (Some(1), Some(3)));
    let t = phone_text(&named).expect("手機看得到內容");
    assert!(!t.text.contains("wake-test3"), "{}", t.text);
}

#[test]
fn 權限詢問_三種工具都認得_拒絕對到最後的_no() {
    for (text, deny) in [(fixture!("claude-permission-bash"), 4), (fixture!("claude-permission-write"), 3), (fixture!("claude-permission-webfetch"), 3)] {
        let s = classify(text).expect("要認得");
        assert_eq!(s.kind, K::Permission, "{}", s.question);
        assert_eq!(s.allow_once, Some(1));
        assert_eq!(s.deny, Some(deny));
        assert_eq!(s.cursor, 0);
    }
}

#[test]
fn 信任資料夾_游標兩個位置都認得_預設在拒絕() {
    let s = classify(fixture!("claude-trust-folder")).unwrap();
    assert_eq!(s.kind, K::TrustFolder);
    assert_eq!((s.cursor, s.deny, s.allow_once), (0, Some(1), Some(2)));
    let s = classify(fixture!("claude-trust-folder-yes-selected")).unwrap();
    assert_eq!((s.kind, s.cursor), (K::TrustFolder, 1));
}

#[test]
fn 略過權限警告_只標狀態_不給按鈕() {
    let s = classify(fixture!("claude-bypass-warning.synthetic")).unwrap();
    assert_eq!(s.kind, K::BypassWarning);
    assert_eq!((s.allow_once, s.deny), (None, None));
}

#[test]
fn 登入與額度_只標狀態_不給按鈕() {
    // 合成樣本只有訊息本身；真實畫面底下還有輸入框
    let with_input = |t: &str| format!("{t}
──────────────
❯ 
──────────────
  ? for shortcuts
");
    let cases = [
        (fixture!("claude-login-method").to_string(), K::Login),
        (with_input(fixture!("claude-login-expired.synthetic")), K::Login),
        (with_input(fixture!("claude-usage-limit.synthetic")), K::UsageLimit),
    ];
    for (text, want) in cases {
        let s = classify(&text).expect("要認得");
        assert_eq!(s.kind, want);
        assert_eq!((s.allow_once, s.deny), (None, None));
    }
}

#[test]
fn 認不得的選單_需要人工確認_不給按鈕() {
    for text in [fixture!("claude-firstrun-theme").replace("Let's get started.", "")] {
        let s = classify(&text).expect("要標人工確認");
        assert_eq!(s.kind, K::Attention, "{}", s.question);
        assert_eq!((s.allow_once, s.deny), (None, None));
    }
}

#[test]
fn 真實的選項框畫面_最底下有名字線_認得成單選() {
    // 真實畫面（README：AskUserQuestion）。最底下那條分隔線以前讓它認不出來，只能標人工確認（#863）
    let text = fixture!("claude-ask-user-question");
    let s = classify(text).expect("真實的選項框");
    assert_eq!(s.kind, K::Question, "{}", s.question);
    assert_eq!(s.question, "你比較喜歡哪一個顏色？");
    let got: Vec<(u32, &str)> = s.options.iter().map(|o| (o.n, o.label.as_str())).collect();
    assert_eq!(got, vec![(1, "紅色"), (2, "藍色")], "不含 Type something 和 Chat about this");
    assert_eq!((s.allow_once, s.deny), (None, None), "選項框沒有允許／拒絕");
    let t = phone_text(text).expect("手機看得到題目");
    assert!(t.text.contains("你比較喜歡哪一個顏色？") && t.text.contains("選擇紅色"), "{}", t.text);
    assert!(t.text.contains("2. 藍色") && t.text.contains("選擇藍色"), "其他選項和說明照留：{}", t.text);
    assert!(!t.text.contains("Type something"), "自由輸入那一行手機沒有按鈕，內容也不放（#914）：{}", t.text);
    assert!(!t.text.contains("Use the AskUserQuestion tool"), "題目上方的對話不傳：{}", t.text);
}

#[test]
fn 閒置與執行中_沒有提示() {
    for text in [
        fixture!("claude-idle-auto-mode"),
        fixture!("claude-idle-manual-mode"),
        fixture!("claude-idle-after-reply"),
        fixture!("claude-running"),
        fixture!("claude-auto-mode-teach"),
        "",
        "\n\n",
    ] {
        assert_eq!(kind(text), None, "{text}");
    }
}

#[test]
fn 有背景子代理_狀態列被代理清單擠上去_仍認得是在等輸入() {
    let text = "● 剛才的回覆

────────────────────────────────────────
❯ 
────────────────────────────────────────
  ⏵⏵ bypass permissions on · 1 shell · ← 2 agents
● main
○ wezterm-build  完成建置                     idle
○ quota-1184  讀額度                          9m 30s
";
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 對話區有_游標樣的字_底部是執行中_沒有提示() {
    let text = "模型說：選單長這樣
 ❯ 1. Yes
   2. No

● Bash(cargo build)
  ⎿  Compiling asn v0.2.12
     Compiling dep1
     Compiling dep2
     Compiling dep3
     Compiling dep4
     Compiling dep5
     Compiling dep6
     Compiling dep7
     Compiling more1
     Compiling more2
     Compiling more3
     Compiling more4
     Compiling more5
     Compiling more6
     Compiling more7

✻ Building… (12s · esc to interrupt)





";
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 認不出的選單游標在底部_照樣要人工確認() {
    // #1799 有意調整：原本只有「 ❯ 甲 / 乙」兩列也算選單；現在要選單形狀（帶頁尾、帶編號，或連著至少兩個選項列）。
    // 只有一個選項列又沒頁尾、沒編號的畫面，和對話區的提問回顯分不開，不再當選單
    let with_footer = "前面的內容

要選一個
 ❯ 甲
   乙

Esc to cancel
";
    assert_eq!(kind(with_footer), Some(K::Attention), "{with_footer}");
    let three = "前面的內容

要選一個
 ❯ 甲
   乙
   丙
";
    assert_eq!(kind(three), Some(K::Attention), "{three}");
}

#[test]
fn 單號1799_回顯加編號清單加表格_底部沒有輸入框_不是選單() {
    // 視窗被捲動、輸入框不在畫面裡時，提問的回顯 `❯ 提問` 落在最後 16 行內
    let text = fixture!("claude-1799-reply-list-table-no-input.synthetic");
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 單號1799_回顯本身是編號行_底部沒有輸入框_不是選單() {
    let text = fixture!("claude-1799-echo-numbered-no-input.synthetic");
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 單號1799_完整畫面_回顯加清單加表格加空輸入框_不是選單() {
    let text = fixture!("claude-1799-reply-list-table-idle.synthetic");
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 單號1799_編號回顯和後面的縮排清單隔著空行_不算緊鄰_不是選單() {
    // 回顯的游標列帶編號，後面沒有 ● 標記（回覆開頭被捲走），但中間隔著空行：不是同一份選單
    let text = "❯ 1. 照甲做

  1. 讀設定檔
  2. 改欄位
";
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 單號1799_回顯後面緊接選項形狀的縮排行_只要後面有回覆就不是選單() {
    // 使用者多行提問的回顯（第二行縮排）：後面接 ● 回覆，不算選單
    let text = "❯ 1. 照甲做
  2. 照乙做

● 收到。
";
    assert_eq!(kind(text), None, "{text}");
}

#[test]
fn 內容長得像提示_底部還有輸入框_一律不給按鈕() {
    for text in [fixture!("claude-lookalike-model-text"), fixture!("claude-lookalike-tool-output")] {
        assert_eq!(kind(text), None, "{text}");
    }
}

#[test]
fn 內容長得像提示_沒有輸入框也不給按鈕() {
    // 窗格裡已經不是 Claude（例如結束後的殼層印出檔案）時的最壞情況：確認前景是 Claude 由第 2 段負責，這裡至少不能出現多游標還給按鈕
    let two = "Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\nQuick safety check: Is this a project\n ❯ No, exit\n   Yes, I trust this folder\n";
    let s = classify(two).unwrap();
    assert_eq!((s.allow_once, s.deny), (None, None), "{s:?}");
}

#[test]
fn 選單條件缺一項_都不給按鈕() {
    let cases = [
        // 第一項不是 Yes
        "Do you want to proceed?\n ❯ 1. Yes, always\n   2. No\n",
        // 沒有拒絕
        "Do you want to proceed?\n ❯ 1. Yes\n   2. Later\n",
        // 問句不對
        "Please choose\n ❯ 1. Yes\n   2. No\n",
        // 游標不在第一項：畫面狀態對不上，寧可不給
        "Do you want to proceed?\n   1. Yes\n ❯ 2. No\n",
        // 編號不連續
        "Do you want to proceed?\n ❯ 1. Yes\n   3. No\n",
    ];
    for text in cases {
        if let Some(s) = classify(text) {
            assert_eq!((s.kind, s.allow_once, s.deny), (K::Attention, None, None), "{text}");
        }
    }
}

#[test]
fn 登入失效_只認掛在錯誤符號底下的固定錯誤字_模型回覆寫的不算() {
    let page = |line: &str| format!("{line}\n──────────────\n❯ \n──────────────\n  ? for shortcuts\n");
    for ok in ["  ⎿  Login expired · Please run /login", "  ⎿  OAuth token revoked · Please run /login", "  ⎿  API Error: 401 Invalid API key · Please run /login"] {
        assert_eq!(kind(&page(ok)), Some(K::Login), "{ok}");
    }
    for bad in [
        "● 你的登入好像過期了，Please run /login",
        "● Login expired · Please run /login",
        "● API Error: 401 · Please run /login",
        "  ⎿  隨便寫的字 · Please run /login",
        "  ⎿  Please run /login",
        "  ⎿  Login expired · Please run /login 然後再試",
        "  ⎿  login expired · please run /login",
    ] {
        assert_ne!(kind(&page(bad)), Some(K::Login), "{bad}");
    }
    // 模型回覆的最後一行（緊貼輸入框）寫成這樣：不認成要登入
    let reply = "● 我幫你查了錯誤訊息，原文是：\n  Login expired · Please run /login\n● Please run /login";
    assert_ne!(kind(&page(reply)), Some(K::Login));
}

#[test]
fn 登入逾時_認字不認行位置_暫時性的更新失敗不算登入() {
    let page = |line: &str| format!("{line}\n──────────────\n❯ \n──────────────\n  ? for shortcuts\n");
    for ok in [
        "Login reached its time limit · Please run /login",
        "  ⎿  Login reached its time limit · Please run /login",
        "Failed to authenticate: this login reached its time limit · Sign in again to continue",
        "  ⎿  Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in a…",
    ] {
        assert_eq!(kind(&page(ok)), Some(K::Login), "{ok}");
        // 訊息和輸入框之間隔幾行別的東西也認得
        assert_eq!(kind(&page(&format!("{ok}\n\n  ✻ Churned for 3s\n"))), Some(K::Login), "{ok}");
    }
    // 整頁被登入流程蓋住、沒有輸入框
    assert_eq!(kind("Login reached its time limit · Please run /login\n"), Some(K::Login));
    // 另一個 Claude 程序正在更新登入：暫時的，不是要重新登入
    let transient = "Could not refresh your login because another Claude Code process is refreshing it (or exited mid-refresh) · Try again";
    assert_ne!(kind(&page(transient)), Some(K::Login));
    assert_ne!(kind(&page(&format!("  ⎿  {transient}"))), Some(K::Login));
    // ⎿ 底下的工具輸出（grep 結果、文件）只是引用這句話：不算
    for quoted in [
        "  ⎿  app/src-tauri/src/launch/claude_screen.rs:82:const LOGIN_TIME_LIMIT: &str = \"reached its time limit\";",
        "  ⎿  docs/x.md: 畫面停在 Login reached its time limit 時推播",
    ] {
        assert_ne!(kind(&page(quoted)), Some(K::Login), "{quoted}");
    }
    // 使用者訊息的回顯、收發室轉進來的信內文：句子中間才提到這句，不算
    for echo in [
        "> 畫面停在 Login reached its time limit 時要推播到手機",
        "  #1792：Claude 視窗停在「Login reached its time limit」時推播到本人手機",
    ] {
        assert_ne!(kind(&page(echo)), Some(K::Login), "{echo}");
    }
    // 模型自己的回覆（引用這句話）不算
    assert_ne!(kind(&page("● Login reached its time limit · Please run /login")), Some(K::Login));
    assert_ne!(kind(&page("● 這句是「Failed to authenticate: this login reached its time limit」的意思")), Some(K::Login));
}

/// 一段對話底下接空的輸入框與狀態列
fn above_input(rows: &[&str]) -> String {
    let rule = "─".repeat(40);
    format!("{}\n\n{rule}\n❯ \n{rule}\n  ? for shortcuts\n", rows.join("\n"))
}

const WEEKLY: &str = "  ⎿  You've hit your weekly limit · resets Nov 26, 8pm (Asia/Taipei)";
const WEEKLY_HINT: &str = "     /usage-credits to finish what you're working on.";

#[test]
fn 單號2335_週額度用完_後面接子代理輸出_認得出來_只標狀態() {
    let text = fixture!("claude-limit-weekly-subagents.synthetic").replace("\r\n", "\n");
    let s = classify(&text).expect("要認得週額度用完");
    assert_eq!((s.kind, status_code(s.kind)), (K::UsageLimit, "usage_limit"));
    assert_eq!((s.allow_once, s.deny, s.options.len()), (None, None, 0));
    // 前提：提示離底部超過舊的回看行數，不然這支測不到回看範圍
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let at = lines.iter().position(|l| *l == WEEKLY).unwrap();
    assert!(lines.len() - at > NOTICE_LOOKBACK + 4, "{}", lines.len() - at);
}

#[test]
fn 單號2335_擁有者實機畫面_認得出來_只標狀態() {
    let text = fixture!("claude-limit-weekly.real").replace("\r\n", "\n");
    // 前提：實機畫面的三個形狀都在，不然這支測的不是它
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let at = lines.iter().position(|l| *l == WEEKLY).expect("要有額度那一行");
    assert!(lines[at - 1].starts_with("  ⎿  sent id="), "額度行是工具呼叫底下的第二個 ⎿");
    assert!(lines[at..].iter().any(|l| l.starts_with("✻ Waiting for 1 background agent")));
    assert!(lines[at..].iter().any(|l| l.starts_with("● Agent \"") && l.contains("You've hit your weekly limit · resets")));
    let s = classify(&text).expect("要認得週額度用完");
    assert_eq!((s.kind, status_code(s.kind)), (K::UsageLimit, "usage_limit"));
    assert_eq!((s.allow_once, s.deny, s.options.len()), (None, None, 0));
    // 同一張畫面少掉額度那一行：子代理失敗那行也有同一句字，但不能靠它認
    let without: Vec<&str> = lines.iter().enumerate().filter(|(i, _)| *i != at).map(|(_, l)| *l).collect();
    assert_eq!(kind(&without.join("\n")), None);
}

#[test]
fn 單號2335_各種額度名稱與掛法都認得() {
    for said in [
        "You've hit your limit · resets 5pm (Asia/Taipei)",
        "You've hit your weekly limit · resets Nov 26, 8pm (Asia/Taipei)",
        "You've hit your weekly limit · resets Jan 2, 2027, 8:30pm (Asia/Taipei) · progress saved",
        "You've hit your weekly limit",
        "You've hit your session limit · resets 3pm",
        "You've hit your 5-hour limit · resets 5pm (Asia/Taipei)",
        "You've hit your Opus limit · resets 5pm (Asia/Taipei)",
        "You've hit your Opus 4.1 limit · resets 5pm (Asia/Taipei)",
        "You've hit your Sonnet limit",
        "You've hit your Fable limit",
        "You've hit your usage credit limit",
        "You've hit your monthly spend limit · /usage-credits to raise it",
        "You've hit your daily limit · resets 8:30pm (Asia/Taipei)",
    ] {
        let text = above_input(&["❯ 繼續", &format!("  ⎿  {said}"), WEEKLY_HINT]);
        assert_eq!(kind(&text), Some(K::UsageLimit), "{text}");
    }
    for rows in [
        // ⎿ 後面是不換行空白
        vec!["❯ 繼續", "  ⎿ \u{a0}You've hit your weekly limit · resets 8pm"],
        // 排程工作、工具摘要、前一個工具的結果後面
        vec!["✻ Running scheduled task (Nov 14 3:51pm)", WEEKLY, WEEKLY_HINT],
        vec!["● 我先讀檔。", "", "  Read 1 file", "", WEEKLY, WEEKLY_HINT],
        vec!["● Bash(ls)", "  ⎿  a.txt", "", WEEKLY, WEEKLY_HINT],
        // 掛在背景子代理的結束通知底下
        vec!["● Agent \"查額度\" failed", WEEKLY],
        // 提示就是畫面第一行
        vec![WEEKLY, WEEKLY_HINT],
        // 舊字樣掛在 ● 上
        vec!["● You've hit your limit · resets 3pm (Asia/Taipei)", "  /upgrade to increase your usage limit."],
    ] {
        let text = above_input(&rows);
        assert_eq!(kind(&text), Some(K::UsageLimit), "{text}");
    }
    // 選單選了「停下來等」之後：選單收掉、輸入框回來
    let menu = limit_menu("claude-limit-menu.real.txt");
    let kept: Vec<&str> = menu.lines().take_while(|l| !l.starts_with('─')).collect();
    assert_eq!(kind(&above_input(&kept)), Some(K::UsageLimit), "{kept:?}");
}

#[test]
fn 單號2335_一般句子與別種限制_不算() {
    for said in [
        "You've hit your stride limit",
        "You've hit your stride limit today",
        "You've hit your weekly limits · resets 3pm",
        "You've hit your weekly limit, so we wait",
        "You've hit your limitless potential",
        "You've hit your fast limit · resets in 2h",
        "You've hit your very own weekly limit · resets 3pm",
        "You've hit your src/weekly limit · resets 3pm",
        "You've hit your abcdefghijklmnopqrstuvwxyz limit · resets 3pm",
        "他說 You've hit your weekly limit · resets 3pm",
    ] {
        let text = above_input(&["❯ 繼續", &format!("  ⎿  {said}")]);
        assert_eq!(kind(&text), None, "{text}");
    }
}

#[test]
fn 單號2335_對話或工具輸出引用這句話_不算() {
    // 前提：同一句話照 Claude 自己的掛法是認得的，下面的反例才有意義
    assert_eq!(kind(&above_input(&["❯ 繼續", WEEKLY, WEEKLY_HINT])), Some(K::UsageLimit));
    let said = "You've hit your weekly limit · resets Nov 26, 8pm (Asia/Taipei)";
    let bullet = format!("● {said}");
    let echo = format!("❯ 夥伴畫面寫 {said}");
    let deep = format!("    {}", WEEKLY.trim_start());
    let grep = format!("     fixtures/a.txt:2:{WEEKLY}");
    let cat = format!("   {WEEKLY}");
    let diff = format!("     +{WEEKLY}");
    let cases: Vec<(&str, Vec<&str>)> = vec![
        ("使用者提問裡貼這句話", vec![&echo]),
        ("模型回覆以 ● 開頭引用", vec![&bullet, "", "✻ Baked for 5s · done"]),
        ("回覆裡的程式碼區塊", vec!["● 畫面上是：", "", &deep, "", "✻ Baked for 5s · done"]),
        ("回覆裡引用在最後一行", vec!["● 畫面上是：", "", WEEKLY, WEEKLY_HINT, "", "✻ Baked for 5s · done"]),
        ("回覆中間引用、後面還有內文", vec!["❯ 貼給你看", WEEKLY, "  上面這句是額度用完的意思。"]),
        ("回覆開頭捲出畫面", vec!["  上面那句是：", "", WEEKLY, "", "✻ Baked for 5s · done"]),
        ("工具輸出第一行", vec!["● Bash(cat notes.txt)", WEEKLY, WEEKLY_HINT]),
        ("工具指令折行後的輸出", vec!["● Bash(cd /x &&", "      cat notes.txt)", WEEKLY]),
        ("grep 輸出", vec!["● Bash(grep -rn limit .)", "  ⎿  a.rs:97: const X", &grep]),
        ("git diff 輸出", vec!["● Bash(git diff)", "  ⎿  diff --git a/x b/x", &diff]),
        ("印出樣本檔", vec!["● Bash(cat screen.txt)", "  ⎿  ✻ Running", &cat]),
        ("看這張單的內文", vec!["● Bash(gh issue view 2335)", "  ⎿  畫面上的字：", "     ```", &cat, "     ```"]),
    ];
    for (why, rows) in cases {
        let text = above_input(&rows);
        assert_eq!(kind(&text), None, "{why}\n{text}");
    }
    // 打在輸入框裡還沒送出
    let rule = "─".repeat(40);
    let typing = format!("● 好。\n\n{rule}\n❯ 看這個\n{WEEKLY}\n{rule}\n  ? for shortcuts\n");
    assert_eq!(kind(&typing), None, "{typing}");
}

#[test]
fn 單號2335_提示之後對話又往下走_不算() {
    let after = |rest: &[&str]| {
        let mut rows = vec!["❯ 繼續", WEEKLY, WEEKLY_HINT, ""];
        rows.extend_from_slice(rest);
        above_input(&rows)
    };
    for (why, rest) in [
        ("新的回覆", vec!["● 好，我接著做。"]),
        ("新的工具呼叫", vec!["● Bash(ls)", "  ⎿  a.txt"]),
        ("本人送出新的提問、正在想", vec!["❯ 換好帳號了，繼續", "", "✻ Thinking… (esc to interrupt)"]),
        ("換帳號登入成功", vec!["❯ /login", "  ⎿  Login successful"]),
        ("子代理通知之後有回覆", vec!["● Agent \"查額度\" completed", "", "● 結果整理如下。"]),
    ] {
        let text = after(&rest);
        assert_eq!(kind(&text), None, "{why}\n{text}");
    }
    for (why, rest) in [
        ("只有結束字樣", vec!["✻ Crunched for 0s · done"]),
        ("背景子代理的通知", vec!["● Agent \"查額度\" completed"]),
        ("背景指令的通知", vec!["● Background command \"build\" failed with exit code 1"]),
        ("打了斜線指令", vec!["❯ /usage-credits", "  ⎿  Opening your options…"]),
        ("再送一次又撞到", vec!["❯ 再試", WEEKLY, WEEKLY_HINT]),
    ] {
        let text = after(&rest);
        assert_eq!(kind(&text), Some(K::UsageLimit), "{why}\n{text}");
    }
}

#[test]
fn 單號2335_回看範圍有上限_和登入錯誤並存時看較新的() {
    let mut rows = vec!["❯ 繼續", WEEKLY];
    rows.extend(std::iter::repeat("").take(USAGE_LOOKBACK));
    assert_eq!(kind(&above_input(&rows)), None, "太舊的提示不看");
    let login = "  ⎿  Login expired · Please run /login";
    assert_eq!(kind(&above_input(&["❯ 繼續", WEEKLY, login])), Some(K::Login));
    assert_eq!(kind(&above_input(&["❯ 繼續", login, WEEKLY])), Some(K::UsageLimit));
}

#[test]
fn 模型輸出提到登入或額度_不算() {
    let text = "我查到這句 You've hit your limit，還有 Please run /login 的說明
──────────────
❯ 
──────────────
  ? for shortcuts
";
    assert_eq!(kind(text), None);
}

#[test]
fn 權限文字_只有權限詢問才有_看得到開頭才算完整() {
    let t = permission_text(fixture!("claude-permission-bash")).unwrap();
    assert!(t.complete);
    assert!(t.text.contains("mkdir c1dir") && t.text.contains("Do you want to proceed?") && t.text.contains("4. No"), "{}", t.text);
    assert!(!t.text.contains("Use a shell command"), "提示框外的內容不算：{}", t.text);
    for other in [fixture!("claude-trust-folder"), fixture!("claude-ask-user-question"), fixture!("claude-lookalike-model-text"), fixture!("claude-idle-auto-mode"), fixture!("claude-login-method")] {
        assert_eq!(permission_text(other), None);
    }
    // 提示比畫面長：看不到開頭的實線
    let cut = " rm -rf a\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
    assert!(!permission_text(cut).unwrap().complete);
    let long = format!("──────────────\n{}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n", " x\n".repeat(50));
    assert!(!permission_text(&long).unwrap().complete, "超過行數上限");
}

#[test]
fn 權限文字_清掉控制字元與藏字元() {
    let s = "──────────────\n echo \u{1b}[31m紅\u{202E}反\u{200B}藏\u{7}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
    let t = permission_text(s).unwrap();
    assert!(t.text.contains("echo [31m紅反藏"), "{:?}", t.text);
    assert!(!t.text.chars().any(|c| c.is_control() && c != '\n'), "{:?}", t.text);
}

#[test]
fn 信任提示缺上下文_不算信任資料夾() {
    let s = classify(" ❯ No, exit\n   Yes, I trust this folder\n").unwrap();
    assert_eq!((s.kind, s.allow_once), (K::Attention, None));
}
