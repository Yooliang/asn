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
        let targets = usage_targets(&self.reportable_windows());
        if targets.is_empty() {
            return;
        }
        crate::bridge::usage_totals::tick(dir, targets, now);
    }

    /// 送名單時要帶的用量列（只留名單上的視窗）
    pub(super) fn usage_report_rows(&self, now: u64) -> Vec<serde_json::Value> {
        let live: std::collections::HashSet<String> = usage_targets(&self.reportable_windows()).into_iter().map(|t| t.1).collect();
        crate::bridge::usage_totals::published_rows(now).into_iter().filter(|r| live.contains(&r.session_id)).filter_map(|r| serde_json::to_value(r).ok()).collect()
    }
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

    fn win(name: &str, sid: Option<&str>, pid: Option<&str>) -> roster::Window {
        let mut w = roster::Window::claude(name, None, "/x", 1, 0, sid.map(str::to_string));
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
}
