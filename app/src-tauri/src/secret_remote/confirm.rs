use super::crypto::{fingerprint, seal, MAX_SECRET};
use super::wire::{self, Backend, PendingReq};
#[cfg(desktop)]
use crate::askpass::server::{ConfirmKind, ConfirmRequest, Confirmer, Verdict};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

pub const REMOTE_ID_BASE: u64 = 1 << 40;

pub const DIALOG_MAX: Duration = Duration::from_secs(120);

pub const AGAIN_AFTER_UNSENT: Duration = Duration::from_secs(10);
pub const AGAIN_AFTER_AWAY: Duration = Duration::from_secs(30);

enum Step {
    Settled,
    Again { at: Instant, until: Instant, unsent: bool },
}

pub struct Seen {
    steps: Mutex<HashMap<String, Step>>,
    next: AtomicU64,
    after_unsent: Duration,
    after_away: Duration,
}

impl Default for Seen {
    fn default() -> Self {
        Seen::with_gaps(AGAIN_AFTER_UNSENT, AGAIN_AFTER_AWAY)
    }
}

impl Seen {
    pub fn with_gaps(after_unsent: Duration, after_away: Duration) -> Seen {
        Seen { steps: Mutex::default(), next: AtomicU64::default(), after_unsent, after_away }
    }
    fn take_due(&self, id: &str) -> Option<bool> {
        let mut steps = self.steps.lock().unwrap();
        let unsent = match steps.get(id) {
            None => false,
            Some(Step::Again { at, unsent, .. }) if *at <= Instant::now() => *unsent,
            Some(_) => return None,
        };
        steps.insert(id.to_string(), Step::Settled);
        Some(unsent)
    }
    fn ask_again(&self, id: &str, until: Instant, unsent: bool) {
        let at = Instant::now() + if unsent { self.after_unsent } else { self.after_away };
        if at + self.after_unsent <= until {
            self.steps.lock().unwrap().insert(id.to_string(), Step::Again { at, until, unsent });
        }
    }
    pub async fn until_again(&self) {
        let now = Instant::now();
        let wait = self
            .steps
            .lock()
            .unwrap()
            .values()
            .filter_map(|s| match s {
                Step::Again { at, until, .. } if *until > now => Some(at.saturating_duration_since(now)),
                _ => None,
            })
            .min();
        match wait {
            Some(w) => tokio::time::sleep(w.max(self.after_unsent)).await,
            None => std::future::pending().await,
        }
    }
    fn retain_only(&self, live: &[PendingReq]) {
        self.steps.lock().unwrap().retain(|i, _| live.iter().any(|r| &r.id == i));
    }
    fn dialog_id(&self) -> u64 {
        REMOTE_ID_BASE | self.next.fetch_add(1, Ordering::SeqCst)
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Round {
    pub none: bool,
    pub shown: usize,
    pub sent: usize,
    pub gone: usize,
    pub denied: usize,
    pub failed: usize,
}

/// 把一筆請求的答案送回後台（加密在這裡做）。`secret` 為 None＝拒絕。回傳錯誤字串不含密碼或密文
pub async fn answer(be: &dyn Backend, token: Option<&str>, req: &PendingReq, secret: Option<&[u8]>) -> Result<(), String> {
    let cipher = match secret {
        Some(s) => Some(seal(&req.id, &req.pub_b64, s).map_err(|e| e.to_string())?),
        None => None,
    };
    let body = wire::build_reply_body(&req.id, cipher.as_deref())?;
    be.reply(body, token).await.map(|_| ())
}

pub const GONE_POLL: Duration = Duration::from_secs(5);

#[cfg(desktop)]
async fn until_gone(be: &dyn Backend, token: Option<&str>, id: &str, every: Duration) {
    loop {
        tokio::time::sleep(every).await;
        if let Ok(v) = be.pending(token).await {
            if v.get("requests").and_then(|r| r.as_array()).is_some_and(|list| !list.iter().any(|r| r.get("id").and_then(|x| x.as_str()) == Some(id))) {
                return;
            }
        }
    }
}

#[cfg(desktop)]
pub async fn run_round(be: &dyn Backend, token: Option<&str>, confirmer: &dyn Confirmer, seen: &Seen) -> Result<Round, String> {
    run_round_every(be, token, confirmer, seen, GONE_POLL).await
}

#[cfg(desktop)]
pub async fn rounds(be: &dyn Backend, token: &str, confirmer: &dyn Confirmer, seen: &Seen, failed: impl Fn(String)) -> crate::poll_pace::Poll {
    loop {
        match run_round(be, Some(token), confirmer, seen).await {
            Ok(r) if r.shown > 0 => continue,
            Ok(r) => return crate::link_asks::Ask::Secret.after(r.none),
            Err(e) => {
                failed(e);
                return crate::poll_pace::Poll::Command;
            }
        }
    }
}

#[cfg(desktop)]
pub async fn run_round_every(be: &dyn Backend, token: Option<&str>, confirmer: &dyn Confirmer, seen: &Seen, gone_every: Duration) -> Result<Round, String> {
    let got = be.pending(token).await?;
    let list = wire::parse_pending(&got);
    let listed = Instant::now();
    seen.retain_only(&list);
    let mut round = Round { none: crate::link_asks::none_in(&got, "requests"), ..Round::default() };
    for req in list {
        if crate::login_phone::run::code_held(&req.program, &req.node) {
            continue;
        }
        let Some(again) = seen.take_due(&req.id) else { continue };
        let until = listed + Duration::from_secs(req.seconds_left);
        round.shown += 1;
        let creq = ConfirmRequest {
            id: seen.dialog_id(),
            kind: ConfirmKind::Secret,
            program: req.program.clone(),
            cwd: String::new(),
            prompt: req.purpose.clone(),
            timeout: Duration::from_secs(req.seconds_left).min(DIALOG_MAX),
            origin: Some(req.node_name.clone()),
            fingerprint: Some(fingerprint(&req.pub_b64)),
            again,
        };
        let asked = tokio::time::timeout(creq.timeout + Duration::from_secs(5), confirmer.ask(creq));
        let verdict = tokio::select! {
            v = asked => v.unwrap_or(Verdict::TimedOut),
            _ = until_gone(be, token, &req.id, gone_every) => {
                round.gone += 1;
                continue;
            }
        };
        let res = match verdict {
            Verdict::Secret(s) if !s.is_empty() && s.len() <= MAX_SECRET => {
                let r = answer(be, token, &req, Some(s.as_bytes())).await;
                drop(s);
                round.sent += r.is_ok() as usize;
                if r.is_err() {
                    seen.ask_again(&req.id, until, true);
                }
                r
            }
            Verdict::Secret(_) => {
                seen.ask_again(&req.id, until, true);
                Err("密碼是空的或太長".to_string())
            }
            Verdict::Cancelled | Verdict::Deny => {
                let r = answer(be, token, &req, None).await;
                round.denied += r.is_ok() as usize;
                r
            }
            Verdict::TimedOut => {
                seen.ask_again(&req.id, until, false);
                Ok(())
            }
            Verdict::Allow => Ok(()),
        };
        if let Err(e) = res {
            elog!("[ASN] 要密碼的回覆沒送出去：{e}");
            round.failed += 1;
        }
    }
    Ok(round)
}

// ---------- 手機（沒有 Tauri 確認窗）：畫面自己收密碼，Rust 端負責查清單與加密回覆 ----------

/// 給畫面看的待確認清單（全是清理過的文字與指紋，沒有公鑰以外的機密）
pub async fn list_for_ui(be: &dyn Backend, token: Option<&str>) -> Result<serde_json::Value, String> {
    let list = wire::parse_pending(&be.pending(token).await?);
    let items: Vec<_> = list
        .iter()
        .map(|r| {
            serde_json::json!({
                "id": r.id, "node_name": r.node_name, "program": r.program, "purpose": r.purpose,
                "fingerprint": fingerprint(&r.pub_b64), "seconds_left": r.seconds_left,
                // 登入網址：只給通過官方網域檢查的（wire::parse_pending 已驗過）；畫面只顯示網域、用按鈕打開
                "link": r.link, "link_host": r.link.as_deref().and_then(super::link::login_link_host),
            })
        })
        .collect();
    Ok(serde_json::json!({ "requests": items }))
}

/// 畫面按了確定（secret 有值）或取消（None）。公鑰一律重新向後台查，不信畫面傳來的；查不到（已過期或別台答了）回錯
pub async fn answer_from_ui(be: &dyn Backend, token: Option<&str>, id: &str, secret: Option<Zeroizing<String>>) -> Result<(), String> {
    let list = wire::parse_pending(&be.pending(token).await?);
    let req = list.iter().find(|r| r.id == id.to_ascii_lowercase()).ok_or("這筆密碼請求已經結束（過期或已處理）")?;
    match secret {
        Some(s) if !s.is_empty() && s.len() <= MAX_SECRET => answer(be, token, req, Some(s.as_bytes())).await,
        Some(_) => Err("密碼是空的或太長".into()),
        None => answer(be, token, req, None).await,
    }
}

#[cfg(test)]
mod id_tests {
    use super::*;

    /// #2075：遠端請求的確認窗編號要能通過前端 parseId（最多 16 位數的正整數）、JS Number 精確表示（≤ 2^53），而且每次不同
    #[test]
    fn 遠端確認窗編號_前端認得_js_數字精確_彼此不同() {
        let s = Seen::default();
        let a = s.dialog_id();
        let b = s.dialog_id();
        assert_ne!(a, b);
        for id in [a, b] {
            assert!(id.to_string().len() <= 16, "前端 parseId 只收最多 16 位數：{id}");
            assert!(id <= (1u64 << 53), "JS 的 Number 要能精確表示：{id}");
            assert_eq!(id as f64 as u64, id, "經過浮點數來回不變（JS 的 Number 就是 f64）：{id}");
            assert!(id >= REMOTE_ID_BASE, "要與本機小幫手的小流水號分開：{id}");
        }
    }
}
