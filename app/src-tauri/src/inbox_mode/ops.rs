use super::{link::Inflow, presence, report, roster_windows, InboxCfg, MailApi};
use crate::bridge::core::{BridgeLog, InboxSelf, Renamed};
use crate::bridge::name_gate::is_compliant;
use crate::bell::{bridge_pull, BridgePull, Ring};
use crate::bridge::ResultOutbox;
use crate::handed::{asking, Got, Handed};
use crate::heartbeat::now_ms;
use crate::i18n::text;
use crate::relay::Relay;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const NAME_FILE: &str = "name.json";
const CAP: &str = "partner_ops";
const PICKED_UP_MS: u64 = 90_000;

pub fn name_here(dir: &Path, configured: &str) -> String {
    let saved = match crate::json_state::load_or_default::<Value>(&dir.join(NAME_FILE), "renamed file is not valid JSON", "renamed file unreadable") {
        Ok(saved) => saved,
        Err(e) => {
            elog!("[inbox] {e}; using the configured name");
            return configured.to_string();
        }
    };
    match (saved["configured"].as_str(), saved["name"].as_str()) {
        (Some(was), Some(name)) if was == configured && is_compliant(name) => name.to_string(),
        _ => configured.to_string(),
    }
}

fn keep_name(dir: &Path, configured: &str, now: &str) -> std::io::Result<()> {
    let row = json!({ "configured": configured, "name": now });
    crate::settings::atomic::write(&dir.join(NAME_FILE), row.to_string().as_bytes(), crate::settings::atomic::STATE)
}

pub struct Hands {
    configured: String,
    results: Arc<ResultOutbox>,
    handed: Handed,
    off: AtomicBool,
    warned: AtomicBool,
    owed: AtomicBool,
}

impl Hands {
    fn new(relay: Arc<Relay>, log: Arc<BridgeLog>, dir: &Path, configured: &str) -> Hands {
        let file = dir.join("unsent-op-results.json");
        Hands { configured: configured.to_string(), handed: Handed::of(Some(&file)), results: ResultOutbox::new(relay, log, Some(file)), off: AtomicBool::new(false), warned: AtomicBool::new(false), owed: AtomicBool::new(false) }
    }

    pub(super) fn owed(&self) -> bool {
        self.owed.load(Ordering::Relaxed)
    }
}

pub fn arm(cfg: &mut InboxCfg, relay: &Arc<Relay>, log: &Arc<BridgeLog>) {
    let configured = std::mem::take(&mut cfg.name);
    cfg.name = name_here(&cfg.dir, &configured);
    let hands = Arc::new(Hands::new(relay.clone(), log.clone(), &cfg.dir, &configured));
    cfg.ops = Some(hands.clone());
    let (inflow, often) = (cfg.inflow.clone(), cfg.poll_ms <= PICKED_UP_MS);
    relay.set_caps_source(CAP, Arc::new(move || (!hands.off.load(Ordering::Relaxed) && (often || inflow.hears())).then(|| json!({ CAP: 1 }))));
}

struct Answer {
    status: &'static str,
    detail: String,
    result: Option<Value>,
}

fn no(why: String) -> Answer {
    Answer { status: "failed", detail: why, result: None }
}

fn info(cfg: &InboxCfg) -> Value {
    let now = now_ms();
    let said = report::read(&cfg.dir).unwrap_or_else(|e| {
        elog!("[inbox] {e}");
        Default::default()
    });
    let me = roster_windows(&cfg.name, &cfg.engine, cfg.dir.join("none"), &cfg.dir.join("none"), |_| false, now, presence::read(&cfg.dir, now), &said).remove(0);
    let mut row = json!({ "kind": "cloud", "engine": me.engine, "status": me.status });
    if let Some(model) = &me.model {
        row["model"] = json!(model);
    }
    if !me.cwd.is_empty() {
        row["cwd"] = json!(me.cwd);
    }
    if let Some(at) = said.started_at {
        row["started_at"] = json!(at);
    }
    if let Some(used) = me.context_used {
        row["context"] = json!({ "used": used });
        if let Some(size) = me.context_limit {
            row["context"]["limit"] = json!(size);
        }
    }
    row
}

