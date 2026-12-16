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
        assert!(phone_options(&screen, true).is_empty(), "舊手機不給按鈕");
        let boxed = phone_text(&text).expect("有框的文字");
        assert!(boxed.complete);
        assert!(boxed.text.contains("Switch model?") && boxed.text.contains("1. Yes, switch to Sonnet") && boxed.text.contains("2. No, go back"), "{}", boxed.text);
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
    ] {
        assert_ne!(classify(&text).map(|s| s.kind), Some(K::SwitchModel), "{text}");
    }
}
