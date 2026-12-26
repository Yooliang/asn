use super::*;
use std::path::Path;

const FILE: &str = "first-lines.json";
const KEEP_MS: u64 = 24 * 60 * 60 * 1000;
const PRIVATE_QUEUE: crate::settings::atomic::Opts = crate::settings::atomic::SECRET_SETTINGS;
const GAVE_UP: &str = "等了一天都沒辦法把第一句話交給新夥伴，已經放棄。請到對話裡再說一次。";

#[derive(Default)]
pub(super) struct FirstLines {
    items: Vec<Value>,
    file: PathBuf,
    unreadable: Option<String>,
}

fn read(file: &Path) -> Result<Vec<Value>, String> {
    match std::fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("line {} column {}", e.line(), e.column())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

impl FirstLines {
    pub(super) fn load(work_dir: &Path) -> FirstLines {
        let file = work_dir.join(FILE);
        let (items, unreadable) = match read(&file) {
            Ok(items) => (items, None),
            Err(why) => (vec![], Some(why)),
        };
        FirstLines { items, file, unreadable }
    }

    fn save(&self) -> std::io::Result<()> {
        if self.items.is_empty() {
            return match std::fs::remove_file(&self.file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        crate::settings::atomic::write(&self.file, Value::Array(self.items.clone()).to_string().as_bytes(), PRIVATE_QUEUE)
    }

    pub(super) fn letters(&self) -> Vec<Value> {
        self.items.clone()
    }

    fn put(&mut self, item: Value) -> std::io::Result<()> {
        self.items.retain(|x| x["id"] != item["id"]);
        self.items.push(item);
        self.save()
    }

    fn take(&mut self, ids: &[String]) -> std::io::Result<()> {
        let before = self.items.len();
        self.items.retain(|x| !ids.iter().any(|id| x["id"] == id.as_str()));
        if self.items.len() == before { Ok(()) } else { self.save() }
    }

    fn overdue(&self, now: u64, busy: &[Pending]) -> Vec<Value> {
        self.items.iter().filter(|x| !busy.iter().any(|p| x["id"] == p.id.as_str()) && now.saturating_sub(x["at"].as_u64().unwrap_or(0)) > KEEP_MS).cloned().collect()
    }
}

impl Core {
    pub(super) fn keep_first_line(&mut self, ev: &Launched, body: &str) {
        let to = ev.partner_id.as_ref().unwrap_or(&ev.name);
        let item = json!({ "id": ev.id, "from_node": ev.requested_by, "to_agent": to, "body": body, "trust": "owner", "created_at": crate::timeutil::iso_secs(self.now as i64), "at": self.now });
        if let Err(e) = self.first_lines.put(item) {
            self.log.line(&format!("first line of launch {} not saved: {e}", ev.id));
        }
    }

    pub(super) fn first_line_done(&mut self, ids: &[String]) {
        if let Err(e) = self.first_lines.take(ids) {
            self.log.line(&format!("first line list not saved: {e}"));
        }
    }

    pub(super) async fn drop_overdue_first_lines(&mut self) {
        if let Some(why) = self.first_lines.unreadable.take() {
            self.log.line(&format!("{FILE} unreadable, ignored: {why}"));
        }
        for x in self.first_lines.overdue(self.now, &self.pending) {
            let Some(m) = Mail::from_json(&x) else { continue };
            self.log.line(&format!("first line of launch {} not delivered in a day: given up", m.id));
            self.send_back(&Origin { id: m.id.clone(), from_node: m.from_node, from_agent: String::new() }, GAVE_UP, None, Some(false)).await;
            self.first_line_done(&[m.id]);
        }
    }
}
