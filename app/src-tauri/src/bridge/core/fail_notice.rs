use super::dup::{ROOM_DUP_CLOSED, ROOM_DUP_GAVE_UP, ROOM_DUP_KIND};
use super::*;
use crate::bridge::engines::acp_policy::upstream_5xx;
use crate::bridge::engines::acp_worker::RECEIVED;

mod plain_why;
pub(super) use plain_why::plain_why;

const MAIL_NOTICE_HEAD: &str = "[收發室] ";
const HELD_NOTICE_HEAD: &str = "（收發室）";
pub(super) const ROOM_NOTICE_HEAD: &str = "（收發室）群組訊息 #";
const ROOM_NOTICE_GAP_MS: u64 = 600_000;
const WORKER_FAIL_WARN_AT: u32 = 3;
const WORKER_FAIL_WARN_EVERY: u32 = 10;
const SPENT: Option<&str> = Some("額度用完了");
const EXTRA: Option<&str> = Some("extra-usage");
const BALANCE: Option<&str> = Some("balance");

pub(in crate::bridge) fn extra_spent() -> String {
    crate::i18n::text("zh-Hant", "quota.extra_spent", &[])
}

pub(in crate::bridge) fn balance_spent() -> String {
    crate::i18n::text("zh-Hant", "quota.balance_spent", &[])
}

fn spent_words(reason: Option<&'static str>) -> Option<String> {
    let say = |r: Option<&str>, text: fn() -> String| (reason == r).then(text);
    say(SPENT, || crate::i18n::text("zh-Hant", "quota.spent", &[]))
        .or_else(|| say(EXTRA, || crate::i18n::text("zh-Hant", "quota.extra_spent_why", &[])))
        .or_else(|| say(BALANCE, || crate::i18n::text("zh-Hant", "quota.balance_spent_why", &[])))
}

pub(super) fn spent_text(why: &str) -> String {
    spent_words(room_fail_reason(why)).unwrap_or_else(|| crate::i18n::text("zh-Hant", "quota.spent", &[]))
}

pub(super) fn quota_spent(why: &str) -> bool {
    spent_words(room_fail_reason(why)).is_some()
}

fn unfinished(why: &str) -> Option<&'static str> {
    why.contains(RECEIVED).then(|| if why.contains("可能做了一半") { "這一輪可能做了一半，先看一下再重新點名。" } else { "需要它處理請重新點名。" })
}

#[cfg(test)]
pub(in crate::bridge) fn room_why(why: &str) -> Option<&'static str> {
    room_fail_reason(why)
}

fn room_fail_reason(why: &str) -> Option<&'static str> {
    let w = why.to_lowercase();
    let has = |k: &str| why.contains(k) || w.contains(k);
    if has("需要登入") || has("登入失效") {
        Some("需要重新登入")
    } else if has(&extra_spent()) {
        EXTRA
    } else if has(&balance_spent()) && !has(RECEIVED) {
        BALANCE
    } else if (has("額度用完了") && !has(RECEIVED)) || Core::is_payment_error(why) {
        SPENT
    } else if has("超過整輪上限") {
        Some("處理超過整輪上限，已中止")
    } else if has("太久沒有動靜") {
        Some("處理太久沒有動靜，已中止")
    } else if has("想做不被允許的事") || has("被政策拒絕") {
        Some("它想寫檔或執行指令，被擋下了")
    } else if has("沒有產出回覆文字") {
        Some("它沒有產出回覆")
    } else if has("中途結束") {
        Some("它的程式中途結束了")
    } else if has("中途被停止") {
        Some("它被停止了")
    } else if has("ASN 中途重開") {
        Some("ASN 中途重開了兩次")
    } else if has("過了一天") {
        Some("過了一天，不再等它")
    } else if has("網路斷線") {
        Some("網路斷線")
    } else if has("沒有在跑") || has("被關閉") || has("被停止") || has("正在關閉") || has("起不來") {
        Some("它沒在跑")
    } else if has("前面還排著") {
        Some("前面排太多信，這則先沒收")
    } else if why == ROOM_DUP_GAVE_UP {
        Some("那台電腦上一直有另一個視窗的名字和它分不出來，等太久了")
    } else if why == ROOM_DUP_CLOSED {
        Some("它的視窗已經關掉")
    } else {
        None
    }
}

