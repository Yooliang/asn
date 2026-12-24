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

// 連不上／逾時不加代號（這幾句會流進命令列、橋的回報、再包一層的句子，代號拆不乾淨）：字樣只寫在這裡，
// 產生與判斷都引用它；畫面端那一份在 ui/lib/notice/plain-errors.mjs，由 test/ui/offline-words-2814.test.mjs 守著兩邊一致
pub const CONNECT_FAILED: &str = "連線失敗";
pub const TIMED_OUT: &str = "逾時";
pub const READ_BROKEN: &str = "讀回應中斷";
/// 終端服務的指令沒有在時間內回來
pub const CMD_TIMED_OUT: &str = "指令逾時";

/// 傳輸層連不上後台：`<動作> 連線失敗：<原因>`
pub fn connect_failed(action: &str, why: &str) -> String {
    format!("{action} {CONNECT_FAILED}：{why}")
}

pub fn is_connect_failed(e: &str) -> bool {
    e.contains(CONNECT_FAILED)
}

/// 只認傳輸層產生的那個格式（重寄安不安全看它）
pub fn is_api_connect_failed(e: &str) -> bool {
    e.contains(&connect_failed("", ""))
}

const CODE_MAX: usize = 80;

fn is_code(c: &str) -> bool {
    let word = |s: &str| s.starts_with(|x: char| x.is_ascii_lowercase()) && s.bytes().all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == b'_');
    c.len() <= CODE_MAX && c.split_once(':').is_some_and(|(domain, name)| word(domain) && word(name))
}

#[cfg(test)]
pub(crate) fn coded(domain: &str, word: &str, params: &[(&str, &str)]) -> String {
    coded_from(crate::i18n::zh_hant, domain, word, params)
}

#[cfg(test)]
fn coded_from(sentence_of: impl Fn(&str, &[(&str, &str)]) -> Option<String>, domain: &str, word: &str, params: &[(&str, &str)]) -> String {
    let code = format!("{domain}:{word}");
    debug_assert!(is_code(&code), "代碼寫法不對：{code}");
    let key = format!("err.{domain}.{word}");
    let sentence = sentence_of(&key, params);
    debug_assert!(sentence.is_some(), "繁中字串表沒有 {key}");
    if sentence.is_none() {
        elog!("[錯誤代碼] 繁中字串表沒有 {key}，只送代碼");
    }
    let given: serde_json::Map<String, serde_json::Value> = params.iter().map(|(slot, value)| (slot.to_string(), (*value).into())).collect();
    let json = if given.is_empty() { String::new() } else { serde_json::Value::Object(given).to_string() };
    format!("[{code}]{json} {}", sentence.unwrap_or_default())
}

fn after_params(rest: &str) -> &str {
    if !rest.starts_with('{') {
        return rest;
    }
    let mut values = serde_json::Deserializer::from_str(rest).into_iter::<serde::de::IgnoredAny>();
    match values.next() {
        Some(Ok(_)) => &rest[values.byte_offset()..],
        _ => rest,
    }
}

pub fn strip_code(e: &str) -> &str {
    match e.trim_start().strip_prefix('[').and_then(|r| r.split_once(']')) {
        Some((c, rest)) if is_code(c) => after_params(rest).trim_start(),
        _ => e,
    }
}

#[cfg(test)]
mod error_code_tests {
    use super::{coded, coded_from, signed_out, strip_code};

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
    fn _6571_照共用案例拿掉代碼與參數() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/err-code.json")).unwrap();
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.iter().any(|c| c["params"].is_object()), "案例檔要有帶參數的案例");
        for c in cases {
            assert_eq!(strip_code(c["input"].as_str().unwrap()), c["text"].as_str().unwrap(), "{}", c["name"]);
        }
        assert_eq!(v["max"], super::CODE_MAX);
    }

    fn made(sentence: &str, domain: &str, word: &str, params: &[(&str, &str)]) -> String {
        coded_from(|_, _| Some(sentence.to_string()), domain, word, params)
    }

    #[test]
    fn _6574_產生的錯誤跟共用案例一字不差_拿掉代碼就是原本那句() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/err-code.json")).unwrap();
        let cases = v["made"].as_array().unwrap();
        assert!(cases.len() >= 6);
        for c in cases {
            let s = |k: &str| c[k].as_str().unwrap();
            let params: Vec<(&str, &str)> = c["params"].as_object().map(|o| o.iter().map(|(slot, value)| (slot.as_str(), value.as_str().unwrap())).collect()).unwrap_or_default();
            let out = made(s("sentence"), s("domain"), s("word"), &params);
            assert_eq!(out, s("output"), "{}", c["name"]);
            assert_eq!(strip_code(&out), s("sentence"), "{}", c["name"]);
        }
    }

    #[test]
    fn _6574_句子照領域與名稱去查_參數一起交給它代入() {
        let out = coded_from(|key, params| Some(format!("{key}／{}", params[0].1)), "launch", "name_taken", &[("name", "小明")]);
        assert_eq!(strip_code(&out), "err.launch.name_taken／小明");
    }

    #[test]
    #[should_panic(expected = "繁中字串表沒有 err.launch.no_such_code")]
    fn _6574_字串表沒有這句就當場失敗_不悄悄送出鍵名() {
        coded("launch", "no_such_code", &[]);
    }

    #[test]
    fn _6574_代碼寫法畫面拆不開的當場失敗() {
        for (domain, word) in [("Launch", "failed"), ("launch", "name-taken"), ("", "failed"), ("launch", ""), ("launch", "a:b"), ("launch", &"n".repeat(74))] {
            assert!(std::panic::catch_unwind(|| made("句子", domain, word, &[])).is_err(), "{domain}:{word}");
        }
    }

    #[test]
    fn 命令列看得到的密碼請求錯誤不帶代號() {
        let shown = |e: String| crate::secret_remote::requester::Failure::Backend(e).to_string();
        assert_eq!(shown(signed_out("無法確認密碼請求")), "尚未登入，無法確認密碼請求");
        assert_eq!(shown("[auth:signed_out]{\"name\":\"甲}乙\"} 尚未登入".into()), "尚未登入");
    }
}
