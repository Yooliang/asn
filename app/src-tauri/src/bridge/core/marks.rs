//! Core：自收信、提示記號、是不是系統通知這類小判斷與記號整理。
use super::*;

impl Core {
    pub(super) fn self_pull_dir(&self) -> std::path::PathBuf {
        crate::self_windows::dir_in(&self.cfg.system_home)
    }

    pub(super) fn self_pull_registered(&self, name: &str) -> bool {
        let created = self.created.clone();
        crate::self_windows::live(&self.self_pull_dir(), &|p| created(p)).iter().any(|e| e.name == name)
    }

    /// 寄給只能自己收信視窗的信：留在後台信箱（不推、不 ack），等它自己 asn-cli recv。
    /// 寄件人收到一次說明；從寄出（後台時間優先）算超過 AWAIT_GRACE_MS 還沒被收走，就退回並 ack。回 Some＝留在信箱
    pub(super) async fn hold_for_self_pull(&mut self, m: &Mail, partner: &PartnerId) -> Option<String> {
        let to = self.shown_of(partner);
        let first = *self.self_pull_first.entry(m.id.clone().into()).or_insert(m.sent_ms.unwrap_or(self.now));
        let from_agent = m.from_agent.clone().unwrap_or_default();
        let quiet = m.is_system_notice() || m.has_legacy_notice_mark();
        let o = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent: from_agent.clone() };
        if self.now.saturating_sub(first) >= AWAIT_GRACE_MS {
            self.log.line(&format!("id={} to={to}: self-pull window did not collect it in {} h, bounced", m.id, AWAIT_GRACE_MS / 3_600_000));
            if !quiet {
                let text = format!("「{to}」要自己收信，這封放了 {} 小時都沒有被收走，退回給你。要找它，請等它上線收信後再寄，或改用別的方式聯絡。", AWAIT_GRACE_MS / 3_600_000);
                self.send_back_kept(&o, &text, None, Some(false)).await;
            }
            self.ack_ids(&[m.id.clone()]).await;
            self.self_pull_first.remove(&m.id);
            return None;
        }
        if self.self_handled.insert(m.id.clone().into()) {
            self.log.line(&format!("id={} to={to}: self-pull window, kept in inbox for it to collect (up to {} h)", m.id, AWAIT_GRACE_MS / 3_600_000));
        }
        if self.self_pull_first.len() > 2000 {
            self.self_pull_first.retain(|k, _| k.as_str() == m.id);
        }
        if !quiet && self.self_pull_told.insert((o.sender(), partner.clone())) {
            let text = format!("「{to}」要自己收信：信已經放進它的信箱，它來收時才會看到，可能比較晚。最多放 {} 小時，沒收走就退回給你。", AWAIT_GRACE_MS / 3_600_000);
            self.send_back(&o, &text, None, Some(false)).await;
        }
        Some(to.to_string())
    }

    /// 退回時的說明：重開前有在線、等過寬限期還沒回來的，講明等了多久。`who`＝收件位址在目錄裡對得到的那幾位（見 [`Core::partners_seen`]）
    pub(super) fn unreachable_note(&self, who: &[PartnerId]) -> String {
        if !self.not_seen_since_restart(who) {
            return String::new();
        }
        if self.now.saturating_sub(self.started_at) >= AWAIT_GRACE_MS {
            format!("（它在收發室重開前有在線，等了 {} 小時沒有回來）", AWAIT_GRACE_MS / 3_600_000)
        } else if who.iter().any(|id| self.awaiting.get(id).is_some_and(|s| s.len() >= AWAIT_MAIL_MAX)) || self.awaiting.values().map(HashSet::len).sum::<usize>() >= AWAIT_TOTAL_MAX {
            format!("（它在收發室重開前有在線，還沒接回來；等接回來的信已經留滿了（每位 {AWAIT_MAIL_MAX} 封、全部 {AWAIT_TOTAL_MAX} 封），這封先退回，請等它回來後再寄）")
        } else {
            String::new()
        }
    }

    /// 這個名字現在是不是「視窗開著、還沒進到對話」的夥伴（現讀一次；名單上有同名的活視窗時一律不是）。讀程序表放背景執行緒
    pub(super) async fn is_awaiting_partner(&self, name: &str) -> bool {
        if self.partner_at(name).is_some() {
            return false;
        }
        let (src, now) = (self.awaiting_src.clone(), self.now);
        let list = tokio::task::spawn_blocking(move || src(now)).await.unwrap_or_default();
        let mut hit = list.iter().filter(|a| a.partner.name.trim() == name.trim());
        hit.next().is_some() && hit.next().is_none()
    }

    /// 這位夥伴的視窗是用比 ASN 高的權限開的（收發室 worker 轉不進去）。名單上沒有或讀不到層級＝false（照舊）
    pub(super) fn is_elevated(&self, to: Option<&PartnerId>) -> bool {
        self.window(to).is_some_and(|w| w.elevated)
    }

    /// 信上的收件位址換成名單上的位址（Aegis 成員代號、內建通道工作者改名前的舊名）。
    /// 名單上現在就有人用這個位址（Claude 視窗、pi、其他引擎都算）時一律照原樣送給他，舊名對照不能蓋過活的同名視窗（#266）
    pub(super) fn canonical_target(&self, id: &str, address: &str) -> String {
        let Some(e) = self.engines.as_ref() else { return address.to_string() };
        let c = e.canonical_name(address);
        if c != address && self.partner_at(address).is_some() {
            self.log.line(&format!("id={id} to={address}: a live window has this name, rename/alias mapping to {c} skipped"));
            return address.to_string();
        }
        c
    }

    /// 自動回信模式下，這位就是 worker 自己扮的視窗
    pub(super) fn is_respond(&self, to: Option<&PartnerId>) -> bool {
        self.cfg.respond.is_some() && self.window(to).is_some_and(|w| w.worker_id.as_deref() == Some(partner_round::RESPOND_WORKER_ID))
    }

    /// 自動回信視窗現在的狀態：worker 這一輪還沒結束，或剛交辦（寬限期內）還沒回的＝busy，否則 idle
    pub(super) fn respond_status(&self) -> &'static str {
        if self.cfg.respond.is_none() {
            return "idle";
        }
        let recent = self.pending.iter().any(|p| self.is_respond(p.target_id.as_ref()) && !p.replied && matches!(p.state, State::Forwarding | State::Waiting) && self.now.saturating_sub(p.t.max(p.t0)) < RESPOND_BUSY_GRACE_MS);
        if recent || self.respond_open { "busy" } else { "idle" }
    }

    /// 只有寄件名時的系統通知判斷（Origin 這類只存寄件名的地方）；整封信用 Mail::is_system_notice
    pub(super) fn is_system_notice(from_agent: &str) -> bool {
        crate::notice_name::is_system_notice_name(from_agent)
    }

    pub(super) fn fresh(&self, t: Option<&u64>) -> bool {
        t.map(|t| self.now.saturating_sub(*t) < NOTICE_TTL_MS).unwrap_or(false)
    }

    pub(super) fn replied_directly(&self, id: &str) -> bool {
        replied_directly_in(&self.cfg.work_dir, &self.ledger.replied, id)
    }

    pub(super) fn note_delivered(&self, p: &Pending) {
        if let Err(e) = write_delivered(&self.cfg.work_dir, &p.id, &Delivered::of(p)) {
            self.log.line(&format!("id={} delivery record not written: {e}", p.id));
        }
    }

    pub(super) fn sent_to_sender(&self, p: &Pending) -> bool {
        sent_to_sender_in(&self.cfg.work_dir, &Delivered::of(p))
    }

    pub(super) fn drop_sent_marks_after(&self, now: u64) {
        let marks = match std::fs::read_dir(self.cfg.work_dir.join("sent")) {
            Ok(rd) => rd,
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    self.log.line(&format!("sent marks not checked after the clock change: {e}"));
                }
                return;
            }
        };
        for e in marks.flatten() {
            let later = std::fs::read_to_string(e.path()).ok().and_then(|s| s.trim().parse::<u64>().ok()).is_some_and(|t| t >= now);
            if later {
                if let Err(err) = std::fs::remove_file(e.path()) {
                    self.log.line(&format!("sent mark from before the clock change not removed: {err}"));
                }
            }
        }
    }

    pub(super) fn prune_marks(&mut self) {
        if self.now.saturating_sub(self.pruned_at) < 3_600_000 {
            return;
        }
        self.pruned_at = self.now;
        for d in ["replied", "sent", "delivered"] {
            if let Ok(rd) = std::fs::read_dir(self.cfg.work_dir.join(d)) {
                for e in rd.flatten() {
                    let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|a| a.as_millis() as u64 > 86_400_000).unwrap_or(false);
                    if old {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
        }
    }

    // ---- 對後端 ----
    /// 這台在後台的設備名（relay.nodes.name，名單 list 查來，記在記憶體）。注入的優先；沒查到（或失敗、後台沒取名）＝None，不退回電腦名稱
    pub(super) async fn notice_device(&self) -> Option<String> {
        if let Some(d) = &self.cfg.device_name {
            return Some(d.clone());
        }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        {
            let c = self.own_device.lock().unwrap();
            if c.1 != 0 && now.saturating_sub(c.1) < dev_prefix::REFRESH_MS {
                return c.0.clone();
            }
        }
        let found = match self.relay.list().await {
            Ok(v) => Some(dev_prefix::own_device_name(&v, &self.cfg.node)),
            Err(e) => {
                self.log.line(&format!("device name lookup failed: {e}"));
                None
            }
        };
        let mut c = self.own_device.lock().unwrap();
        // 查失敗：保留上次查到的名字，只是隔 REFRESH_MS 再試
        if let Some(n) = found {
            c.0 = n;
        }
        c.1 = now.max(1);
        c.0.clone()
    }
}

pub fn replied_directly_in(work_dir: &std::path::Path, ledger_replied: &crate::key_tables::MailIdSet, id: &str) -> bool {
    work_dir.join("replied").join(id).exists() || ledger_replied.contains(id)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Delivered {
    pub target: String,
    pub target_id: Option<PartnerId>,
    pub from_node: String,
    pub from_agent: String,
    pub t0: u64,
}

impl Delivered {
    pub fn of(p: &Pending) -> Delivered {
        Delivered { target: p.target.clone(), target_id: p.target_id.clone(), from_node: p.from_node.clone(), from_agent: p.from_agent.clone(), t0: p.t0 }
    }

    fn save(&self, file: &std::path::Path) -> Result<(), String> {
        let mut body = serde_json::json!({ "target": self.target, "from_node": self.from_node, "from_agent": self.from_agent, "t0": self.t0 });
        if let Some(id) = &self.target_id {
            body["target_id"] = serde_json::json!(id);
        }
        crate::settings::atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }

    fn save_over(&self, file: &std::path::Path) -> Result<(), String> {
        let written = std::fs::metadata(file).and_then(|m| m.modified()).map_err(|e| e.to_string())?;
        self.save(file)?;
        std::fs::OpenOptions::new().write(true).open(file).and_then(|f| f.set_modified(written)).map_err(|e| e.to_string())
    }
}

pub fn sent_to_sender_in(work_dir: &std::path::Path, d: &Delivered) -> bool {
    let mut names = vec![sent_mark_name(&d.target, &d.from_node, &d.from_agent), sent_mark_name(&d.target, &d.from_node, "")];
    if crate::relay::is_person_alias(&d.from_agent) {
        names.push(sent_mark_name(&d.target, &d.from_agent, ""));
    }
    let t0 = d.t0;
    names.iter().any(|n| {
        let f = work_dir.join("sent").join(n);
        std::fs::read_to_string(f).ok().and_then(|s| s.trim().parse::<u64>().ok()).map(|t| t >= t0).unwrap_or(false)
    })
}

pub fn mail_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn write_delivered(work_dir: &std::path::Path, id: &str, d: &Delivered) -> Result<(), String> {
    if !mail_id_ok(id) {
        return Err(format!("bad mail id, delivery record not written: {id}"));
    }
    let file = work_dir.join("delivered").join(id);
    if file.exists() { Ok(()) } else { d.save(&file) }
}

pub fn answered_mark(work_dir: &std::path::Path, id: &str) -> Result<(), String> {
    if mail_id_ok(id) && work_dir.join("delivered").join(id).exists() {
        return std::fs::write(work_dir.join("delivered").join(format!("{id}.done")), b"1").map_err(|e| e.to_string());
    }
    Ok(())
}

pub fn answered_in(work_dir: &std::path::Path, id: &str) -> bool {
    mail_id_ok(id) && work_dir.join("delivered").join(format!("{id}.done")).exists()
}

pub fn follow_delivered(work_dir: &std::path::Path, p: &Pending) -> Result<(), String> {
    let Some(old) = read_delivered(work_dir, &p.id) else { return Ok(()) };
    let d = Delivered { target: p.target.clone(), target_id: p.target_id.clone().or_else(|| old.target_id.clone()), ..old.clone() };
    if d == old { Ok(()) } else { d.save_over(&work_dir.join("delivered").join(&p.id)) }
}

pub fn rekey_delivered(work_dir: &std::path::Path, from: &PartnerId, to: &PartnerId) -> Result<(), String> {
    let dir = match std::fs::read_dir(work_dir.join("delivered")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        dir => dir.map_err(|e| e.to_string())?,
    };
    let theirs = dir.flatten().filter_map(|e| Some((e.path(), read_delivered(work_dir, e.file_name().to_str()?)?))).filter(|(_, d)| d.target_id.as_ref() == Some(from));
    let failed: Vec<String> = theirs.filter_map(|(file, d)| Delivered { target_id: Some(to.clone()), ..d }.save_over(&file).err()).collect();
    if failed.is_empty() { Ok(()) } else { Err(failed.join("; ")) }
}

pub fn read_delivered(work_dir: &std::path::Path, id: &str) -> Option<Delivered> {
    if !mail_id_ok(id) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(work_dir.join("delivered").join(id)).ok()?).ok()?;
    let s = |k: &str| v.get(k).and_then(serde_json::Value::as_str).map(String::from);
    Some(Delivered { target: s("target")?, target_id: s("target_id").and_then(|id| id.parse().ok()), from_node: s("from_node")?, from_agent: s("from_agent").unwrap_or_default(), t0: v.get("t0")?.as_u64()? })
}
