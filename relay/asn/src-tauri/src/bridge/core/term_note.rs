//! #2479：認完人之後，把「哪個程序是哪位夥伴」交給終端服務記到終端對照表的列上。
use super::*;

/// 名單沒變時至少隔這麼久再交一次（終端服務可能晚一步才登記到那一列）
const AGAIN_MS: u64 = 60_000;

pub(super) type TermNoter = Arc<dyn Fn(Vec<(u32, PartnerId)>) + Send + Sync>;

/// 正式做法：問全域終端服務；沒有畫面的建置沒有終端服務，測試不碰這台電腦的程序
pub(super) fn real() -> TermNoter {
    Arc::new(|seen| {
        #[cfg(all(feature = "gui", not(test)))]
        {
            let Some(service) = crate::launch::term::global() else { return };
            #[cfg(windows)]
            let os = crate::launch::switch::RealOs;
            #[cfg(not(windows))]
            let os = crate::launch::term::term_ident::ProcOs::new();
            if let Err(e) = service.note_partners(&os, &seen) {
                elog!("[ASN] 終端對照表記夥伴代號失敗：{e}");
            }
        }
        #[cfg(not(all(feature = "gui", not(test))))]
        let _ = seen;
    })
}

impl Core {
    /// 名單上的 Claude 視窗交給終端服務認列（讀程序表放背景執行緒）
    pub(super) async fn note_terms(&mut self, now: u64) {
        let claude = self.roster.iter().filter(|w| w.engine == "claude" && w.pid != 0);
        let mut seen: Vec<(u32, PartnerId)> = claude.filter_map(|w| Some((w.pid, w.partner_id.clone()?))).collect();
        seen.sort_by_key(|(pid, _)| *pid);
        if seen.is_empty() || (seen == self.terms_noted.0 && now.saturating_sub(self.terms_noted.1) < AGAIN_MS) {
            return;
        }
        self.terms_noted = (seen.clone(), now);
        let noter = self.term_noter.clone();
        if let Err(e) = tokio::task::spawn_blocking(move || noter(seen)).await {
            self.log.line(&format!("terminal table partner note failed: {e}"));
        }
    }

    /// 測試用：換掉交給終端服務的做法
    #[cfg(test)]
    pub(in crate::bridge) fn set_term_noter(&mut self, f: TermNoter) {
        self.term_noter = f;
    }
}
