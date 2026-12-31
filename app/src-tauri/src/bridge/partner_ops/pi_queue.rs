use super::chat_note::{queued_model_code, reason_code, send_note_or_plain, OP_FAILED};
use super::engines::pi_control::{control_outcome, read_control_result, rename_outcome, spot, withdraw_request, Spot, NO_ANSWER};
use super::pi_ops::effort_kept;
use super::*;
use crate::key_tables::{RequestIdSet, RequestIdTable};

pub(super) const QUEUE_FILE: &str = "queued-pi-ops.json";
pub(super) const GONE_MS: u64 = 30_000;
pub(super) const SILENT_MS: u64 = 5 * 60_000;
pub(super) const LIMIT_MS: u64 = 3 * 3_600_000;
pub(super) const CONFIRM_MS: u64 = 10_000;
pub(super) const TELL_AGAIN_MS: u64 = 60_000;
pub(super) const TELL_FOR_MS: u64 = 3_600_000;
const MOVED: &str = "這個視窗在等待期間換了，請重新操作";
const STILL_BUSY: &str = "等了 3 小時 pi 還沒做完這一輪，這次取消了";

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Queued {
    request: String,
    sid: String,
    pid: u32,
    at_ms: u64,
    order: Value,
    #[serde(default)]
    withdrawn: Option<String>,
    #[serde(default)]
    tell: Option<String>,
    #[serde(default)]
    tell_from: u64,
}

impl Queued {
    fn same_order(&self, op: &Op) -> bool {
        let mine = Op::parse(&self.order);
        mine.partner_id == op.partner_id && mine.op == op.op
    }
}

#[derive(Default)]
pub(super) struct Watch {
    held: RequestIdTable<(Option<Spot>, u64)>,
    told: RequestIdSet,
    again_at: u64,
    warned: bool,
}

fn load(file: &Path) -> Vec<Queued> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn order_of(op: &Op) -> Value {
    json!({
        "id": op.id, "name": op.name, "op": op.op, "new_name": op.new_name, "model": op.model, "effort": op.effort, "partner_id": op.partner_id,
        "requested_by": op.by, "requested_by_label": op.by_label, "created_at": op.created_at,
    })
}

impl PartnerOps {
    fn watch(&self) -> std::sync::MutexGuard<'_, Watch> {
        self.pi_queue.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn with_pi_queue(&self, change: impl FnOnce(&mut Vec<Queued>) -> bool) -> bool {
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let Some(file) = self.env.handover_record().map(|f| f.with_file_name(QUEUE_FILE)) else { return false };
        let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load(&file);
        if !change(&mut all) {
            return true;
        }
        let text = serde_json::to_string(&all).unwrap_or_else(|_| "[]".to_string());
        let saved = crate::settings::atomic::write(&file, text.as_bytes(), crate::settings::atomic::QUEUE);
        let mut watch = self.watch();
        if let Err(e) = &saved {
            if !std::mem::replace(&mut watch.warned, true) {
                self.log.line(&format!("pi queue save failed: {e}"));
            }
            return false;
        }
        watch.warned = false;
        true
    }

    pub(super) fn pi_queue_note(&self, op: &Op, window: &roster::Window, queued: &Value) -> bool {
        self.pi_queue_replaced(op);
        let (Some(request), Some(sid)) = (queued.get("request").and_then(Value::as_str), window.session_id.clone()) else { return false };
        let item = Queued { request: request.to_string(), sid, pid: window.pid, at_ms: self.env.now_ms(), order: order_of(op), withdrawn: None, tell: None, tell_from: 0 };
        self.with_pi_queue(|all| {
            all.push(item);
            true
        })
    }

    pub(super) fn pi_queue_replaced(&self, op: &Op) {
        self.with_pi_queue(|all| {
            let before = all.len();
            all.retain(|q| {
                if !q.same_order(op) {
                    return true;
                }
                let gone = withdraw_request(&self.env.pi_home(), &q.sid, &q.request);
                self.log.line(&format!("pi queue {} replaced by {}: {}", q.request, clean(&op.id, 40), gone.err().unwrap_or_else(|| "withdrawn".into())));
                false
            });
            all.len() != before
        });
    }

    fn held_for(&self, request: &str, seen: Option<Spot>) -> u64 {
        let now = self.env.mono_ms();
        let mut watch = self.watch();
        let at = watch.held.entry(request.to_string()).or_insert((seen, now));
        if at.0 != seen {
            *at = (seen, now);
        }
        now.saturating_sub(at.1)
    }

