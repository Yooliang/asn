const RAW_TAIL: &str = "（錯誤：";
const HEADS: [&str; 5] = ["出錯：", "失敗：", "沒有動手做：", "起不來：", "沒有在跑："];
const NEXT: &str = "。請先看一下它的狀況，再寄一次。";

fn han(c: char) -> bool {
    !c.is_ascii() && c.is_alphabetic()
}

fn raw_len(s: &str) -> usize {
    let end = s.find(|c| han(c) || "。；：（）".contains(c)).unwrap_or(s.len());
    if s[end..].starts_with(han) { 0 } else { end }
}

pub(in crate::bridge::core) fn plain_why(why: &str) -> String {
    if !why.contains(han) {
        return NEXT.into();
    }
    let cut = why.find(RAW_TAIL).and_then(|a| why.rfind('）').filter(|b| *b > a && why[a..*b].contains(|c: char| c.is_ascii_alphanumeric())).map(|b| [&why[..a], &why[b + '）'.len_utf8()..]].concat()));
    let whole = cut.unwrap_or_else(|| why.to_string());
    let (mut out, mut rest) = (String::new(), whole.as_str());
    while let Some(at) = HEADS.iter().filter_map(|h| rest.find(h).map(|i| i + h.len())).min() {
        let n = raw_len(&rest[at..]);
        out.push_str(&rest[..if n == 0 { at } else { at - '：'.len_utf8() }]);
        rest = &rest[at + n..];
    }
    out.push_str(rest);
    let out = out.replace("起不來：起不來", "起不來");
    if out == whole || out.ends_with('。') { out } else { out + NEXT }
}

#[cfg(test)]
mod tests {
    use super::plain_why;

    #[test]
    fn 後面的英文原文不寫出來_中文的部分和做到一半的提醒都留著() {
        for (why, want) in [
            ("No agent named 'T-X' is currently addressable.", "。請先看一下它的狀況，再寄一次。"),
            ("SendMessage 失敗：No agent named 'T-X' is currently addressable.", "SendMessage 失敗。請先看一下它的狀況，再寄一次。"),
            ("Gemini 需要登入：帳號登入失效或還沒登入。請登入 gemini，好了再寄一次。（錯誤：401 Unauthorized (token expired)）", "Gemini 需要登入：帳號登入失效或還沒登入。請登入 gemini，好了再寄一次。"),
            ("Gemini 收到了，但沒有做完：它的程式中途結束了。（錯誤：行程結束了（code=3）：fatal: boom）這一輪可能做了一半，再寄一次之前先看一下。", "Gemini 收到了，但沒有做完：它的程式中途結束了。這一輪可能做了一半，再寄一次之前先看一下。"),
            ("Gemini 收到了，但沒有做完：這一輪出錯：API Error: 400 {\"type\":\"invalid_request\"}。這一輪可能做了一半，再寄一次之前先看一下。", "Gemini 收到了，但沒有做完：這一輪出錯。這一輪可能做了一半，再寄一次之前先看一下。"),
            ("Gemini 收到了，但這一輪出錯，沒有動手做：API error (attempt 1): request failed (code 502): HTML response: <!DOCTYPE html>", "Gemini 收到了，但這一輪出錯，沒有動手做。請先看一下它的狀況，再寄一次。"),
            ("Gemini 工作者起不來：起不來：No such file or directory (os error 2)", "Gemini 工作者起不來。請先看一下它的狀況，再寄一次。"),
            ("Gemini 工作者目前沒有在跑：spawn failed", "Gemini 工作者目前沒有在跑。請先看一下它的狀況，再寄一次。"),
            ("Gemini 收到了，但沒有做完：這一輪出錯：request failed (code 502): HTML response（這一輪可能做了一半）。", "Gemini 收到了，但沒有做完：這一輪出錯（這一輪可能做了一半）。"),
            ("小派 這一輪出錯：Connection error.", "小派 這一輪出錯。請先看一下它的狀況，再寄一次。"),
        ] {
            assert_eq!(plain_why(why), want);
        }
    }

    #[test]
    fn 本來就是中文的原因_一字不改_檔名和指令也留著() {
        for why in [
            "找不到視窗",
            "原因不明",
            "小派 這一輪出錯：模型不認得這個參數",
            "小派 這一輪出錯：API 金鑰過期了",
            "排進 Codex 佇列失敗：佇列滿了",
            "Gemini 收到了，但沒有做完：它的程式中途結束了。（錯誤：暫時開不起新的程式）這一輪可能做了一半，再寄一次之前先看一下。",
            "Codex 視窗「T-乙」已關閉",
            "Gemini 收到了，但沒有做完：想做不被允許的事：寫入檔案（D:/g/readme.md）（資料夾外），已立刻中止；若是寫檔，檔案可能已經被寫入。這一輪可能做了一半，再寄一次之前先看一下。",
            "Gemini 收到了，但沒有產出回覆文字（它想做的事被政策拒絕了：執行指令：git push origin main）",
        ] {
            assert_eq!(plain_why(why), why);
        }
    }
}
