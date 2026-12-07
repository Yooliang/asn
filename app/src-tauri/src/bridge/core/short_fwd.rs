//! 內容不符的短版退路（#2945）：同一類「內容和原信不一致」（body_mismatch）連續被擋到換輪上限時，
//! 橋不再把同一份全文原樣重送，改交短版：抬頭、寄件人行、要回信行（都是橋組信時產生的那幾行，原樣取用）＋
//! 一行「內文沒辦法原樣轉交，原文在：<檔案>」＋往來記錄行。原文（跳脫後的全文，不截短）寫到 handoff 底下的 `full-mail/` 資料夾。
//! 短版一樣經 hook 整封核對；短版還是被擋就照現狀走（連換輪上限、停手、逾時），不另做機制。
//! 只管個人信；群組訊息沒有這份來源，照舊。原文替換（exact）生效時不走這裡。
use super::*;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// 原文檔放在 handoff 底下的這個資料夾（往來記錄是 handoff 底下的 `.md`，這裡放 `.txt`，不混在一起）
pub const ORIGINAL_DIR: &str = "full-mail";
/// 原文檔留幾天
pub const ORIGINAL_KEEP: Duration = Duration::from_secs(7 * 24 * 3600);
/// 短版裡那一行的開頭（後面接檔案路徑）
pub const SHORT_LINE: &str = "內文沒辦法原樣轉交，原文在：";

/// 組信時的兩段：內文之前的全部（抬頭、說明行、延遲說明）與跳脫後的內文（含附件提示行）。只在記憶體，數量有上限
#[derive(Default)]
pub(in crate::bridge) struct ShortBook {
    src: crate::key_tables::MailIdTable<(String, String)>,
    /// 已經改交過短版的編號：只改一次
    done: crate::key_tables::MailIdSet,
}

impl ShortBook {
    pub(in crate::bridge) fn note(&mut self, id: &str, pre_body: String, body: String) {
        if self.src.len() >= 400 {
            self.src.clear();
        }
        self.src.insert(id.to_string(), (pre_body, body));
    }

    pub(in crate::bridge) fn forget(&mut self, id: &str) {
        self.src.remove(id);
        self.done.remove(id);
    }
}

/// 原文檔檔名：信件編號是 UUID 就用它，否則用編號的雜湊；絕不放使用者可控的字元
pub fn original_file_name(id: &str) -> String {
    if crate::attach::is_uuid(id) {
        format!("{}.txt", id.to_ascii_lowercase())
    } else {
        format!("{}.txt", &crate::hex_lower::sha256_hex(id.as_bytes())[..32])
    }
}

/// 順手清：超過保留天數的原文檔刪掉（只動這個資料夾裡的檔案）
pub fn prune_old(dir: &Path, now: SystemTime, keep: Duration) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > keep);
        if old && e.path().is_file() {
            let _ = std::fs::remove_file(e.path()); // 刪不掉下次再清，不影響轉交
        }
    }
}

impl Core {
    /// 順手清過期的原文檔（跟著內文檔、已套用紀錄一起清的時機）
    pub(super) fn prune_original_files(&self) {
        prune_old(&self.cfg.handoff_dir.join(ORIGINAL_DIR), SystemTime::now(), ORIGINAL_KEEP);
    }

    /// 這一封信的轉交文字換成短版（原文寫檔）。回 true＝換了；信已經送出過、不是個人信、沒有來源、已經換過、原文檔寫不進去都回 false
    pub(super) fn short_swap(&mut self, id: &str) -> bool {
        if self.exact_active() || self.rotate.short.done.contains(id) {
            return false;
        }
        let Some(i) = self.idx(id) else { return false };
        let p = &self.pending[i];
        // 已經送出過的信不改（SENT 之後狀態就不是轉交中；原文替換的已套用紀錄也算送出過）
        if p.state != State::Forwarding || p.room.is_some() || super::forward_gate::read_applied(&self.cfg.work_dir, id).is_some() {
            return false;
        }
        let target_id = p.target_id.clone();
        let Some((pre_body, body)) = self.rotate.short.src.get(id).cloned() else { return false };
        let Some((to, _)) = self.fwd_text.get(id).cloned() else { return false };
        let file: PathBuf = self.cfg.handoff_dir.join(ORIGINAL_DIR).join(original_file_name(id));
        if let Err(e) = file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| crate::settings::atomic::write(&file, body.as_bytes(), crate::settings::atomic::STATE)) {
            self.log.line(&format!("short-forward id={id}: cannot save the original ({e}), keeping the full text"));
            return false;
        }
        let short = self.with_path_line(format!("{pre_body}{SHORT_LINE}{}", file.display()), target_id.as_ref());
        let short = super::forward_gate::ensure_head_id(&short, id);
        self.fwd_text.insert(id.into(), (to, short));
        self.rotate.short.done.insert(id.to_string());
        self.log.line(&format!("short-forward id={id}: body mismatch {} times in a row, switching to the short version (original saved, {} bytes)", super::rotate::ROTATE_AFTER, body.len()));
        true
    }
}