/// 工作者實際用的那家（名單上的引擎名，例如 ACP 工作者回報 gemini）→ 群組裡寫的名字；認不得就照原樣，沒有就是「AI 服務」
fn vendor_display(engine: Option<&str>) -> String {
    match engine.map(|e| e.trim().to_lowercase()).as_deref() {
        Some("gemini") | Some("agy") => "Gemini".into(),
        Some("grok") => "Grok".into(),
        Some("claude") => "Claude".into(),
        Some("codex") => "Codex".into(),
        Some("pi") => "pi".into(),
        Some("minimax") => "MiniMax".into(),
        Some("muse") | Some("muse-code") => "Muse".into(),
        Some(e) if !e.is_empty() => engine.unwrap().trim().to_string(),
        _ => "AI 服務".into(),
    }
}

/// 不寫 @：不點名任何人，通知不會指定叫醒誰。逾時只知道沒等到回報，信可能已經到了，說法不能講死。
/// why＝失敗原因（認得的分類會寫出來，#1366）；認不出來就照舊說「沒有轉交」。
/// vendor＝收件工作者實際用的那家（名單上的引擎名）：上游回 5xx 時寫進說明，例如「Gemini 那邊暫時出錯（502）」
fn room_notice_text(seq: u64, shown: &DisplayName, skipped: u32, timed_out: bool, reply_blocked: bool, why: &str, vendor: Option<&str>) -> String {
    let name = shown.to_string().replace('@', "");
    let more = if skipped > 0 { format!("這段時間另有 {skipped} 則情況相同。") } else { String::new() };
    if why == ELEVATED_WHY {
        return format!("{ROOM_NOTICE_HEAD}{seq} 轉交給 {name} 沒有成功：{why}{more}");
    }
    if let Some(spent) = spent_words(room_fail_reason(why)).filter(|_| !reply_blocked && !timed_out) {
        return format!("{ROOM_NOTICE_HEAD}{seq} {name} 的{spent}，這則可能沒做完，先看一下再重新點名。{more}");
    }
    if !reply_blocked && !timed_out {
        if let Some(code) = upstream_5xx(why) {
            let v = vendor_display(vendor);
            return format!("{ROOM_NOTICE_HEAD}{seq} {name} 收到了，但 {v} 那邊暫時出錯（{code}），這一輪沒有處理，請稍後再點名。{more}");
        }
    }
    if let Some(next) = unfinished(why).filter(|_| !reply_blocked && !timed_out) {
        let r = room_fail_reason(why).unwrap_or("這一輪出錯了");
        return format!("{ROOM_NOTICE_HEAD}{seq} {name} {RECEIVED}沒有做完：{r}。{next}{more}");
    }
    let what = if reply_blocked {
        format!("{name} 收到了，但它的回覆被內容過濾擋下，沒有回到群組。")
    } else if timed_out {
        format!("可能沒有轉交給 {name}。")
    } else if let Some(r) = room_fail_reason(why) {
        format!("轉交給 {name} 沒有成功：{r}。")
    } else {
        format!("沒有轉交給 {name}，對方還沒看到。")
    };
    let more = if skipped > 0 { format!("這段時間另有 {skipped} 則情況相同。") } else { String::new() };
    format!("{ROOM_NOTICE_HEAD}{seq} {what}{more}需要對方處理請重新點名，或請對方讀群組。")
}

/// 上游 5xx、收發室排了自動補送時的過渡說明（#1670）：不點名；告訴人不用重新點名，也講清楚會等多久
fn room_retry_wait_text(seq: u64, shown: &DisplayName, code: u16, vendor: Option<&str>) -> String {
    let name = shown.to_string().replace('@', "");
    let v = vendor_display(vendor);
    let when = super::upstream_retry::DELAYED_RETRY_MS.iter().map(|ms| format!("約 {} 分鐘後", ms / 60_000)).collect::<Vec<_>>().join("、");
    format!("{ROOM_NOTICE_HEAD}{seq} {name} 收到了，但 {v} 那邊暫時出錯（{code}），收發室會自動再試（{when}），不用重新點名。")
}

/// 上游恢復後貼在群組的一句話（#1670）：不點名、不放代碼。resent＝剛才沒處理的那則已經重新送給它了
pub(super) fn room_recovered_text(seq: u64, shown: &DisplayName, resent: bool) -> String {
    let name = shown.to_string().replace('@', "");
    let more = if resent { "剛才沒處理的那則已經重新送給它了。" } else { "" };
    format!("{ROOM_NOTICE_HEAD}{seq} {name} 又能處理了。{more}")
}

