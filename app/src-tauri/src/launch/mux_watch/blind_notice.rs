//! 終端服務盲區與通知的暫存：記下沒看到的回合、要通知的事、讀出與清掉。
use super::*;

/// 要請後台通知本人的事故檔：偵測到中斷就寫，橋接核心下一輪讀走、呼叫後台成功（或確定不用再試）就刪
pub const NOTICE_FILE: &str = "mux-notice.json";

/// 後台一次最多收幾位（超過會被擋，所以自己夾住）
pub const NOTICE_MAX_COUNT: usize = 100;

/// 連續幾輪看不到終端服務的狀態（mux_snapshot 回 None）就算「監看看不到」：10 輪約 5 分鐘
pub const BLIND_ROUNDS: u32 = 10;

/// 「監看看不到」的通知檔（工作資料夾）：只存時間，後台文字固定
pub const BLIND_FILE: &str = "mux-blind.json";

/// 看得到／看不到的轉變
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlindEvent {
    /// 沒變
    Same,
    /// 剛好連續 BLIND_ROUNDS 輪看不到：寫紀錄、發一次通知
    Became,
    /// 看不到之後又看得到了：寫一行恢復
    Recovered,
}

/// 連續看不到幾輪（純邏輯，好測）
#[derive(Debug, Default)]
pub struct Blind {
    pub(super) misses: u32,
    pub(super) blind: bool,
}

impl Blind {
    /// 這一輪看不看得到（不用終端服務的情況，呼叫端不要叫）
    pub fn step(&mut self, seen: bool) -> BlindEvent {
        if seen {
            self.misses = 0;
            return if std::mem::take(&mut self.blind) { BlindEvent::Recovered } else { BlindEvent::Same };
        }
        self.misses = self.misses.saturating_add(1);
        if !self.blind && self.misses >= BLIND_ROUNDS {
            self.blind = true;
            return BlindEvent::Became;
        }
        BlindEvent::Same
    }
}

/// 排一則「監看看不到終端服務」的通知（只存時間）
pub fn queue_blind(work_dir: &Path, now_ms: u64) {
    if work_dir.as_os_str().is_empty() {
        return;
    }
    // 通知（不是信件）：純狀態
    let _ = crate::settings::atomic::write(&work_dir.join(BLIND_FILE), serde_json::json!({ "at": now_ms }).to_string().as_bytes(), crate::settings::atomic::STATE);
}

/// 排著的「監看看不到」通知的時間；沒有或壞掉回 None（壞檔順手刪掉）
pub fn read_blind(work_dir: &Path) -> Option<u64> {
    let f = work_dir.join(BLIND_FILE);
    let text = std::fs::read_to_string(&f).ok()?;
    let at = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|v| v.get("at").and_then(serde_json::Value::as_u64));
    if at.is_none() {
        let _ = std::fs::remove_file(&f);
    }
    at
}

pub fn clear_blind(work_dir: &Path) {
    let _ = std::fs::remove_file(work_dir.join(BLIND_FILE));
}

/// 排一則通知：只存人數與有沒有接回，不存夥伴名字（後台文字固定）
pub fn queue_notice(work_dir: &Path, count: usize, resumed: bool, now_ms: u64) {
    if work_dir.as_os_str().is_empty() {
        return;
    }
    // 0＝服務裡沒有夥伴（只通知服務停了）。還有一則有夥伴的通知在排隊（重試中）時，不拿 0 蓋掉它（西川二審 A）
    if count == 0 && read_notice(work_dir).is_some_and(|(n, _, _)| n > 0) {
        return;
    }
    let body = serde_json::json!({ "count": count.min(NOTICE_MAX_COUNT), "resumed": resumed, "at": now_ms });
    // 通知（不是信件）：純狀態
    let _ = crate::settings::atomic::write(&work_dir.join(NOTICE_FILE), body.to_string().as_bytes(), crate::settings::atomic::STATE);
}

/// 讀排著的通知：（人數, 有沒有接回, 事故時間）；沒有或壞掉的檔回 None（壞檔順手刪掉）
pub fn read_notice(work_dir: &Path) -> Option<(usize, bool, u64)> {
    let f = work_dir.join(NOTICE_FILE);
    let text = std::fs::read_to_string(&f).ok()?;
    let v: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => {
            let _ = std::fs::remove_file(&f);
            return None;
        }
    };
    let count = v.get("count").and_then(serde_json::Value::as_u64)? as usize;
    let resumed = v.get("resumed").and_then(serde_json::Value::as_bool)?;
    Some((count.min(NOTICE_MAX_COUNT), resumed, v.get("at").and_then(serde_json::Value::as_u64).unwrap_or(0)))
}

pub fn clear_notice(work_dir: &Path) {
    let _ = std::fs::remove_file(work_dir.join(NOTICE_FILE));
}

pub fn queue_incident(work_dir: &Path, inc: &super::Incident, now_ms: u64) {
    if !inc.crash_only {
        return queue_notice(work_dir, inc.partners.len(), inc.resume, now_ms);
    }
    let left_out: &[super::Member] = if inc.resume { &inc.cooling } else { &[] };
    let told: Vec<String> = inc.partners.iter().filter(|m| !left_out.contains(m)).map(|m| m.label.clone()).collect();
    queue_crash_notice(work_dir, &told, inc.resume, now_ms);
}

fn queue_crash_notice(work_dir: &Path, names: &[String], resumed: bool, now_ms: u64) {
    if work_dir.as_os_str().is_empty() || names.is_empty() {
        return;
    }
    let mut all = read_crash_names(work_dir);
    if let Some((_, was_resumed, _)) = read_notice(work_dir).filter(|(_, _, at)| now_ms.saturating_sub(*at) < super::RESUME_GAP_MS) {
        if all.is_empty() {
            return;
        }
        if was_resumed != resumed {
            all.clear();
        }
    } else {
        all.clear();
    }
    all.extend(names.iter().filter(|n| !all.contains(n)).cloned().collect::<Vec<_>>());
    all.truncate(NOTICE_MAX_COUNT);
    let body = serde_json::json!({ "count": all.len(), "resumed": resumed, "at": now_ms, "names": all });
    let _ = crate::settings::atomic::write(&work_dir.join(NOTICE_FILE), body.to_string().as_bytes(), crate::settings::atomic::STATE);
}

pub fn read_crash_names(work_dir: &Path) -> Vec<String> {
    let read = || serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(work_dir.join(NOTICE_FILE)).ok()?).ok();
    read().and_then(|v| Some(v.get("names")?.as_array()?.iter().filter_map(|n| n.as_str().map(String::from)).collect())).unwrap_or_default()
}

impl Watch {
    pub fn unseen(&self, reason: Option<String>, program_missing: bool, counts: (usize, usize)) -> Option<String> {
        reason.filter(|_| !(program_missing && self.never_used(counts)))
    }

    pub fn never_used(&self, counts: (usize, usize)) -> bool {
        self.seen.is_none() && !self.dropped_by_reboot && self.lost.is_empty() && counts == (0, 0)
    }
}
