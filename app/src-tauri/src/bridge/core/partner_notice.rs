//! 夥伴資料同步（`partner_sync`）久久失敗的提醒（#2559）。
//! 之前失敗只在第一次記一行 log，之後每輪照試卻不再講；像 #2558 那樣一直壞，log 與畫面都看不出還在壞。
//! - 連續失敗滿 `PARTNER_FAIL_TELL_MS`：再記一次 log（失敗次數、第一次失敗時間、最後的 HTTP 狀態，不含金鑰與名字原文），
//!   同時讓主畫面上方的橫幅出現（走 #2528 同一套機制：`RosterHealth` 旗標＋「重試」）；持續失敗只記這一次，橫幅一直在。
//! - 成功一次：橫幅收掉；之前講過才記一行「已恢復」。
//! - 404（後台不支援）走既有的停用路徑，這裡只把計數清掉，不顯示橫幅。
//! 只在電腦版的橋（手機沒有這條路徑）。
use super::*;

/// 連續失敗多久才提醒（毫秒）。選 30 分鐘：夥伴資料只影響「別台看到的夥伴是不是最新」，不像名單上傳牽涉在線判定（5 分鐘），
/// 部署、換網路、後台重啟這類短暫中斷幾分鐘內就會自己好；拖過 30 分鐘就不是一時的，值得講（與 #2559 的建議一致）
pub(super) const PARTNER_FAIL_TELL_MS: u64 = 1_800_000;

/// 連續失敗的累計（只放記憶體）
#[derive(Default)]
pub struct PartnerFail {
    since: Option<u64>,
    count: u32,
    /// 最後一次失敗的 HTTP 狀態碼；沒有回應（連線失敗）是空字串
    last_status: String,
    told: bool,
}

impl PartnerFail {
    pub(super) fn clock_back(&mut self, now: u64) {
        self.since = self.since.map(|t| t.min(now));
    }
}

/// 錯誤字串（`partner_sync HTTP 500 internal`、`partner_sync 連線失敗：…`）裡的狀態碼；沒有就空字串
fn http_status_of(err: &str) -> String {
    err.split(" HTTP ").nth(1).and_then(|r| r.split_whitespace().next()).filter(|c| c.len() == 3 && c.chars().all(|d| d.is_ascii_digit())).unwrap_or("").to_string()
}

impl Core {
    /// 給管理端／畫面共用的「夥伴資料同步不上」狀態
    pub fn partner_health(&self) -> Arc<crate::bridge::roster_health::PartnerSyncHealth> {
        self.partner_health.clone()
    }

    /// 清掉累計與橫幅（成功、或後台不支援時）；之前已經講過就記一行「已恢復」（`recovered`＝true 才記）
    fn partner_fail_reset(&mut self, recovered: bool) {
        let old = std::mem::take(&mut self.partner_fail);
        self.partner_health.set_failing(false);
        if recovered && old.told {
            self.log.line(&format!("partner_sync recovered after {} failed tries (first failure {})", old.count, crate::quota_core::iso_secs(old.since.unwrap_or(0) as i64)));
        }
    }

    /// 一輪 partner_sync 成功
    pub(super) fn note_partner_ok(&mut self) {
        self.partner_fail_reset(true);
    }

    /// 後台不支援（404）：既有的停用路徑，這裡只清掉累計
    pub(super) fn note_partner_unsupported(&mut self) {
        self.partner_fail_reset(false);
    }

    /// 一輪 partner_sync 失敗（原文已由呼叫端第一次失敗時記過 log）；連續失敗滿門檻才提醒一次
    pub(in crate::bridge) fn note_partner_fail(&mut self, err: &str, now: u64) {
        let f = &mut self.partner_fail;
        let since = *f.since.get_or_insert(now);
        f.count = f.count.saturating_add(1);
        f.last_status = http_status_of(err);
        if now.saturating_sub(since) < PARTNER_FAIL_TELL_MS {
            return;
        }
        self.partner_health.set_failing(true); // 畫面橫幅：失敗持續期間一直為真，只講一次的是 log
        if !self.partner_fail.told {
            self.partner_fail.told = true;
            let f = &self.partner_fail;
            let last = if f.last_status.is_empty() { "no HTTP response".to_string() } else { format!("HTTP {}", f.last_status) };
            self.log.line(&format!("partner_sync still failing: {} tries since {}, last status {last} (will keep trying; screen banner shown)", f.count, crate::quota_core::iso_secs(since as i64)));
        }
    }

    /// 畫面按了「重試」：馬上同步一次（同一時間只跑一次，連按由 `request_retry` 擋掉）；做完不管成敗都放開按鈕
    pub(in crate::bridge) async fn partner_retry_tick(&mut self, now: u64) {
        if !self.partner_health.take_retry() {
            return;
        }
        self.log.line("partner_sync retry requested from the screen");
        let asn = self.cfg.report_asn_window.then(|| self.relay.window_name());
        self.sync_partners(asn.as_deref(), now).await;
        self.partner_health.finish_retry();
    }
}
