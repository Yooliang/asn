//! #2479：認完人之後，把「哪個程序、哪段對話是哪位夥伴」交給終端服務認列。
use super::*;
use crate::launch::awaiting::Awaiting;
use crate::launch::term::term_ident::TermSeen;
use crate::partner::id::SessionId;

const AGAIN_MS: u64 = 60_000;

pub(in crate::bridge) type TermNoter = Arc<dyn Fn(Vec<TermSeen>) + Send + Sync>;

/// 終端對照表現在的列（值變了＝有列進出或換了狀態）
pub(in crate::bridge) type TermLayout = Arc<dyn Fn() -> u64 + Send + Sync>;

/// 正式做法：問全域終端服務；沒有內建終端的建置沒有終端服務，測試不碰這台電腦的程序
pub(super) fn real() -> TermNoter {
    Arc::new(|seen| {
        #[cfg(all(term_host, not(test)))]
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
        #[cfg(not(all(term_host, not(test))))]
        let _ = seen;
    })
}

/// 正式做法：見 `TermService::table_layout`；沒有終端服務（沒有內建終端的建置、測試）是固定值
pub(super) fn layout() -> TermLayout {
    Arc::new(|| {
        #[cfg(all(term_host, not(test)))]
        {
            crate::launch::term::global().map_or(0, |service| service.table_layout())
        }
        #[cfg(not(all(term_host, not(test))))]
        {
            0
        }
    })
}

pub(in crate::bridge) type Moved = (SessionId, SessionId);

fn talks_before(moved: &[Moved], session: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut now = session.map(str::to_string);
    while let Some(id) = now {
        now = moved.iter().rev().find(|(_, to)| to.to_string() == id).map(|(from, _)| from.to_string()).filter(|from| !out.contains(from));
        out.extend(now.clone());
    }
    out
}

impl Core {
    pub(super) async fn note_terms(&mut self, awaiting: &[Awaiting], ids: &[PartnerId], now: u64) {
        let named = self.roster.iter().filter(|w| w.pid != 0 || w.session_id.is_some());
        let mut seen: Vec<TermSeen> = named.filter_map(|w| Some(TermSeen { pid: w.pid, session: w.session_id.clone(), partner: w.partner_id.clone()?, waiting: false, before: talks_before(&self.talks_moved, w.session_id.as_deref()) })).collect();
        seen.extend(awaiting.iter().zip(ids).map(|(a, id)| TermSeen { pid: a.root_pid, session: Some(a.partner.session_id.clone()).filter(|s| !s.is_empty()), partner: id.clone(), waiting: true, before: Vec::new() }));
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
