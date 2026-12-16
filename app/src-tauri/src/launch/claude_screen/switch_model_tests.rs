use super::*;
use super::ClaudeScreenKind as K;

const SWITCH: &str = "● 上一段回覆的內容\n──────────────────────────────\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n";

#[test]
fn 切換模型框_一出現就認得_即時提醒與詢問框都走得到() {
    for text in [SWITCH.to_string(), SWITCH.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. No", " ❯ 2. No")] {
        let screen = classify(&text).expect("認得出切換模型框");
        assert_eq!(screen.kind, K::SwitchModel, "{text}");
        assert_eq!(status_code(screen.kind), "switch_model");
        assert!(goes_to_phone(status_code(screen.kind)), "即時進對話與手機詢問框，不等保底提醒");
        assert!(!screen.pickable, "提醒那條路已經會問，不再重複列進認不得選單");
        let pairs: Vec<(u32, OptionKind)> = phone_options_full(&screen).iter().map(|o| (o.n, o.kind)).collect();
        assert_eq!(pairs, vec![(1, OptionKind::Other), (2, OptionKind::Other)]);
        let old = phone_options(&screen, true);
        let old: Vec<(u32, &str)> = old.iter().map(|o| (o.n, o.label.as_str())).collect();
        assert_eq!(old, vec![(1, "Yes, switch to Sonnet"), (2, "No, go back")], "舊版手機入口和完整選項同一組編號與原文");
        assert!(phone_options(&screen, false).is_empty(), "內容不完整時舊版手機也不給按鈕");
        let boxed = phone_text(&text).expect("有框的文字");
        assert!(boxed.complete && !boxed.only_too_long);
        assert_eq!(boxed.bind, "", "模型與選項都在顯示文字裡，雜湊直接綁文字");
        assert!(!boxed.countdown_allowed, "切換模型框沒有倒數句，不套權限框的倒數去除");
        assert_eq!(boxed.steady(), boxed.text);
        assert!(boxed.text.contains("Switch model?") && boxed.text.contains("1. Yes, switch to Sonnet") && boxed.text.contains("2. No, go back"), "{}", boxed.text);
        assert!(boxed.text.contains("Your next response will be slower and use more tokens"), "手機詢問框要看得到成本警告：{}", boxed.text);
        assert!(boxed.text.contains("This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read."), "{}", boxed.text);
        assert!(!boxed.text.contains('❯') && !boxed.text.contains("上一段回覆"), "{}", boxed.text);
    }
}

#[test]
fn 像切換模型框但對不上_不認成切換模型() {
    for text in [
        SWITCH.replace(" Switch model?", "● Switch model?"),
        SWITCH.replace(" Switch model?", " 我問你：Switch model?"),
        SWITCH.replace("2. No, go back", "2. No"),
        SWITCH.replace("1. Yes, switch to Sonnet", "1. Yes"),
        SWITCH.replace("   2. No, go back\n", "   2. No, go back\n   3. Yes, switch to Opus\n"),
        SWITCH.replace(" ❯ 1. Yes", "   1. Yes"),
        SWITCH.replace(" Switch model?\n", "").replace("   2. No, go back\n", "   2. No, go back\n Switch model?\n"),
        SWITCH.replace("\n ❯ 1. Yes", "\n 另一段不相干的說明\n\n ❯ 1. Yes"),
        SWITCH.replace(" ❯ 1. Yes, switch to Sonnet\n   2. No, go back", " ❯ 2. Yes, switch to Sonnet\n   3. No, go back"),
        SWITCH.replace("   2. No, go back", "   3. No, go back"),
        SWITCH.replace(" ❯ 1. Yes, switch to Sonnet\n   2. No, go back", " ❯ 0. Yes, switch to Sonnet\n   1. No, go back"),
    ] {
        assert_ne!(classify(&text).map(|s| s.kind), Some(K::SwitchModel), "{text}");
    }
}

#[test]
fn 切換模型標題直接在選項上方_也認得() {
    let text = "──────────────────────────────\n Switch model?\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n";
    assert_eq!(classify(text).map(|s| s.kind), Some(K::SwitchModel));
}
