//! 名單上傳的使用者通知（#2498）：
//! 1. 名字不合 ASN 命名規則的視窗不上傳（過濾在 `roster::roster_body_with_procs`），這裡負責用白話告訴使用者，同名只講一次；
//! 2. 名單上傳連續失敗超過後台「在線」的判定時間（3 分鐘），也講一次白話，成功後重置。
//! 通知出口與 `note_sync_dups` 相同：bridge.log 一行，桌面版另寫進 ui.log（畫面讀的那份）。
use super::*;

/// 連續上傳失敗多久才告訴使用者；與後台「3 分鐘內回報過才算在線」一致
pub(super) const ROSTER_FAIL_TELL_MS: u64 = 180_000;
/// 畫面上顯示名字的最多字數，超過的截斷加「…」
const NAME_SHOW_CHARS: usize = 20;

/// 畫面顯示用的名字：控制字元換成空白、過長截斷（只用來顯示，不影響任何比對）
pub(super) fn show_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if clean.chars().count() > NAME_SHOW_CHARS {
        format!("{}…", clean.chars().take(NAME_SHOW_CHARS).collect::<String>())
    } else {
        clean
    }
}

impl Core {
    /// 使用者看得到的一行：bridge.log 一定寫，桌面版另寫 ui.log
    fn tell_user(&self, line: &str) {
        self.log.line(line);
        #[cfg(feature = "gui")]
        {
            let _ = crate::ui_log::append(&self.cfg.work_dir, &[format!("{} info {line}", crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64))]);
        }
    }

    /// 這一輪名單裡名字不合規則、因此不上傳的視窗：同名只講一次；名字改好（不在名單了）之後再壞才會再講
    pub(super) fn note_roster_names(&mut self) {
        let bad = roster::rejected_names(&self.roster);
        self.roster_bad_told.retain(|n| bad.contains(n));
        for name in bad {
            if self.roster_bad_told.insert(name.clone()) {
                self.tell_bad_name(&name, "not uploaded");
            }
        }
    }

    /// 名字不合規則：log＋ui.log 一行，另外直接告訴那個視窗本身（找得到才講；轉交失敗只留 log、不擋名單上傳）。
    /// 後台丟掉的名字最多 80 字（被截過），所以 80 字的也接受「視窗名以它開頭」
    fn tell_bad_name(&mut self, name: &str, why: &str) {
        self.log.line(&format!("roster name rejected: len={} shown={:?} ({why})", name.chars().count(), show_name(name)));
        let rule = "只用中文字、英文字母、數字和連字號，最多 40 字，第一個字不能是連字號";
        self.tell_user(&format!("[ASN] 夥伴「{}」的名字不合 ASN 的命名規則（{rule}），手機和別台暫時看不到這位；請在那個視窗用 /rename 改名。改名之後，這台電腦的新視窗才會恢復自動入群。", show_name(name)));
        let truncated = name.chars().count() >= 80;
        let target = self.roster.iter().find(|w| w.name == name || (truncated && w.name.starts_with(name))).map(|w| w.name.clone());
        if let Some(w) = target {
            self.tell_window(&w, &format!("（收發室）你這個視窗的名字不合 ASN 的命名規則（{rule}），手機和別台暫時看不到你；請在這個視窗用 /rename 改名。改名之後，這台電腦的新視窗才會恢復自動入群。（這是系統通知，不用回覆。）"));
        }
    }

    /// 後台上傳成功的回應若帶頂層 `dropped`（字串陣列＝後台丟掉的名字）：走同一個通知，同名只講一次；
    /// 沒有這個鍵、或格式不對（不是字串陣列）就略過，不出錯。回應裡不再列出的名字之後再被丟可再講
    pub(super) fn note_roster_dropped(&mut self, resp: &Value) {
        let names: Vec<String> = match resp.get("dropped").and_then(Value::as_array) {
            // 元素是字串就用它；是物件且有字串 name 就用 name；其他略過
            Some(a) => a
                .iter()
                .filter_map(|e| e.as_str().or_else(|| e.get("name").and_then(Value::as_str)))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect(),
            None => Vec::new(),
        };
        self.roster_dropped_told.retain(|n| names.contains(n));
        for name in names {
            // 本機已經講過的（不合規則、沒上傳）不重複講
            if self.roster_bad_told.contains(&name) {
                continue;
            }
            if self.roster_dropped_told.insert(name.clone()) {
                self.tell_bad_name(&name, "dropped by server");
            }
        }
    }

    /// 名單上傳的結果：連續失敗滿 ROSTER_FAIL_TELL_MS 講一次白話；成功就重置，之後再失敗可再講
    pub(super) fn note_roster_post(&mut self, ok: bool, now: u64) {
        if ok {
            self.roster_fail_since = None;
            self.roster_fail_told = false;
            return;
        }
        let since = *self.roster_fail_since.get_or_insert(now);
        if !self.roster_fail_told && now.saturating_sub(since) >= ROSTER_FAIL_TELL_MS {
            self.roster_fail_told = true;
            self.tell_user("[ASN] 這台的夥伴名單上傳失敗，手機和別台可能暫時看不到這台的夥伴；ASN 會繼續自動重試。");
        }
    }
}
