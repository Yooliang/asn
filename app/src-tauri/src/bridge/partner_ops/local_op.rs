use super::*;

pub(crate) const LOCAL_OPS: [&str; 4] = ["rename", "close", "handover", "resume"];

#[derive(Clone, Debug, Default, serde::Deserialize)]
pub(crate) struct LocalOpReq {
    #[serde(default)]
    pub op: String,
    #[serde(default)]
    pub partner_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub new_name: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub with_handoff: bool,
}

pub(super) struct LocalJob {
    id: String,
    op: String,
    progress: Arc<Mutex<String>>,
    done: Option<OpResult>,
}

const LOCAL_JOBS_MAX: usize = 32;

impl PartnerOps {
    pub(crate) fn local_op_start(self: &Arc<Self>, req: LocalOpReq) -> Result<Value, String> {
        if !LOCAL_OPS.contains(&req.op.as_str()) {
            return Err(crate::i18n::text("zh-Hant", "partner.local_not_op", &[]));
        }
        if req.partner_id.trim().is_empty() {
            return Err(NO_PARTNER_ID.to_string());
        }
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = format!("local-{}-{}", self.env.now_ms(), SEQ.fetch_add(1, Ordering::SeqCst));
        let progress = Arc::new(Mutex::new(String::new()));
        {
            let mut jobs = self.local_jobs.lock().unwrap_or_else(|e| e.into_inner());
            while jobs.len() >= LOCAL_JOBS_MAX {
                let Some(old) = jobs.iter().position(|j| j.done.is_some()) else { break };
                jobs.remove(old);
            }
            jobs.push(LocalJob { id: id.clone(), op: req.op.clone(), progress: progress.clone(), done: None });
        }
        let op = Op {
            id: id.clone(),
            name: req.name.trim().to_string(),
            op: req.op,
            new_name: req.new_name.trim().to_string(),
            model: String::new(),
            session_id: req.session_id.trim().to_string(),
            note: req.note,
            with_handoff: req.with_handoff,
            by: String::new(),
            by_label: crate::i18n::text("zh-Hant", "partner.local_by", &[]),
            created_at: crate::timeutil::iso_secs(self.env.now_ms() as i64),
            partner_id: req.partner_id.trim().to_string(),
            ask: AskFacts::default(),
            abandon: None,
        };
        let me = self.clone();
        tokio::spawn(async move {
            let r = me.run_local_op(&op, progress).await;
            let mut jobs = me.local_jobs.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(job) = jobs.iter_mut().find(|j| j.id == op.id) {
                job.done = Some(r);
            }
        });
        Ok(json!({ "id": id }))
    }

    async fn run_local_op(self: &Arc<Self>, op: &Op, progress: Arc<Mutex<String>>) -> OpResult {
        let filled;
        let op = if op.op == "resume" && op.session_id.is_empty() {
            filled = Op { session_id: self.directory_session(&op.partner_id), ..op.clone() };
            &filled
        } else {
            op
        };
        let op = match self.addressed_op(op) {
            Ok(found) => found,
            Err(why) => return failed(why),
        };
        let ident = self.window_ident(&op.partner_id);
        let turn = self.take_turn_with(&ident, &op.op);
        if turn == Turn::Busy {
            return failed(crate::i18n::text("zh-Hant", "partner.local_busy", &[]));
        }
        let twin = self.local_twin_with_progress(Some(progress));
        let (t2, o2) = (twin.clone(), op.clone());
        let r = tokio::task::spawn_blocking(move || t2.execute(&o2)).await.unwrap_or_else(|e| failed(crate::i18n::text("zh-Hant", "partner.local_bg_failed", &[("why", &e.to_string())])));
        if turn == Turn::First {
            self.release(std::slice::from_ref(&ident.key));
        }
        let r = self.noted_failure(&op, r).await;
        twin.record(&op, &r);
        self.note_closed(&op, &r, ident.raw.as_deref());
        r
    }

    pub(crate) fn local_op_status(&self, id: &str) -> Result<Value, String> {
        let jobs = self.local_jobs.lock().unwrap_or_else(|e| e.into_inner());
        let Some(job) = jobs.iter().find(|j| j.id == id) else {
            return Err(crate::i18n::text("zh-Hant", "partner.local_gone", &[]));
        };
        let (status, detail, result) = match &job.done {
            Some(r) => (r.status, r.detail.clone(), r.result.clone()),
            None => ("taken", job.progress.lock().unwrap_or_else(|e| e.into_inner()).clone(), None),
        };
        let mut row = json!({ "id": job.id, "op": job.op, "status": status, "detail": detail });
        if let Some(res) = result {
            row["result"] = res;
        }
        Ok(row)
    }
}
