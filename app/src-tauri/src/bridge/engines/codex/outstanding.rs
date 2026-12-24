use super::Inner;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{atomic::Ordering, Arc};

const FILE: &str = "codex-outstanding.json";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct Out {
    pub thread_id: String,
    pub name: String,
    pub t0: u64,
    #[serde(skip)]
    pub warned: bool,
    #[serde(default)]
    pub told_held: bool,
    #[serde(skip)]
    pub closed_at: Option<u64>,
}

fn text<'a>(list: impl Iterator<Item = (&'a String, &'a Out)>) -> String {
    let mut rows: Vec<(&String, &Out)> = list.collect();
    rows.sort_by_key(|(id, o)| (o.t0, *id));
    serde_json::json!(rows).to_string()
}

fn save(file: &Path, text: &str) -> Result<(), String> {
    crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::QUEUE).map(|_| ()).map_err(|e| e.to_string())
}

fn load(file: &Path) -> Result<Vec<(String, Out)>, String> {
    match std::fs::read(file) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

impl Inner {
    fn outstanding_file(&self) -> PathBuf {
        self.ctx.work_dir.join(FILE)
    }

    pub(super) fn save_outstanding(&self) {
        let now = text(self.outstanding.lock().unwrap().iter());
        let mut saved = self.saved.lock().unwrap();
        if *saved == now {
            return;
        }
        match save(&self.outstanding_file(), &now) {
            Ok(()) => *saved = now,
            Err(e) => self.once("outstanding-save", format!("等 Codex 回覆的信存不進工作資料夾，重開後會對不上：{e}")),
        }
    }

    pub(super) fn restore_outstanding(self: &Arc<Self>) {
        let list = load(&self.outstanding_file()).unwrap_or_else(|e| {
            self.ctx.log(format!("等 Codex 回覆的信讀不回來：{e}"));
            vec![]
        });
        if !list.is_empty() && self.usable.load(Ordering::SeqCst) {
            self.ctx.log(format!("重開前等 Codex 回覆的信 {} 封，接著等", list.len()));
            self.outstanding.lock().unwrap().extend(list);
            self.start_polling();
        }
    }
}