    fn pi_queue_verdict(&self, q: &mut Queued, now: u64) -> Option<OpResult> {
        let home = self.env.pi_home();
        if let Some(v) = read_control_result(&home, &q.sid, &q.request) {
            let order = Op::parse(&q.order);
            let rename = order.op == "rename";
            let outcome = if rename { rename_outcome(&v) } else { control_outcome(&v).and_then(|done| effort_kept(&order.effort, done)) };
            if outcome.is_err() && !rename {
                q.tell = queued_model_code(&v).map(str::to_string);
            }
            return Some(outcome.map_or_else(failed, |_| ok("排隊的已經做完", None)));
        }
        if let Some(why) = &q.withdrawn {
            return (self.held_for(&q.request, None) >= CONFIRM_MS).then(|| failed(why.clone()));
        }
        let os = self.env.os();
        let seen = spot(&home, &q.sid, q.pid, now, |p| os.alive(p));
        let held = self.held_for(&q.request, Some(seen));
        let why = match seen {
            Spot::Closed if held >= GONE_MS => PI_WINDOW_GONE,
            Spot::Moved if held >= GONE_MS => MOVED,
            Spot::Unseen if held >= SILENT_MS => PI_WINDOW_GONE,
            Spot::Idle if held >= SILENT_MS => NO_ANSWER,
            _ if now.saturating_sub(q.at_ms) >= LIMIT_MS => STILL_BUSY,
            _ => return None,
        };
        match withdraw_request(&home, &q.sid, &q.request) {
            Ok(()) => {
                self.held_for(&q.request, None);
                q.withdrawn = Some(why.to_string());
            }
            Err(e) => {
                if !std::mem::replace(&mut self.watch().warned, true) {
                    self.log.line(&format!("pi queue {} cannot be withdrawn: {e}", q.request));
                }
            }
        }
        None
    }

    pub(super) fn pi_queue_settle(&self, now: u64) {
        let mut over: Vec<(Op, OpResult)> = Vec::new();
        let saved = self.with_pi_queue(|all| {
            let mut changed = false;
            for at in all.iter_mut().flat_map(|q| [&mut q.at_ms, &mut q.tell_from]).filter(|at| **at > now) {
                *at = now;
                changed = true;
            }
            all.retain_mut(|q| {
                if q.tell.is_some() {
                    return true;
                }
                let had = q.withdrawn.is_some();
                let Some(r) = self.pi_queue_verdict(q, now) else {
                    changed |= had != q.withdrawn.is_some();
                    return true;
                };
                changed = true;
                if r.status != "ok" {
                    q.tell.get_or_insert_with(|| reason_code(&r.detail).unwrap_or(OP_FAILED).to_string());
                    q.tell_from = now;
                }
                over.push((Op::parse(&q.order), r));
                q.tell.is_some()
            });
            changed
        });
        if !saved {
            return;
        }
        for (op, r) in over {
            if r.status == "ok" && op.op == "rename" {
                self.env.relabel_pi_terminal(&op.name, &op.new_name);
            }
            self.record(&op, &r);
        }
    }

    pub(crate) async fn pi_queue_tick(&self, now: u64) {
        self.pi_queue_settle(now);
        if self.env.mono_ms() < self.watch().again_at {
            return;
        }
        let mut due: Vec<Queued> = Vec::new();
        self.with_pi_queue(|all| {
            due = all.iter().filter(|q| q.tell.is_some()).cloned().collect();
            false
        });
        for q in due {
            let code = q.tell.as_deref().unwrap_or(OP_FAILED);
            if !self.watch().told.contains(&q.request) {
                match send_note_or_plain(&self.relay, &Op::parse(&q.order).partner_id, code).await {
                    Ok(sent) if sent != code => self.log.line(&format!("pi queue {} chat-note {code} refused by backend, sent {sent}", q.request)),
                    Ok(_) => {}
                    Err(why) => {
                        let give_up = now.saturating_sub(q.tell_from) >= TELL_FOR_MS;
                        self.log.line(&format!("pi queue {} chat-note {code}: {why}{}", q.request, if give_up { " (gave up)" } else { " (will retry)" }));
                        if !give_up {
                            self.watch().again_at = self.env.mono_ms() + TELL_AGAIN_MS;
                            return;
                        }
                    }
                }
                self.watch().told.insert(q.request.clone());
            }
            self.watch().held.remove(&q.request);
            let forgotten = self.with_pi_queue(|all| {
                all.retain(|x| x.request != q.request);
                true
            });
            if forgotten {
                self.watch().told.remove(&q.request);
            }
        }
    }
}
