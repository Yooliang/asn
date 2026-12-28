use crate::attach::is_uuid;
use crate::file_lock::try_exclusive;
use std::fs::File;
use std::path::{Path, PathBuf};

pub const MAYBE_USED: &str = "主持人可能已經同意，放行也可能已經記成用掉。晚點照原樣再查一次，會拿到同一個結果；沒看到 approved 之前不要做。";

pub struct GrantAsk {
    pub client_id: Option<String>,
    kept: Option<(File, PathBuf)>,
}

fn kept_id(file: &Path) -> Option<String> {
    match std::fs::read_to_string(file) {
        Ok(text) => is_uuid(&text).then_some(text),
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                elog!("上次查放行的編號讀不出來（{e}）：上次沒等到回應的話，這次會說已經用過");
            }
            None
        }
    }
}

fn keep(work_dir: &Path, file: PathBuf, new_id: &str) -> std::io::Result<Option<(String, File, PathBuf)>> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let Some(lock) = try_exclusive(&work_dir.join("confirms.lock"))? else { return Ok(None) };
    let id = match kept_id(&file) {
        Some(id) => id,
        None => {
            std::fs::write(&file, new_id)?;
            new_id.to_string()
        }
    };
    Ok(Some((id, lock, file)))
}

impl GrantAsk {
    pub fn begin(work_dir: &Path, asked_dir: &Path, confirm_id: &str, peek: bool) -> Self {
        let file = asked_dir.join(confirm_id.to_ascii_lowercase());
        if peek {
            return Self { client_id: kept_id(&file), kept: None };
        }
        let new_id = crate::relay::new_client_id();
        match keep(work_dir, file, &new_id) {
            Ok(Some((id, lock, file))) => Self { client_id: Some(id), kept: Some((lock, file)) },
            Ok(None) => Self { client_id: Some(new_id), kept: None },
            Err(e) => {
                elog!("這次查放行沒記下編號（{e}）：沒等到回應的話，再查會說已經用過");
                Self { client_id: Some(new_id), kept: None }
            }
        }
    }

    pub fn is_kept(&self) -> bool {
        self.kept.is_some()
    }

    pub fn answered(self) -> std::io::Result<()> {
        match &self.kept {
            Some((_, file)) => std::fs::write(file, "").or_else(|_| std::fs::remove_file(file)),
            None => Ok(()),
        }
    }
}