fn room_delivery_text(seq: u64, shown: &DisplayName, kind: &str, skipped: u32) -> String {
    let name = shown.to_string().replace('@', "");
    if kind == ROOM_DUP_KIND {
        return format!("{ROOM_NOTICE_HEAD}{seq} 先留著，還沒送給 {name}：那台電腦上有另一個視窗的名字和它分不出來。請那台電腦的主人關掉另一個視窗，或把其中一個改名，這則和之後的訊息就會照順序自動送到，不用重新點名。");
    }
    let what = match kind {
        "denied" => format!("可能被 {name} 視窗的使用者拒絕了，沒有送進去。"),
        "refused" => format!("可能沒送進 {name} 視窗：對方目前不接受其他視窗的信。"),
        "expired" => format!("沒有送進 {name} 視窗：確認框太久沒有人按，已經收掉了。需要對方處理請重新點名。"),
        _ => format!("可能卡在 {name} 視窗的確認框，對方還沒看到。需要有人在那台電腦上按確認。"),
    };
    let more = if skipped > 0 { format!("這段時間另有 {skipped} 則情況相同。") } else { String::new() };
    format!("{ROOM_NOTICE_HEAD}{seq} {what}{more}收發室不會重送。")
}

#[cfg(test)]
mod unfinished_tests;
#[cfg(test)]
mod notice_tests {
    use super::*;

    mod key;

    /// 測試用：把一段字當顯示名
    fn dn(text: &str) -> DisplayName {
        DisplayName::new(text)
    }

    #[test]
    fn 群組失敗通知三種說法_沒轉交_可能沒轉交_收到了但回覆被擋下() {
        let a = room_notice_text(5, &dn("@甲"), 0, false, false, "", None);
        assert!(a.contains("沒有轉交給 甲，對方還沒看到") && !a.contains('@'), "{a}");
        assert!(room_notice_text(5, &dn("甲"),0, true, false, "", None).contains("可能沒有轉交給 甲"));
        let c = room_notice_text(5, &dn("甲"),2, false, true, "", None);
        assert!(c.contains("甲 收到了，但它的回覆被內容過濾擋下，沒有回到群組") && !c.contains("對方還沒看到") && !c.contains("沒有轉交"), "{c}");
        assert!(c.contains("另有 2 則情況相同"));
    }

    #[test]
    fn guard_1486_群組失敗通知帶出原因_只寫固定的白話分類_不寫原文() {
        let cases = [
            ("Gemini審查 需要登入：帳號登入失效或還沒登入。請登入 agy", "需要重新登入"),
            ("Gemini審查 處理這封信太久沒有動靜（超過 5 分鐘），已中止這一輪。", "處理太久沒有動靜"),
            ("Gemini審查 處理這封信超過整輪上限（30 分鐘），已中止這一輪。事情太長的話，請拆小一點再寄。", "處理超過整輪上限"),
            ("Gemini審查 想做不被允許的事：寫入檔案（D:/Github/x/asn-gemini-review/a.html）（…）", "它想寫檔或執行指令，被擋下了"),
            ("Gemini審查 沒有產出回覆文字（它想做的事被政策拒絕了：執行指令：dir）", "它想寫檔或執行指令，被擋下了"),
            ("Gemini審查 沒有產出回覆文字", "它沒有產出回覆"),
            ("Gemini審查 目前沒有在跑：…", "它沒在跑"),
            ("前面還排著 3 封信，這封先不收", "前面排太多信"),
        ];
        for (why, want) in cases {
            let t = room_notice_text(7, &dn("Gemini審查"),0, false, false, why, None);
            assert!(t.contains("轉交給 Gemini審查 沒有成功") && t.contains(want), "{why} → {t}");
            assert!(!t.contains("D:/") && !t.contains("dir") && !t.contains("agy"), "不寫原文：{t}");
        }
        // 認不出來的（例如 API 502）照舊的說法，也不寫原文
        let t = room_notice_text(7, &dn("甲"),0, false, false, "這一輪出錯：API error ... code 502", None);
        assert!(t.contains("沒有轉交給 甲，對方還沒看到") && !t.contains("502"), "{t}");
    }

