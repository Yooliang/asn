//! 名單上傳的使用者通知（#2498）：
//! 1. 電腦端不自己過濾名字（全部照傳，讓後台知道有東西被丟、這一輪不做自動離開）；後台回的 `dropped` 由這裡用白話告訴使用者與那個視窗，同一位夥伴同一個名字只講一次；
//!    status／cwd_label 超過後台上限會在上傳前截斷（`roster::roster_body_with_procs`），這裡只記 log；
//! 2. 名單上傳連續失敗超過後台「在線」的判定時間（5 分鐘），也講一次白話，成功後重置。
//! 通知出口與 `note_sync_dups` 相同：bridge.log 一行，桌面版另寫進 ui.log（畫面讀的那份）。
use super::*;

/// 連續上傳失敗多久才告訴使用者；與後台「5 分鐘內回報過才算在線」一致
pub(super) const ROSTER_FAIL_TELL_MS: u64 = 300_000;
/// 畫面上顯示名字的最多字數，超過的截斷加「…」
const NAME_SHOW_CHARS: usize = 20;
/// 後台回的 `dropped` 名字最多這麼多字，超過的被截過
const DROPPED_NAME_MAX: usize = 80;

/// 畫面顯示用的名字：控制字元換成空白、過長截斷（只用來顯示，不影響任何比對）
pub(super) fn show_name(shown: &DisplayName) -> String {
    let clean: String = shown.to_string().chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if clean.chars().count() > NAME_SHOW_CHARS {
        format!("{}…", clean.chars().take(NAME_SHOW_CHARS).collect::<String>())
    } else {
        clean
    }
}

impl Core {
    /// 使用者看得到的一行：bridge.log 一定寫，桌面版另寫 ui.log
    pub(super) fn tell_user(&self, line: &str) {
        self.log.line(line);
        #[cfg(feature = "gui")]
        if let Err(e) = crate::ui_log::append(&self.cfg.work_dir, &[format!("{} info {line}", crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64))]) {
            self.log.line(&format!("ui.log write failed: {e}"));
        }
    }

    /// 後台丟掉的名字：log＋ui.log 一行，另外直接告訴那個視窗本身（`to`；認得出是哪位才講，轉交失敗只留 log、不擋名單上傳）
    fn tell_bad_name(&mut self, shown: &DisplayName, why: &str, to: Option<&PartnerId>) {
        self.log.line(&format!("roster name rejected: len={} shown={:?} ({why})", shown.to_string().chars().count(), show_name(shown)));
        let max = roster::ROSTER_NAME_MAX;
        self.tell_user(&format!("[ASN] 夥伴「{}」的名字太長（超過 {max} 字），手機和別台暫時看不到這位；請在那個視窗用 /rename 改短。改名之後，這台電腦的新視窗才會恢復自動入群。", show_name(shown)));
        // 上面這句 log 與 ui.log 同一句；下面是直接告訴那個視窗
        if to.is_some() {
            self.tell_window(to, &format!("（收發室）你這個視窗的名字太長（超過 {max} 字），手機和別台暫時看不到你；請在這個視窗用 /rename 改短。改名之後，這台電腦的新視窗才會恢復自動入群。（這是系統通知，不用回覆。）"));
        }
    }

    /// status／cwd_label 超過後台上限時上傳會截斷（夥伴照傳）；每個（夥伴, 欄位）只記一次 log（改名不重記），不通知使用者
    pub(super) fn note_roster_clips(&mut self) {
        let mut still = HashSet::new();
        for (w, field) in roster::clipped_fields(&self.roster) {
            let key = (self.key_of(w), field);
            if still.insert(key.clone()) && !self.roster_clip_told.contains(&key) {
                self.log.line(&format!("roster field clipped before upload: {field} of {:?} (backend limit)", show_name(&w.display())));
            }
        }
        self.roster_clip_told = still;
    }

    /// 後台上傳成功的回應若帶頂層 `dropped`（字串陣列＝後台丟掉的名字）：走同一個通知，同一位夥伴同一個名字只講一次；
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
        self.roster_dropped_told.retain(|(_, said)| names.contains(said));
        for name in names {
            // 後台回的是名字：換成名單上的那一位再記；被截過的看哪一列以它開頭。換不到的只照講過的那段內容記
            let row = if name.chars().count() >= DROPPED_NAME_MAX {
                self.roster.iter().find(|w| w.name.starts_with(&name))
            } else {
                self.window(self.partner_at(&name).as_ref())
            };
            let key = row.map(|w| self.key_of(w));
            let to = row.and_then(|w| w.partner_id.clone());
            // 先前認不出是哪位時記過的，認出來之後搬過去，不重講
            let unmapped = self.roster_dropped_told.remove(&(None, name.clone()));
            if self.roster_dropped_told.insert((key, name.clone())) && !unmapped {
                self.tell_bad_name(&DisplayName::new(&name), "dropped by server", to.as_ref());
            }
        }
    }

    /// 名單上傳的結果：連續失敗滿 ROSTER_FAIL_TELL_MS 講一次白話；成功就重置，之後再失敗可再講
    pub(in crate::bridge) fn note_roster_post(&mut self, ok: bool, now: u64) {
        if ok {
            self.roster_fail_since = None;
            self.roster_fail_told = false;
            self.roster_health.set_failing(false); // 恢復了：畫面的橫幅收掉
            return;
        }
        let since = *self.roster_fail_since.get_or_insert(now);
        if now.saturating_sub(since) >= ROSTER_FAIL_TELL_MS {
            self.roster_health.set_failing(true); // 畫面橫幅（#2504）：失敗持續期間一直為真，只講一次的是 log
            if !self.roster_fail_told {
                self.roster_fail_told = true;
                self.tell_user("[ASN] 這台的夥伴名單上傳失敗，手機和別台可能暫時看不到這台的夥伴；ASN 會繼續自動重試。");
            }
        }
    }

    /// 給管理端／畫面共用的名單上傳健康狀態（#2504）
    pub fn roster_health(&self) -> Arc<crate::bridge::roster_health::RosterHealth> {
        self.roster_health.clone()
    }

    /// 畫面按了「重試」：馬上重傳一次名單（同一時間只跑一次，連按由 `request_retry` 擋掉）；做完不管成敗都放開按鈕
    pub(in crate::bridge) async fn roster_retry_tick(&mut self, now: u64) {
        if !self.roster_health.take_retry() {
            return;
        }
        self.log.line("roster retry requested from the screen");
        self.refresh_roster(now).await;
        self.roster_health.finish_retry();
    }
}
