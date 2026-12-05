//! 夥伴累積 token（#2708）的橋巡檢：每個 tick 叫一次，到點才在背景對每個有代號的 Claude 視窗接著讀對話記錄、存帳。
//! 算法、存檔與間隔都在 `usage_totals.rs`；這裡只挑出要巡檢的視窗。用量不進名單指紋。
use super::*;

impl Core {
    pub(super) fn usage_tick(&self, now: u64) {
        // 自動回信模式的橋沒有夥伴視窗要管
        if self.cfg.respond.is_some() {
            return;
        }
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        // 名單上一個視窗都沒有也要呼叫：最後一個視窗關掉後，記錄與掃描器快取要靠這一輪清掉
        crate::bridge::usage_totals::tick(dir, usage_targets(&self.reportable_windows()), now);
    }

    /// 送名單時要帶的用量列（只留名單上的視窗）。節流：巡檢換了新一輪、或距上次帶出已 55 秒以上才帶，
    /// 其他時候回空（夥伴同步就不多這個欄位，後台沿用上次的值）。
    /// 壓縮次數還不知道的視窗先不帶：後台收的是數字，不能拿 0 充數；巡檢數過一輪後就會帶
    pub(super) fn usage_report_rows(&mut self, now: u64) -> Vec<serde_json::Value> {
        let generation = crate::bridge::usage_totals::published_gen();
        if !usage_send_due(generation, self.usage_sent_gen, now, self.usage_sent_at) {
            return Vec::new();
        }
        self.usage_sent_gen = generation;
        self.usage_sent_at = now;
        let live: Vec<String> = usage_targets(&self.reportable_windows()).into_iter().map(|t| t.1).collect();
        crate::bridge::usage_totals::published_rows(now).into_iter().filter(|r| r.compact.is_some() && live.iter().any(|s| *s == r.session_id)).filter_map(|r| serde_json::to_value(r).ok()).collect()
    }
}

/// 距上次帶出多久就再帶一次（毫秒）：比巡檢間隔（30 秒）稍短，後台的「資料太舊」判斷不會被節流拉長
pub(crate) const USAGE_SEND_EVERY_MS: u64 = 55_000;

/// 這次夥伴同步要不要帶用量：巡檢有新一輪（版本不同）、或距上次帶出已滿間隔
pub(crate) fn usage_send_due(generation: u64, sent_generation: u64, now: u64, sent_at: u64) -> bool {
    generation != sent_generation || now.saturating_sub(sent_at) >= USAGE_SEND_EVERY_MS
}

/// 要巡檢的視窗：Claude 視窗、有代號、對話編號格式對；壓縮次數取橋現有的計數
pub(crate) fn usage_targets(windows: &[roster::Window]) -> Vec<crate::bridge::usage_totals::Target> {
    windows
        .iter()
        .filter(|w| w.engine == "claude")
        .filter_map(|w| {
            let sid = w.session_id.clone().filter(|s| roster::valid_sid(s))?;
            Some((w.partner_id.clone()?, sid.clone(), crate::bridge::compact::count_of(&sid)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(title: &str, sid: Option<&str>, pid: Option<&str>) -> roster::Window {
        let mut w = roster::Window::claude(title, None, "/x", 1, 0, sid.map(str::to_string));
        w.partner_id = pid.map(|p| p.parse().unwrap());
        w
    }

    #[test]
    fn 只巡檢有代號且對話編號合格的_claude_視窗() {
        let ok = "p_0123456789abcdef0123";
        let mut codex = win("丙", Some("sess-cccc"), Some(ok));
        codex.engine = "codex".into();
        let ws = vec![win("甲", Some("sess-aaaa"), Some(ok)), win("沒代號", Some("sess-bbbb"), None), win("沒對話", None, Some(ok)), win("壞編號", Some("a/b"), Some(ok)), codex];
        let t = usage_targets(&ws);
        assert_eq!(t.len(), 1);
        assert_eq!((t[0].0.to_string().as_str(), t[0].1.as_str()), (ok, "sess-aaaa"));
    }

    #[test]
    fn 節流_新一輪或滿_55_秒才帶() {
        assert!(!usage_send_due(5, 5, 10_000, 0), "同一輪、不到 55 秒：不帶");
        assert!(usage_send_due(6, 5, 10_000, 0), "巡檢換新一輪：帶");
        assert!(usage_send_due(5, 5, USAGE_SEND_EVERY_MS, 0), "滿 55 秒：帶");
        assert!(!usage_send_due(5, 5, USAGE_SEND_EVERY_MS - 1, 0));
    }

    #[test]
    fn 壓縮次數橋還沒數過就是_none_不是_0() {
        let ok = "p_0123456789abcdef0123";
        let t = usage_targets(&[win("甲", Some("sess-never-counted"), Some(ok))]);
        assert_eq!(t[0].2, None);
    }

    fn src_of_usage_tick() -> String {
        let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/core/usage_tick.rs")).replace("'+BS+'r'+BS+'n", "'+BS+'n");
        src.split("pub(super) fn usage_report_rows").next().unwrap().to_string()
    }

    /// 接線釘住（行為測試看不到整行被拿掉）：橋每個 tick 要呼叫用量巡檢；巡檢本體要真的排背景工作並公布結果
    #[test]
    fn 守門_tick_接線與巡檢本體() {
        let tick = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/core/tick_ops.rs")).replace("\r\n", "\n");
        assert!(tick.contains("self.usage_tick(now);") && !tick.contains("// self.usage_tick"), "tick 要呼叫 usage_tick");
        let totals = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/usage_totals.rs")).replace("\r\n", "\n");
        let body = totals.split("pub fn tick(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(!src_of_usage_tick().contains("targets.is_empty()"), "名單空了也要呼叫 tick，讓最後一個視窗的記錄與快取被清掉");
        for need in ["spawn_round(", "refresh_all(", "*p = (now_ms, p.1 + 1, rows);", "LAST_MS.store(now_ms"] {
            assert!(body.contains(need), "usage_totals::tick 少了 {need}");
        }
    }
}
