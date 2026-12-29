const RETRY_MS: u64 = 60_000;

#[derive(Default)]
pub(super) struct Probe {
    pub(super) settled: bool,
    pub(super) retry_at_ms: u64,
    pub(super) failure: Option<String>,
}

impl Probe {
    pub(super) fn not_yet(&self, now: u64) -> bool {
        self.settled || (now < self.retry_at_ms && self.retry_at_ms - now <= RETRY_MS)
    }

    pub(super) fn retry_later(&mut self, now: u64, why: &str) -> bool {
        self.retry_at_ms = now + RETRY_MS;
        self.failure.replace(why.to_string()).as_deref() != Some(why)
    }
}
