use crate::agy_quota::AGY_QUOTA;
use crate::claude_extra::ClaudeExtraQuota;
use crate::grok_quota::GrokQuota;
use crate::minimax_quota::MiniMaxQuota;
use crate::quota_readers::QuotaSource;

pub const SOURCES: [&dyn QuotaSource; 4] = [&GrokQuota, &ClaudeExtraQuota, &MiniMaxQuota, &AGY_QUOTA];