    /// 西川查到的真實寫法（#1366）：前綴固定，後面接上游回的一整頁 HTML
    const REAL_502: &str = "API error (attempt 1): request failed (code 502): HTML response: <!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>…</body></html>";

    #[test]
    fn guard_1602_上游回5xx加HTML錯誤頁_寫成那家暫時出錯_不寫沒有轉交() {
        assert_eq!(upstream_5xx(REAL_502), Some(502));
        assert_eq!(upstream_5xx("API error (attempt 3): request failed (code 503): HTML response"), Some(503));
        assert_eq!(upstream_5xx("API ERROR (attempt 1): request failed (code 500): html Response"), Some(500), "大小寫不影響");
        let t = room_notice_text(9, &dn("Gemini審查"),0, false, false, REAL_502, Some("gemini"));
        assert_eq!(t, "（收發室）群組訊息 #9 Gemini審查 收到了，但 Gemini 那邊暫時出錯（502），這一輪沒有處理，請稍後再點名。");
        assert!(!t.contains("沒有轉交") && !t.contains("對方還沒看到") && !t.contains("DOCTYPE"), "{t}");
        // 廠商照工作者實際的那家；找不到工作者就寫「AI 服務」
        assert!(room_notice_text(9, &dn("審稿"),0, false, false, REAL_502, Some("grok")).contains("但 Grok 那邊暫時出錯（502）"));
        assert!(room_notice_text(9, &dn("審稿"),0, false, false, REAL_502, Some("agy")).contains("但 Gemini 那邊"));
        assert!(room_notice_text(9, &dn("審稿"),0, false, false, REAL_502, None).contains("但 AI 服務 那邊暫時出錯（502）"));
        assert!(room_notice_text(9, &dn("審稿"),2, false, false, REAL_502, Some("gemini")).ends_with("請稍後再點名。這段時間另有 2 則情況相同。"));
    }

    #[test]
    fn 只有5xx加HTML兩個特徵都有才算上游出錯_其他失敗原因照舊顯示() {
        // 只看數字不算：沒有 HTML 錯誤頁、或不是 5xx、或 502 只是內容裡的字
        for why in [
            "API error (attempt 1): request failed (code 502)",
            "API error (attempt 1): request failed (code 404): HTML response",
            "API error (attempt 1): request failed (code 429): HTML response",
            "這一輪出錯：API error ... code 502",
            "回覆裡提到 502 Bad Gateway 和 HTML response",
            "request failed (code 5021): HTML response",
            "request failed (code 50x): HTML response",
        ] {
            assert_eq!(upstream_5xx(why), None, "{why}");
            let t = room_notice_text(7, &dn("甲"),0, false, false, why, Some("gemini"));
            assert!(!t.contains("那邊暫時出錯"), "{why} → {t}");
        }
        // 其他認得的原因照舊顯示；不是 5xx 的 HTML 錯誤頁照舊說「沒有轉交」
        let t = room_notice_text(7, &dn("Gemini審查"),0, false, false, "Gemini審查 需要登入：帳號登入失效或還沒登入", Some("gemini"));
        assert!(t.contains("轉交給 Gemini審查 沒有成功：需要重新登入。"), "{t}");
        let t = room_notice_text(7, &dn("甲"),0, false, false, "API error (attempt 1): request failed (code 404): HTML response", Some("gemini"));
        assert!(t.contains("沒有轉交給 甲，對方還沒看到") && t.contains("需要對方處理請重新點名"), "{t}");
        // 逾時、回覆被擋下的說法優先，不因為原因裡有 5xx 改寫
        assert!(room_notice_text(7, &dn("甲"),0, true, false, REAL_502, Some("gemini")).contains("可能沒有轉交給 甲"));
        assert!(room_notice_text(7, &dn("甲"),0, false, true, REAL_502, Some("gemini")).contains("收到了，但它的回覆被內容過濾擋下"));
    }