async fn rename<A: MailApi>(api: &A, cfg: &mut InboxCfg, configured: &str, own: &mut InboxSelf, to: &str) -> (Answer, bool) {
    if !is_compliant(to) {
        return (no(text("zh-Hant", "ops.inbox_bad_name", &[])), false);
    }
    match own.rename(api, to).await {
        Renamed::Done => {
            if let Err(e) = keep_name(&cfg.dir, configured, to) {
                elog!("[inbox] new name not saved: {e}");
                return (no(text("zh-Hant", "ops.inbox_name_unsaved", &[])), true);
            }
            own.renamed(std::mem::replace(&mut cfg.name, to.to_string()));
            (Answer { status: "ok", detail: String::new(), result: Some(json!({ "new_name": to })) }, true)
        }
        Renamed::Refused => (no(text("zh-Hant", "ops.inbox_bad_name", &[])), false),
        Renamed::Taken => (no(text("zh-Hant", "ops.inbox_name_taken", &[])), false),
        Renamed::NotNow => (no(text("zh-Hant", "ops.inbox_not_now", &[])), false),
        Renamed::Unknown => (Answer { status: "unconfirmed", detail: text("zh-Hant", "ops.inbox_unsure", &[]), result: None }, true),
    }
}

pub(super) async fn take<A: MailApi>(api: &A, cfg: &mut InboxCfg, own: &mut InboxSelf, log: &(dyn Fn(&str) + Sync)) -> bool {
    let Some(hands) = cfg.ops.clone().filter(|h| !h.off.load(Ordering::Relaxed)) else { return false };
    hands.owed.store(!own.knows_me(), Ordering::Relaxed);
    if hands.owed() {
        return false;
    }
    let (asked, unsent) = (asking(), hands.results.unsent());
    let got = match api.call("partner_op_pending", Some(json!({ "again": true }))).await {
        Ok(got) => got,
        Err(e) => {
            if crate::relay::set_name_unsupported(&e) {
                hands.off.store(true, Ordering::Relaxed);
                log("partner_op_pending not supported by backend (remote partner ops off until restart)");
            } else if !hands.warned.swap(true, Ordering::Relaxed) {
                log(&format!("partner_op_pending failed: {e} (will keep trying quietly)"));
            }
            return false;
        }
    };
    hands.warned.store(false, Ordering::Relaxed);
    hands.results.resend();
    let mut listed_anew = false;
    for op in got["ops"].as_array().into_iter().flatten() {
        let word = |key: &str| op[key].as_str().unwrap_or_default().trim().to_string();
        let answer = match hands.handed.got(op, asked, &unsent) {
            Got::Had => continue,
            Got::Refuse(why) => no(why.into()),
            Got::Do if !own.is_me(word("partner_id").parse().ok().as_ref()) => no(text("zh-Hant", "ops.inbox_not_me", &[])),
            Got::Do => match word("op").as_str() {
                "info" => Answer { status: "ok", detail: String::new(), result: Some(info(cfg)) },
                "rename" => {
                    let (answer, then) = rename(api, cfg, &hands.configured, own, &word("new_name")).await;
                    listed_anew |= then;
                    answer
                }
                _ => no(text("zh-Hant", "ops.inbox_no_window", &[])),
            },
        };
        log(&format!("partner_op {} op={} -> {}", crate::bridge::mail::head_name(&word("id")), crate::bridge::mail::head_name(&word("op")), answer.status));
        let mut body = json!({ "id": word("id"), "status": answer.status, "detail": answer.detail });
        if let Some(result) = answer.result {
            body["result"] = result;
        }
        hands.results.report("partner_op_result", body).await;
    }
    listed_anew
}

impl Inflow {
    fn hears(&self) -> bool {
        self.bell_up.load(Ordering::Relaxed) || self.link_up.load(Ordering::Relaxed)
    }

    pub(super) fn ring_ops(&self, ring: &Ring, up: &AtomicBool) {
        match ring {
            Ring::Joined => up.store(true, Ordering::Relaxed),
            Ring::Down => up.store(false, Ordering::Relaxed),
            Ring::Bell(_) => {}
        }
        if bridge_pull(ring) == BridgePull::Full {
            self.ops.notify_one();
        }
    }

    pub(super) fn bell(&self, ring: &Ring, wake: &tokio::sync::Notify) {
        self.ring_ops(ring, &self.bell_up);
        if bridge_pull(ring) != BridgePull::None {
            wake.notify_one();
        }
    }
}
