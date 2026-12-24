use super::*;

#[test]
fn 登入失效時畫面文字各家一句_不含細節_log_文字不變() {
    let a = Failure::Auth;
    assert_eq!(shown(&a, Source::Grok), "Grok 登入已過期，請在這台開一次 Grok 或重新登入");
    assert_eq!(shown(&a, Source::Gemini), "Gemini 登入已過期，請在這台開一次 agy 或重新登入");
    assert_eq!(shown(&a, Source::MiniMax), "MiniMax 登入已過期，請重新輸入 key");
    assert_eq!(shown(&a, Source::ClaudeExtra("工作")), "Claude（工作）登入已過期，請重新登入這個帳號");
    for who in [Source::Grok, Source::Gemini, Source::MiniMax, Source::ClaudeExtra("工作")] {
        let t = shown(&a, who);
        for bad in ["token", "Token", "401", "403", "HTTP", "\\", "/"] {
            assert!(!t.contains(bad), "{t} 不該含 {bad}");
        }
    }
    assert_eq!(a.text(), "登入失效，要重新登入", "log 用的文字不變");
}

fn shown(f: &Failure, who: Source) -> String {
    let coded = f.user_text(who);
    assert!(coded.starts_with("[quota:"), "{coded}");
    crate::err_code::strip_code(&coded).to_string()
}

#[test]
fn 其他原因畫面文字照舊_額外帳號前面帶名字() {
    let o = Failure::Known(Reason::Offline);
    assert_eq!(shown(&o, Source::Grok), "連線失敗");
    assert_eq!(shown(&o, Source::Gemini), "連線失敗");
    assert_eq!(shown(&o, Source::MiniMax), "連線失敗");
    assert_eq!(shown(&o, Source::ClaudeExtra("工作")), "Claude（工作）：連線失敗");
    assert_eq!(o.text(), "連線失敗");
}

#[test]
fn 其他原因含狀態碼或內部細節時畫面換成通用句_log_照舊() {
    for raw in ["HTTP 503", "結束碼不是 0", "缺少額度欄位", "回傳失敗狀態"] {
        let f = Failure::Other(raw.into());
        assert_eq!(shown(&f, Source::Grok), "暫時讀不到額度，稍後會自動重試", "{raw}");
        assert_eq!(shown(&f, Source::ClaudeExtra("工作")), "Claude（工作）：暫時讀不到額度，稍後會自動重試", "{raw}");
        assert_eq!(f.text(), raw, "log 保留原內容");
    }
}
