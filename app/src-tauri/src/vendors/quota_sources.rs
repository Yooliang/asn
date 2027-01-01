use crate::grok_quota::GrokQuota;
use crate::quota_readers::QuotaSource;

pub const SOURCES: [&dyn QuotaSource; 1] = [&GrokQuota];