    #[test]
    fn 廠商名稱的寫法() {
        assert_eq!(vendor_display(Some("gemini")), "Gemini");
        assert_eq!(vendor_display(Some("Gemini ")), "Gemini");
        assert_eq!(vendor_display(Some("codex")), "Codex");
        assert_eq!(vendor_display(Some("claude")), "Claude");
        assert_eq!(vendor_display(Some("pi")), "pi");
        assert_eq!(vendor_display(Some("minimax")), "MiniMax");
        assert_eq!((vendor_display(Some("muse-code")), vendor_display(Some("muse"))), ("Muse".to_string(), "Muse".to_string()));
        assert_eq!(vendor_display(Some("deepseek")), "deepseek", "認不得的照原樣");
        assert_eq!(vendor_display(Some("")), "AI 服務");
        assert_eq!(vendor_display(None), "AI 服務");
    }

    #[test]
    fn 群組卡住通知三種說法_不點名_都寫可能() {
        for (kind, word) in [("held", "確認框"), ("denied", "拒絕"), ("refused", "不接受")] {
            let t = room_delivery_text(5, &dn("@甲"), kind, 0);
            assert!(t.starts_with(ROOM_NOTICE_HEAD) && t.contains(word) && t.contains("可能") && !t.contains('@'), "{t}");
        }
        assert!(room_delivery_text(5, &dn("甲"), "held", 2).contains("另有 2 則情況相同"));
    }
}

/// 群組通知冷卻的鍵：哪個群組、哪一種通知、哪位收件夥伴（照代號，改名不重新計）
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) struct NoticeKey {
    room: String,
    /// 空字串＝轉交失敗；`retry`＝排了補送；其他＝卡住或被拒的種類
    kind: String,
    to: Option<PartnerId>,
    /// 收件人不在名單上（沒有代號）時寫的收件字串：不同的缺席收件人各自通知、各自冷卻。有代號時留空
    absent: String,
}

impl NoticeKey {
    /// `to`＝名單上認出的那一位；沒有（收件人不在名單上）就改用收件字串 `written` 分開
    pub(super) fn of(room: &str, kind: &str, to: Option<&PartnerId>, written: &str) -> NoticeKey {
        let absent = if to.is_some() { String::new() } else { written.to_string() };
        NoticeKey { room: room.to_string(), kind: kind.to_string(), to: to.cloned(), absent }
    }
}

impl Core {
    pub(super) fn note_if_notice(&mut self, id: &str, body: &str, is_notice: bool) {
        if is_notice || Self::is_notice_body(body) {
            self.bounce_notices.insert(id.into());
        }
    }

    pub(super) fn is_notice_body(body: &str) -> bool {
        body.starts_with(MAIL_NOTICE_HEAD) || body.starts_with(HELD_NOTICE_HEAD)
    }

    pub(super) fn count_forward_fail(&self, kind: &str, id: &str, shown: &DisplayName) {
        self.log.line(&format!("forward-fail kind={kind} id={id} target={shown}"));
    }

    /// worker 回報失敗：這個 worker 累積太多次就留警告，只寫 log，要不要重開由人決定
    pub(super) fn count_worker_fail(&mut self) {
        self.worker_fails += 1;
        let n = self.worker_fails;
        if n == WORKER_FAIL_WARN_AT || (n > WORKER_FAIL_WARN_AT && (n - WORKER_FAIL_WARN_AT) % WORKER_FAIL_WARN_EVERY == 0) {
            self.log.line(&format!("WARN worker-fail-streak count={n}: this mailbox worker keeps failing forwards, consider restarting it"));
        }
    }

    pub(super) async fn room_forward_failed(&mut self, id: &str, kind: &str, timed_out: bool, unsent: bool, why: &str) -> bool {
        let Some(p) = self.idx(id).map(|i| self.pending[i].clone()) else { return true };
        let Some(room) = p.room else { return true };
        self.count_forward_fail(kind, id, &DisplayName::new(&p.target));
        if self.bounce_notices.contains(id) {
            self.log.line(&format!("room failure notice not posted id={id}: the failed message is itself a notice"));
            return true;
        }
        let key = NoticeKey::of(&room.id, "", p.target_id.as_ref(), &p.target);
        let Some(skipped) = self.room_notice_turn(&key) else {
            self.log.line(&format!("room failure notice skipped id={id}: posted recently for {}", p.target));
            return true;
        };
        let vendor = self.worker_vendor(p.target_id.as_ref());
        let text = room_notice_text(room.seq, &DisplayName::new(&p.target), skipped, timed_out, Self::reply_blocked(why), why, vendor.as_deref());
        let Some(posted) = self.post_room_notice_kept(id, (&room, p.target_id.as_ref()), &text, !unsent).await else { return false };
        self.log.line(&format!("room failure notice room={} #{} -> {} posted={posted}", room.id, room.seq, p.target));
        if posted {
            self.room_fail_notices.insert(key, (self.now, 0));
        }
        true
    }

