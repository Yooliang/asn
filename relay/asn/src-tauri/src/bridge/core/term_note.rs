//! #2479：認完人之後，把「哪個程序、哪段對話是哪位夥伴」交給終端服務認列。
use super::*;
use crate::launch::awaiting::Awaiting;
use crate::launch::term::term_ident::TermSeen;

/// 名單與終端對照表的列都沒變時至少隔這麼久再交一次（終端服務可能晚一步才認得出那一列）
const AGAIN_MS: u64 = 60_000;

pub(in crate::bridge) type TermNoter = Arc<dyn Fn(Vec<TermSeen>) + Send + Sync>;

/// 終端對照表現在的列（值變了＝有列進出或換了狀態）
pub(in crate::bridge) type TermLayout = Arc<dyn Fn() -> u64 + Send + Sync>;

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

/// 正式做法：見 `TermService::table_layout`；沒有終端服務（沒有畫面的建置、測試）是固定值
pub(super) fn layout() -> TermLayout {
    Arc::new(|| {
        #[cfg(all(feature = "gui", not(test)))]
        {
            crate::launch::term::global().map_or(0, |service| service.table_layout())
        }
        #[cfg(not(all(feature = "gui", not(test))))]
        {
            0
        }
    })
}

impl Core {
    /// 名單上看得到程序或對話的夥伴，連同開著、在等本人按確認的視窗（`ids` 是它們的代號，順序同 `awaiting`），
    /// 交給終端服務認列（讀程序表放背景執行緒）
    pub(super) async fn note_terms(&mut self, awaiting: &[Awaiting], ids: &[PartnerId], now: u64) {
        let named = self.roster.iter().filter(|w| w.pid != 0 || w.session_id.is_some());
        let mut seen: Vec<TermSeen> = named.filter_map(|w| Some(TermSeen { pid: w.pid, session: w.session_id.clone(), partner: w.partner_id.clone()?, waiting: false })).collect();
        seen.extend(awaiting.iter().zip(ids).map(|(a, id)| TermSeen { pid: a.root_pid, session: Some(a.partner.session_id.clone()).filter(|s| !s.is_empty()), partner: id.clone(), waiting: true }));
        seen.sort_by_key(|s| (s.pid, s.session.clone()));
        let layout = (self.term_layout)();
        let (last, at, last_layout) = &self.terms_noted;
        if seen.is_empty() || (seen == *last && layout == *last_layout && now.saturating_sub(*at) < AGAIN_MS) {
            return;
        }
        self.terms_noted = (seen.clone(), now, layout);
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

    /// 測試用：換掉問終端對照表有哪些列的做法
    #[cfg(test)]
    pub(in crate::bridge) fn set_term_layout(&mut self, f: TermLayout) {
        self.term_layout = f;
    }
}
