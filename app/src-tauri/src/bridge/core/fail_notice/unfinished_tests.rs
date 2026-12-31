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
fn 寄件人_做到一半寫收到了() {
    let half = format!("Gemini {RECEIVED}沒有做完：中途被停止。{HALF}");
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &half), format!("[收發室] {half}"));
}

#[test]
fn _8277_額度用完_402_被限流_都是同一句_哪一家寫的原因都一樣() {
    for why in [
        "Gemini 的額度用完了（或被限流），請稍後再試。（錯誤：429）".to_string(),
        "Gemini 的額度用完了（或被限流），請稍後再試。（錯誤：API error (attempt 1): request failed (code 503): HTML response）".to_string(),
        "Codex 額度用完了".to_string(),
        "Codex 額度用完了，約 2 小時 5 分後重置".to_string(),
        "Gemini 這一輪出錯：402: Payment Required".to_string(),
        format!("Gemini {RECEIVED}這一輪出錯，沒有動手做：API Error: 402"),
        format!("Gemini {RECEIVED}沒有做完：這一輪出錯：API Error: 402。{HALF}"),
    ] {
        assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &why), "[收發室] Gemini 的額度用完了（或被限流），這封可能沒做完，再寄一次之前先看一下。", "{why}");
        assert_eq!(room(&why, false, false), "（收發室）群組訊息 #7 Gemini 的額度用完了（或被限流），這則可能沒做完，先看一下再重新點名。", "{why}");
        assert!(room(&why, true, false).contains("它的回覆被內容過濾擋下") && room(&why, false, true).contains("可能沒有轉交給 Gemini"), "{why}");
    }
    let more = room_notice_text(7, &DisplayName::new("@Gemini"), 2, false, false, "Codex 額度用完了", None);
    assert_eq!(more, "（收發室）群組訊息 #7 Gemini 的額度用完了（或被限流），這則可能沒做完，先看一下再重新點名。這段時間另有 2 則情況相同。");
}

#[test]
fn _1917_加購用量用完_私信和群組都講要加購_不叫人等() {
    let why = format!("小派 的{}。", extra_spent());
    let says = "Gemini 的加購用量用完了（Claude 經 pi 扣的是加購用量，不是方案額度，要到 Claude 網站的用量設定加購才能繼續），這";
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &why), format!("[收發室] {says}封可能沒做完，再寄一次之前先看一下。"));
    assert_eq!(room(&why, false, false), format!("（收發室）群組訊息 #7 {says}則可能沒做完，先看一下再重新點名。"));
}

#[test]
fn _9225_餘額用完_私信和群組都講要加值_信裡或檔名提到餘額用完不算() {
    let why = format!("小派 的{}。", balance_spent());
    let says = "Gemini 的餘額用完了（要到它那一家的網站加值才能繼續），這";
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &why), format!("[收發室] {says}封可能沒做完，再寄一次之前先看一下。"));
    assert_eq!(room(&why, false, false), format!("（收發室）群組訊息 #7 {says}則可能沒做完，先看一下再重新點名。"));
    let wrote = format!("Gemini {RECEIVED}沒有做完：想做不被允許的事：寫入檔案（/g/餘額用完了.md）（資料夾外），已立刻中止；若是寫檔，檔案可能已經被寫入。{HALF}");
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &wrote), format!("[收發室] {wrote}"));
}

#[test]
fn _8277_登入失效和別的錯誤照舊_原因裡剛好有額度用完的字也不算() {
    let auth = "Gemini 需要登入：帳號登入失效或還沒登入。請登入 agy，好了再寄一次。";
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), auth), format!("[收發室] 轉交給 Gemini 失敗：{auth}"));
    assert!(room(auth, false, false).contains("轉交給 Gemini 沒有成功：需要重新登入。"));
    let wrote = format!("Gemini {RECEIVED}沒有做完：想做不被允許的事：寫入檔案（/g/額度用完了怎麼辦.md）（資料夾外），已立刻中止；若是寫檔，檔案可能已經被寫入。{HALF}");
    assert_eq!(Core::fail_notice_text(&DisplayName::new("Gemini"), &wrote), format!("[收發室] {wrote}"));
    assert!(room(&wrote, false, false).contains("Gemini 收到了，但沒有做完：它想寫檔或執行指令，被擋下了。"));
    assert!(Core::fail_notice_text(&DisplayName::new("Gemini"), "找不到視窗").starts_with("[收發室] 轉交給 Gemini 失敗：找不到視窗"));
}