    pub(super) async fn room_retry_wait_notice(&mut self, id: &str, why: &str) {
        let Some(p) = self.idx(id).map(|i| self.pending[i].clone()) else { return };
        let (Some(room), Some(code)) = (p.room, upstream_5xx(why)) else { return };
        let key = NoticeKey::of(&room.id, "retry", p.target_id.as_ref(), &p.target);
        if self.room_notice_turn(&key).is_none() {
            self.log.line(&format!("room retry-wait notice skipped id={id}: posted recently for {}", p.target));
            return;
        }
        let vendor = self.worker_vendor(p.target_id.as_ref());
        let posted = self.post_room(&room, &room_retry_wait_text(room.seq, &DisplayName::new(&p.target), code, vendor.as_deref())).await;
        self.log.line(&format!("room retry-wait notice room={} #{} -> {} posted={posted}", room.id, room.seq, p.target));
        if posted {
            self.room_fail_notices.insert(key, (self.now, 0));
        }
    }

    /// 群組訊息卡在對方視窗或被拒：貼一則說明。每種情況各自冷卻，卡住之後被拒絕還是貼得出來
    pub(super) async fn room_delivery_notice(&mut self, room: &RoomRef, to: Option<&PartnerId>, target: &str, kind: &str) {
        let key = NoticeKey::of(&room.id, kind, to, target);
        let Some(skipped) = self.room_notice_turn(&key) else {
            self.log.line(&format!("room delivery {kind} notice skipped room={} #{}: posted recently for {target}", room.id, room.seq));
            return;
        };
        let posted = self.post_room(&self.room_now(room, to), &room_delivery_text(room.seq, &DisplayName::new(target), kind, skipped)).await;
        self.log.line(&format!("room delivery {kind} notice room={} #{} -> {target} posted={posted}", room.id, room.seq));
        if posted {
            self.room_fail_notices.insert(key, (self.now, 0));
        }
    }

    pub(super) async fn room_held_notice(&mut self, p: &Pending, room: &RoomRef, hold: Hold) {
        let key = NoticeKey::of(&room.id, &format!("{hold:?}"), p.target_id.as_ref(), &p.target);
        if self.room_notice_turn(&key).is_none() {
            self.log.line(&format!("room held notice skipped room={} #{}: posted recently for {}", room.id, room.seq, p.target));
            return;
        }
        let name = p.target.replace('@', "");
        let posted = self.post_room(room, &format!("{ROOM_NOTICE_HEAD}{} 還排著，{name} 還沒開始處理：{}不用重新點名。", room.seq, hold.why())).await;
        self.log.line(&format!("room held notice room={} #{} -> {} posted={posted}", room.id, room.seq, p.target));
        if posted {
            self.room_fail_notices.insert(key, (self.now, 0));
        }
    }

    fn worker_vendor(&self, to: Option<&PartnerId>) -> Option<String> {
        let w = self.window(to).filter(|w| w.engine != "claude")?;
        Some(w.engine_label.clone().filter(|l| !l.trim().is_empty()).unwrap_or_else(|| w.engine.clone()))
    }

    /// 這個群組、這個對象現在能不能貼通知：冷卻中回 None 並記一則；能貼就回冷卻期間略過了幾則
    fn room_notice_turn(&mut self, key: &NoticeKey) -> Option<u32> {
        let now = self.now;
        self.room_fail_notices.retain(|_, (t, _)| now.saturating_sub(*t) < ROOM_NOTICE_GAP_MS * 6);
        match self.room_fail_notices.get_mut(key) {
            Some((t, n)) if now.saturating_sub(*t) < ROOM_NOTICE_GAP_MS => {
                *n += 1;
                None
            }
            Some((_, n)) => Some(*n),
            None => Some(0),
        }
    }
}

impl NoticeKey {
    /// 夥伴代號換號：同一位的冷卻記錄跟著換，不重講、也不漏講
    pub(super) fn rekeyed(&self, from: &PartnerId, to: &PartnerId) -> NoticeKey {
        let mut key = self.clone();
        if key.to.as_ref() == Some(from) {
            key.to = Some(to.clone());
        }
        key
    }
}
