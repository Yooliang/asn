//! 給畫面分流用的錯誤代號（#2814）。有視窗與無視窗版都用得到

/// 要本人登入卻沒登入。開頭的代號由畫面的 invoke 出口（ui/lib/core/tauri.mjs）拆到 err.code，畫面只認代號、不比對中文（#2814）。
/// 「尚未登入」的錯誤一律由這支產生；`doing`＝接在後面的那半句，沒有就給空字串
pub fn signed_out(doing: &str) -> String {
    let sep = if doing.is_empty() { "" } else { "，" };
    format!("[auth:signed_out] 尚未登入{sep}{doing}")
}

/// 語音辨識的引擎或模型還沒下載。畫面認代號顯示下載提示
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub fn stt_missing() -> String {
    "[stt:not_downloaded] 還沒下載語音辨識".into()
}

/// 拿掉開頭的 `[前綴:名稱]`。不經 invoke 出口、直接給人看的路徑（命令列等）要先過這支
pub fn strip_code(e: &str) -> &str {
    let code = |c: &str| c.split_once(':').is_some_and(|(a, b)| [a, b].iter().all(|s| !s.is_empty() && s.bytes().all(|x| x.is_ascii_lowercase() || x == b'_')));
    match e.strip_prefix('[').and_then(|r| r.split_once(']')) {
        Some((c, rest)) if code(c) => rest.trim_start(),
        _ => e,
    }
}

#[cfg(test)]
mod error_code_tests {
    use super::{signed_out, strip_code};

    #[test]
    fn 尚未登入帶代號_拿掉後是原本那句() {
        assert_eq!(signed_out(""), "[auth:signed_out] 尚未登入");
        assert_eq!(signed_out("無法使用群組"), "[auth:signed_out] 尚未登入，無法使用群組");
        assert_eq!(strip_code(&signed_out("無法使用群組")), "尚未登入，無法使用群組");
        assert_eq!(strip_code("[settings:write] 寫不進去"), "寫不進去");
        assert_eq!(strip_code("[ASN 通知] 不是代號"), "[ASN 通知] 不是代號");
        assert_eq!(strip_code("一般錯誤"), "一般錯誤");
    }

    #[test]
    fn 命令列看得到的密碼請求錯誤不帶代號() {
        let shown = crate::secret_remote::requester::Failure::Backend(signed_out("無法確認密碼請求")).to_string();
        assert_eq!(shown, "尚未登入，無法確認密碼請求");
    }
}
