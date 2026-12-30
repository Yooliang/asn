//! 壓縮 N 次自動交接（#1852）的巡檢入口：讀這台的設定（開關、次數），交給 PartnerOps 巡檢。邏輯與測試都在 compact.rs／partner_ops/compact.rs。
use super::*;
use std::path::Path;

pub(super) fn patrol_settings(data_dir: Option<&Path>) -> (bool, u32, u32) {
    match data_dir.map(super::super::read_settings) {
        Some(s) => (!s.compact_handoff_off, s.compact_handoff_n, s.compact_handoff_quota_pct),
        None => (true, super::super::compact::N_DEFAULT, super::super::compact::QUOTA_USED_DEFAULT),
    }
}

impl Core {
    pub(super) fn note_compact_handoff(&self) {
        let (on, n, quota) = patrol_settings(self.cfg.data_dir.as_deref());
        self.log.line(&format!("壓縮太多次就自動交接：{}（次數 {n}、總額度 {quota}%）", if on { "開" } else { "關，只寄信提醒" }));
    }

    pub async fn compact_handoff_tick(&mut self) {
        if self.cfg.respond.is_some() || self.cfg.engine_only {
            return;
        }
        let Some(p) = self.partner_ops.clone() else { return };
        let (enabled, n, quota_used_pct) = patrol_settings(self.cfg.data_dir.as_deref());
        p.compact_tick(enabled, n, quota_used_pct).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::compact::{judge, Quota, Why};

    #[test]
    fn 巡檢照設定的門檻判斷_設定九十額度用掉九十五不自動交接() {
        let d = tempfile::tempdir().unwrap();
        let s = super::super::super::read_settings(d.path());
        super::super::super::write_settings(d.path(), crate::bridge::BridgeSettings { compact_handoff_quota_pct: 90, ..s }).unwrap();
        let (enabled, _, quota_used_pct) = patrol_settings(Some(d.path()));
        assert_eq!(quota_used_pct, 90, "巡檢要讀設定裡的門檻，不是永遠用預設 98");
        let used95 = Quota::Known { five: 5.0, week: 50.0 };
        assert_eq!(judge(enabled, &used95, quota_used_pct), Err(Why::Quota { which: "5 小時", pct: 5, limit: 90 }), "門檻 90、額度用掉 95%：不自動交接");
        let (_, _, fallback) = patrol_settings(None);
        assert_eq!(fallback, 98);
        assert!(judge(true, &used95, fallback).is_ok(), "預設 98 時用掉 95% 仍自動交接，兩種門檻判斷不同");
    }
}
