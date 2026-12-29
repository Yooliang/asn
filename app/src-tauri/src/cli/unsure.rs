use super::upload::Item;
use crate::hex_lower::sha256_hex;
use std::path::{Path, PathBuf};

pub const KEEP_MS: u64 = 10 * 60 * 1000;
pub const MAYBE_SENT: &str = "這封信可能已經送到了。要重寄的話，十分鐘內照原樣再跑一次同一個指令，對方只會收到一份。";
pub const MAYBE_POSTED: &str = "這則可能已經貼出去了。要重貼的話，十分鐘內照原樣再跑一次同一個指令，群組裡只會有一則。";
pub const MAYBE_ASKED: &str = "確認請求可能已經送出去了。要再送的話，十分鐘內照原樣再跑一次同一個指令，群組裡只會有一張。";
pub const MAYBE_CARD: &str = "執行卡請求可能已經開了。照原樣再跑一次同一個指令，已經開過就會告訴你那一張的短碼，不會再開一張。";

pub struct Unsure {
    file: PathBuf,
    pub client_id: String,
    pub files: Option<Vec<String>>,
    pub existed: bool,
}

pub fn mark_name(parts: &[&str], items: &[Item]) -> String {
    let mut all: Vec<String> = parts.iter().map(|p| sha256_hex(p.as_bytes())).collect();
    all.extend(items.iter().flat_map(|i| [sha256_hex(i.name.as_bytes()), sha256_hex(&i.bytes)]));
    sha256_hex(all.join("\n").as_bytes())
}

fn read(file: &Path, now: u64) -> Option<(String, Vec<String>)> {
    let text = std::fs::read_to_string(file).ok()?;
    let mut lines = text.lines();
    let at: u64 = lines.next()?.parse().ok()?;
    let ids: Vec<String> = lines.map(str::to_string).collect();
    let fresh = now >= at && now - at < KEEP_MS && !ids.is_empty() && ids.iter().all(|i| crate::attach::is_uuid(i));
    fresh.then(|| (ids[0].clone(), ids[1..].to_vec()))
}

fn drop_mark(file: &Path) {
    if let Err(e) = std::fs::remove_file(file) {
        if e.kind() != std::io::ErrorKind::NotFound {
            elog!("寄信記號檔刪不掉（{e}）：十分鐘內寄一模一樣的信，會被當成同一封");
        }
    }
}

impl Unsure {
    pub fn find(work_dir: &Path, mark: &str, now: u64) -> Self {
        let file = work_dir.join("unsure").join(mark);
        let (client_id, files, existed) = match read(&file, now) {
            Some((id, files)) => (id, Some(files), true),
            None => (crate::relay::new_client_id(), None, false),
        };
        Self { file, client_id, files, existed }
    }

    pub fn keep(&self, files: &[String], now: u64) -> bool {
        let Some(dir) = self.file.parent() else { return false };
        for old in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if read(&old.path(), now).is_none() {
                drop_mark(&old.path());
            }
        }
        let text = [&[now.to_string(), self.client_id.clone()], files].concat().join("\n");
        std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&self.file, text)).is_ok()
    }

    pub fn done(&self) {
        drop_mark(&self.file);
    }

    pub fn clear_if_new(&self) {
        if !self.existed {
            self.done();
        }
    }

    pub fn clear_if_rejected(&self, e: &str) {
        let status: Option<u16> = e.split(" HTTP ").nth(1).and_then(|r| r.split_whitespace().next()).and_then(|n| n.parse().ok());
        if !self.existed && matches!(status, Some(400..=499)) && status != Some(408) {
            self.done();
        }
    }
}

pub fn no_answer(e: &str) -> bool {
    crate::relay::is_transient_api_err(e) && !e.contains(" HTTP 429")
}
