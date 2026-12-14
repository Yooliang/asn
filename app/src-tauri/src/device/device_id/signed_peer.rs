use super::{fingerprint, live, valid_sign_pub, verify, KnownPeers, Tofu};
use std::path::Path;

pub(super) fn replaced_line(node: &str, sign_pub: &str) -> String {
    let fp8: String = fingerprint(sign_pub).chars().take(8).collect();
    format!("[ASN] 帶本人證明換了金鑰：{node} {fp8}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Accept {
    Added,
    Kept,
    Replaced,
    Declined,
}

pub fn trust_signed_request(dir: &Path, node: &str, sign_pub: &str, payload: &str, sig: &str, now_ms: u64) -> Result<Accept, String> {
    if !verify(sign_pub, payload.as_bytes(), sig) {
        return Ok(Accept::Declined);
    }
    live::trust_signed(dir, node, "", sign_pub, now_ms)
}

impl KnownPeers {
    pub fn accept_signed(&mut self, node: &str, label: &str, sign_pub: &str, now_ms: u64) -> Accept {
        if !valid_sign_pub(sign_pub) || self.no_auto.iter().any(|n| n == node) {
            return Accept::Declined;
        }
        let before = self.check(node, sign_pub);
        let kept_label = if label.is_empty() { self.peer(node).map(|p| p.name.clone()).unwrap_or_default() } else { label.to_string() };
        if before == Tofu::Changed {
            self.forget(node);
        }
        if self.remember(node, &kept_label, sign_pub, now_ms).is_err() {
            return Accept::Declined;
        }
        self.edit_peer(node, |p| {
            p.signed = true;
            p.confirmed_at.get_or_insert(now_ms);
            p.pick_wrong = 0;
            p.pick_lock_set_ms = None;
            p.pick_lock_until_ms = None;
        });
        match before {
            Tofu::New => Accept::Added,
            Tofu::Same => Accept::Kept,
            Tofu::Changed => Accept::Replaced,
        }
    }

    pub fn with_signed(&self, node: &str, sign_pub: &str, now_ms: u64) -> Option<KnownPeers> {
        let mut trial = self.clone();
        (trial.accept_signed(node, "", sign_pub, now_ms) != Accept::Declined).then_some(trial)
    }

    pub fn forget_by_owner(&mut self, node: &str) -> bool {
        if self.peer(node).is_some_and(|p| p.signed && p.blocked_fp.is_none()) && !self.no_auto.iter().any(|n| n == node) {
            self.no_auto.push(node.to_string());
        }
        self.forget(node)
    }

    pub fn allow_again(&mut self, node: &str) -> bool {
        let before = self.no_auto.len();
        self.no_auto.retain(|n| n != node);
        self.no_auto.len() != before
    }
}
