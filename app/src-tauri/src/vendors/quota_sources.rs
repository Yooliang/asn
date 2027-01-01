use crate::grok_quota::GrokQuota;
use crate::minimax_quota::MiniMaxQuota;
use crate::quota_readers::QuotaSource;

pub const SOURCES: [&dyn QuotaSource; 2] = [&GrokQuota, &MiniMaxQuota];
