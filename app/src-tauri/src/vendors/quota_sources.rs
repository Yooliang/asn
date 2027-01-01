use crate::agy_quota::AGY_QUOTA;
use crate::grok_quota::GrokQuota;
use crate::minimax_quota::MiniMaxQuota;
use crate::quota_readers::QuotaSource;

pub const SOURCES: [&dyn QuotaSource; 3] = [&GrokQuota, &MiniMaxQuota, &AGY_QUOTA];
