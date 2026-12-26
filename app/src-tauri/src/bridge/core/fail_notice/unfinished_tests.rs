use super::*;

const HALF: &str = "這一輪可能做了一半，再寄一次之前先看一下。";

fn room(why: &str, reply_blocked: bool, timed_out: bool) -> String {
    room_notice_text(7, &DisplayName::new("Gemini"), 0, timed_out, reply_blocked, why, None)
}

#[test]
fn 群組_收到了但沒做完_寫原因_做了一半才叫人先看() {
    let look = "這一輪可能做了一半，先看一下再重新點名。";
    for (what, reason, next) in [
        (format!("沒有做完：中途被停止。{HALF}"), "它被停止了", look),
        (format!("沒有做完：網路斷線，{HALF}"), "網路斷線", look),
        (format!("沒有做完：這一輪出錯：boom。{HALF}"), "這一輪出錯了", look),
        ("沒有產出回覆文字".to_string(), "它沒有產出回覆", "需要它處理請重新點名。"),
    ] {
        let why = format!("Gemini {RECEIVED}{what}");
        assert_eq!(room(&why, false, false), format!("（收發室）群組訊息 #7 Gemini 收到了，但沒有做完：{reason}。{next}"));
    }
}

#[test]
fn 群組_回覆被過濾擋下或沒等到回報_照舊的說法() {
    let why = format!("Gemini {RECEIVED}沒有做完：中途被停止。{HALF}");
    assert!(room(&why, true, false).contains("它的回覆被內容過濾擋下，沒有回到群組"));
    assert!(room(&why, false, true).contains("可能沒有轉交給 Gemini"));
}

#[test]
fn 寄件人_做到一半寫收到了_402_也一樣_沒動手的照舊寫失敗() {
    let half = format!("Gemini {RECEIVED}沒有做完：中途被停止。{HALF}");
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &half), format!("[收發室] {half}"));
    let spent = format!("Gemini {RECEIVED}沒有做完：額度用完了（API 402）。{HALF}");
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &spent), format!("[收發室] {spent}"));
    assert_eq!(room(&spent, false, false), "（收發室）群組訊息 #7 Gemini 收到了，但沒有做完：額度用完了。這一輪可能做了一半，先看一下再重新點名。");
    let idle = "Gemini 的額度用完了（API 402）";
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), idle), "[收發室] 轉交給 Gemini 失敗：額度用完了（API 402）");
    assert!(room(idle, false, false).contains("轉交給 Gemini 沒有成功：額度用完了。"));
}
