use super::late::{LateTicket, LATE_WATCH_MS};
use super::*;

const FILE: &str = "launch-late.json";
const MAX: usize = 50;
const KEEP: [&str; 8] = ["id", "requested_by", "name", "profile", "cwd", "partner_id", "first_message", "model"];

#[derive(Default)]
pub struct LateFile {
    lock: Mutex<()>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Entry {
    launch: Value,
    session: String,
    #[serde(default)]
    used: Option<String>,
    until: u64,
}

fn id_of(l: &Value) -> &str {
    l.get("id").and_then(Value::as_str).unwrap_or("")
}

impl Launcher {
    fn late_path(&self) -> PathBuf {
        self.work_dir.join(FILE)
    }

    fn late_edit(&self, edit: impl FnOnce(&mut Vec<Entry>)) -> Vec<Entry> {
        let _one = self.late_file.lock.lock().unwrap_or_else(|e| e.into_inner());
        let path = self.late_path();
        let (mut list, broken) = match crate::json_state::load_or_default::<Vec<Entry>>(&path, "內容壞了", "讀不到") {
            Ok(v) => (v, false),
            Err(e) => {
                self.log.line(&format!("{FILE} ignored: {e}"));
                (vec![], true)
            }
        };
        let before = list.len();
        edit(&mut list);
        if before == 0 && list.is_empty() && !broken {
            return list;
        }
        let saved = if list.is_empty() {
            std::fs::remove_file(&path)
        } else {
            crate::settings::atomic::write(&path, json!(list).to_string().as_bytes(), crate::settings::atomic::SECRET_SETTINGS)
        };
        if let Err(e) = saved {
            self.log.line(&format!("{FILE} save failed: {e}"));
        }
        list
    }

    pub(super) fn keep_late(&self, t: &LateTicket) {
        let launch: serde_json::Map<String, Value> = KEEP.iter().filter_map(|k| t.l.get(*k).filter(|v| !v.is_null()).map(|v| (k.to_string(), v.clone()))).collect();
        let e = Entry { launch: Value::Object(launch), session: t.session.clone(), used: t.used.clone(), until: t.until };
        self.late_edit(|list| {
            list.retain(|x| id_of(&x.launch) != id_of(&t.l));
            list.push(e);
            let over = list.len().saturating_sub(MAX);
            list.drain(..over);
        });
    }

    pub(super) fn drop_late(&self, id: &str) {
        self.late_edit(|list| list.retain(|x| id_of(&x.launch) != id));
    }

    pub fn resume_late(self: &Arc<Self>) {
        let now = now_ms();
        let list = self.late_edit(|list| list.retain(|x| x.until > now && x.until <= now + LATE_WATCH_MS && !id_of(&x.launch).is_empty()));
        for e in list {
            let name = e.launch.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            self.record(&e.launch, "late-resumed", "");
            self.note_opened(&e.launch, Some(e.session.clone()));
            let me = self.clone();
            let t = LateTicket { l: e.launch, name, used: e.used, session: e.session, until: e.until };
            crate::rt::spawn(async move { me.watch_late(t).await });
        }
    }
}
