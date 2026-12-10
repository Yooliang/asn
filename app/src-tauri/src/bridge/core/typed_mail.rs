use super::super::mail::is_person_mail;
use super::*;
use crate::launch::term::Typed;

const BOOK_FILE: &str = "typed-mails.json";
const KEEP_MS: u64 = 30 * 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::bridge) enum Stage {
    Typing,
    Sent,
    Unsure,
    Told,
}

impl Stage {
    fn tag(self) -> &'static str {
        match self {
            Stage::Typing => "typing",
            Stage::Sent => "sent",
            Stage::Unsure => "unsure",
            Stage::Told => "told",
        }
    }

    fn from_tag(tag: &str) -> Option<Stage> {
        [Stage::Typing, Stage::Sent, Stage::Unsure, Stage::Told].into_iter().find(|s| s.tag() == tag)
    }
}

pub(in crate::bridge) type OwnerTyper = Arc<dyn Fn(&PartnerId, u32, &str, &dyn Fn() -> Result<(), String>) -> Typed + Send + Sync>;

pub(in crate::bridge) struct TypedBook {
    path: PathBuf,
    entries: Mutex<HashMap<MailId, (Stage, u64)>>,
    unreadable: Option<String>,
}

impl TypedBook {
    pub(super) fn load(work_dir: &std::path::Path, now: u64) -> TypedBook {
        let path = work_dir.join(BOOK_FILE);
        let read = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str::<serde_json::Map<String, Value>>(&text).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(e.to_string()),
        };
        let (found, unreadable) = match read {
            Ok(m) => (m, None),
            Err(e) => (Default::default(), Some(e)),
        };
        let entries = found
            .iter()
            .filter_map(|(id, v)| {
                let stage = Stage::from_tag(v.get("state")?.as_str()?)?;
                let at = v.get("at").and_then(Value::as_u64)?;
                (now.saturating_sub(at) < KEEP_MS).then(|| (MailId::from(id), (stage, at)))
            })
            .collect();
        TypedBook { path, entries: Mutex::new(entries), unreadable }
    }

    pub(super) fn unreadable(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }

    pub(super) fn stage(&self, id: &str) -> Option<Stage> {
        self.entries.lock().unwrap().get(id).map(|e| e.0)
    }

    pub(super) fn set(&self, id: &str, stage: Stage, now: u64) -> Result<(), String> {
        if let Some(why) = &self.unreadable {
            return Err(format!("{BOOK_FILE} 讀不了：{why}"));
        }
        let mut g = self.entries.lock().unwrap();
        let before = g.insert(id.into(), (stage, now));
        if let Err(e) = self.save(&g) {
            match before {
                Some(old) => g.insert(id.into(), old),
                None => g.remove(id),
            };
            return Err(e);
        }
        Ok(())
    }

    pub(super) fn forget(&self, id: &str) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let Some(old) = g.remove(id) else { return Ok(()) };
        if let Err(e) = self.save(&g) {
            g.insert(id.into(), old);
            return Err(e);
        }
        Ok(())
    }

    fn save(&self, entries: &HashMap<MailId, (Stage, u64)>) -> Result<(), String> {
        let all: serde_json::Map<String, Value> = entries.iter().map(|(k, (s, at))| (k.to_string(), json!({ "state": s.tag(), "at": at }))).collect();
        crate::settings::atomic::write(&self.path, Value::Object(all).to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }
}

pub(super) fn real() -> OwnerTyper {
    Arc::new(|partner: &PartnerId, pid: u32, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        #[cfg(all(term_host, not(test)))]
        {
            let Some(service) = crate::launch::term::global() else { return Typed::Skipped("終端服務還沒起來".into()) };
            #[cfg(windows)]
            let os = crate::launch::switch::RealOs;
            #[cfg(not(windows))]
            let os = crate::launch::term::term_ident::ProcOs::new();
            service.type_owner_mail(&os, partner, pid, text, mark)
        }
        #[cfg(not(all(term_host, not(test))))]
        {
            let _ = (partner, pid, text, mark);
            Typed::Skipped(String::new())
        }
    })
}

impl Core {
    pub(super) async fn type_owner_mail(&mut self, m: &Mail, to: &PartnerId, text: &str) -> Typed {
        if !is_person_mail(m) || m.is_system_notice() || self.engine_of(Some(to)) != "claude" || self.is_respond(Some(to)) {
            return Typed::Skipped(String::new());
        }
        let idle = self.window(Some(to)).filter(|w| w.pid != 0 && w.status.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("idle")));
        let Some((pid, sid)) = idle.map(|w| (w.pid, w.session_id.clone().unwrap_or_default())) else { return Typed::Skipped("視窗不是閒置中".into()) };
        if !roster::mod_takes_typed_mail(&self.cfg.status_dir, &sid, self.now) {
            return Typed::Skipped("視窗在等本人回應，或 ASN 外掛沒載入、版本太舊".into());
        }
        let (typer, book, partner, id, text, now) = (self.owner_typer.clone(), self.typed_book.clone(), to.clone(), m.id.clone(), text.to_string(), self.now);
        let joined = tokio::task::spawn_blocking(move || {
            let mark = || book.set(&id, Stage::Typing, now);
            typer(&partner, pid, &text, &mark)
        })
        .await;
        match joined {
            Ok(done) => {
                if matches!(done, Typed::Skipped(_)) {
                    if let Err(e) = self.typed_book.forget(&m.id) {
                        self.log.line(&format!("id={} cannot clear typed mark: {e}", m.id));
                    }
                }
                done
            }
            Err(e) if self.typed_book.stage(&m.id).is_some() => Typed::Unsure(e.to_string()),
            Err(e) => Typed::Skipped(e.to_string()),
        }
    }

    pub(super) fn record_typed(&mut self, id: &str, stage: Stage) {
        if let Err(e) = self.typed_book.set(id, stage, self.now) {
            self.log.line(&format!("id={id} cannot record typed state {}: {e}", stage.tag()));
        }
    }

    pub(super) async fn settle_typed(&mut self, m: &Mail, stage: Stage) -> Option<String> {
        match stage {
            Stage::Sent | Stage::Told => {
                self.ack_ids(&[m.id.clone()]).await;
                None
            }
            Stage::Typing | Stage::Unsure => {
                let origin = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent: m.from_agent.clone().unwrap_or_default() };
                let to = m.to_agent.clone().unwrap_or_default();
                if self.tell_typing_unsure(&origin, &to).await { None } else { Some(to) }
            }
        }
    }

    pub(super) async fn tell_typing_unsure(&mut self, origin: &Origin, to: &str) -> bool {
        let text = format!("你寄給「{to}」的信打進它的輸入框時，沒辦法確認有沒有送出。不會自動重打，也不會改由收發室代送。請到它的視窗看一下：字還停在輸入框就按 Enter；它沒收到就再寄一次。");
        if !self.send_back(origin, &text, None, Some(false)).await {
            return false;
        }
        self.record_typed(&origin.id, Stage::Told);
        self.ack_ids(&[origin.id.clone()]).await;
        true
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_owner_typer(&mut self, f: OwnerTyper) {
        self.owner_typer = f;
    }
}
