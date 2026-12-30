use super::*;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;

pub(super) const FILE: &str = "late-launches.json";
const FIELDS: [&str; 8] = ["id", "requested_by", "profile", "name", "cwd", "model", "first_message", "partner_id"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Kept {
    session: String,
    used: Option<String>,
    until: u64,
    launch: Value,
}

#[derive(Debug)]
enum Unread {
    Broken(String),
    Locked(String),
}

impl std::fmt::Display for Unread {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Unread::Broken(why) => write!(f, "broken: {why}"),
            Unread::Locked(why) => write!(f, "unreadable: {why}"),
        }
    }
}

fn read(file: &Path) -> Result<Vec<Kept>, Unread> {
    match std::fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| Unread::Broken(format!("line {} column {}", e.line(), e.column()))),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(vec![]),
        Err(e) if e.kind() == ErrorKind::InvalidData => Err(Unread::Broken(e.kind().to_string())),
        Err(e) => Err(Unread::Locked(e.to_string())),
    }
}

fn update(file: &Path, change: impl FnOnce(&mut Vec<Kept>)) -> Result<(), String> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let before = match read(file) {
        Ok(rows) => Some(rows),
        Err(Unread::Broken(_)) => None,
        Err(e) => return Err(e.to_string()),
    };
    let mut rows = before.clone().unwrap_or_default();
    change(&mut rows);
    if before.as_ref() != Some(&rows) {
        let text = serde_json::to_string(&rows).map_err(|e| e.to_string())?;
        atomic::write(file, text.as_bytes(), atomic::SECRET_SETTINGS).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn is_launch(row: &Kept, id: &str) -> bool {
    row.launch.get("id").and_then(Value::as_str) == Some(id)
}

impl Launcher {
    fn late_file(&self) -> PathBuf {
        self.work_dir.join(FILE)
    }

    pub(super) fn keep_late(&self, l: &Value, used: Option<&str>, session: &str) -> u64 {
        let now = now_ms();
        let until = now + late::LATE_WATCH_MS;
        let launch: Value = FIELDS.iter().filter_map(|k| Some((k.to_string(), l.get(*k)?.clone()))).collect::<serde_json::Map<_, _>>().into();
        let row = Kept { session: session.into(), used: used.map(String::from), until, launch };
        let saved = update(&self.late_file(), |rows| {
            rows.retain(|r| r.until > now && r.session != row.session);
            rows.push(row);
        });
        if let Err(e) = saved {
            self.log.line(&format!("{FILE} save failed: {e}"));
        }
        until
    }

    pub(super) fn forget_late(&self, id: &str) {
        self.resumed.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        if let Err(e) = update(&self.late_file(), |rows| rows.retain(|r| !is_launch(r, id))) {
            self.log.line(&format!("{FILE} forget failed: {e}"));
        }
    }

    pub(super) fn is_resumed(&self, l: &Value) -> bool {
        let id = l.get("id").and_then(Value::as_str).unwrap_or("");
        self.resumed.lock().unwrap_or_else(|e| e.into_inner()).contains(id)
    }

    pub(super) async fn report_still_waiting(&self, l: &Value) {
        let name = l.get("name").and_then(Value::as_str).unwrap_or("");
        self.report_gave_up(l, name, None, &stuck::Watch::default(), true).await;
    }

    pub fn resume_late(self: &Arc<Self>) {
        let now = now_ms();
        let rows = match read(&self.late_file()) {
            Ok(rows) => rows,
            Err(e) => return self.log.line(&format!("{FILE} {e}")),
        };
        for Kept { session, used, until, launch: l } in rows {
            let field = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            self.resumed.lock().unwrap_or_else(|e| e.into_inner()).insert(field("id"));
            self.note_opened(&l, Some(session.clone()));
            self.inherit_again(&l, &session);
            self.record(&l, "late-resumed", "");
            let ticket = late::LateTicket { name: field("name"), l, used, session, until: until.min(now + late::LATE_WATCH_MS) };
            let me = self.clone();
            crate::rt::spawn(async move { me.watch_late(ticket).await });
        }
    }
}
