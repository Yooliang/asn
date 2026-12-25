#![cfg_attr(not(test), allow(dead_code))]
use super::claude_screen::{status_code, ClaudeScreenKind};
use crate::key_tables::{TermIdSet, TermIdTable};

pub const ENV_SCREEN_WATCH: &str = "ASN_SCREEN_WATCH";
user_off_switch!();

pub fn enabled(value: Option<&str>) -> bool {
    value != Some("0")
}

pub fn check_allowed(env_on: bool, user_off: bool) -> Result<(), String> {
    if env_on && !user_off {
        Ok(())
    } else {
        Err("這個功能沒有開啟".into())
    }
}
pub fn require_enabled(value: Option<&str>) -> Result<(), String> {
    check_allowed(enabled(value), user_off())
}

pub const TICK_MS: u64 = 5_000;
const FREQUENT_MS: u64 = 5_000;
const SLOW_MS: u64 = 60_000;
const MAX_READS_PER_MIN: u32 = 30;
const MINUTE_MS: u64 = 60_000;
const WAKE_WINDOWS: usize = 2;
const WAKE_WITHIN_MS: u64 = 60_000;
const WAKE_COOLDOWN_MS: u64 = 60_000;
const MAX_BACKOFF_MS: u64 = 300_000;
const SKIP_RETRY_MS: u64 = 10_000;
const BACKOFF_LOG_MS: u64 = 60_000;
pub(super) const PAUSE_BELOW_BYTES: u64 = 3 * 1024 * 1024 * 1024;
const REPORT_EVERY_MS: u64 = 600_000;
const EARLY_MS: u64 = 600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pace {
    Frequent,
    Slow,
}

impl Pace {
    fn interval(self) -> u64 {
        match self {
            Pace::Frequent => FREQUENT_MS,
            Pace::Slow => SLOW_MS,
        }
    }
}

pub fn pace_of(mod_state: Option<&str>) -> Pace {
    if mod_state == Some("idle") {
        Pace::Slow
    } else {
        Pace::Frequent
    }
}

pub fn window_pace(changing: bool, word: impl Fn(&str, &str) -> Option<String>) -> Pace {
    if changing || word(crate::bridge::roster::SCREEN_DIR, "code").as_deref() == Some(status_code(ClaudeScreenKind::SwitchModel)) {
        Pace::Frequent
    } else {
        pace_of(word("status", "state").as_deref())
    }
}

pub fn backoff_line(id: &str, fails: u32, wait_ms: u64) -> String {
    format!("讀畫面 {id} 連續失敗 {fails} 次，下次在 {} 秒後", wait_ms / 1000)
}

/// 還沒有 session 檔的視窗過了前期、不再讀畫面時寫進紀錄的一行（每扇只寫一次）
pub fn early_stop_line(id: &str) -> String {
    format!("讀畫面 {id} 沒有對話紀錄檔，已超過 {} 分鐘，不再讀這扇視窗的畫面", EARLY_MS / 60_000)
}

struct Asking {
    code: Option<&'static str>,
    since: u64,
}

#[derive(Default)]
pub struct Schedule {
    next_at: TermIdTable<u64>,
    fails: TermIdTable<u32>,
    /// 每扇視窗最近一次讀失敗的時間（成功或視窗關了就忘記）
    failed_at: TermIdTable<u64>,
    last_wake: Option<u64>,
    first_seen: TermIdTable<u64>,
    asking: TermIdTable<Asking>,
    early_stopped: TermIdSet,
    window_start: u64,
    window_reads: u32,
    reads: u64,
    failed: u64,
    capped: u64,
    paused: u64,
    reported_at: u64,
}

impl Schedule {
    pub fn early(&mut self, id: &str, now: u64, current: &[&str]) -> bool {
        self.first_seen.retain(|k, _| current.contains(&k.as_str()));
        let first = *self.first_seen.entry(id.to_string()).or_insert(now);
        self.asking.retain(|k, _| current.contains(&k.as_str()));
        now.saturating_sub(first) < EARLY_MS || self.asking.get(id).is_some_and(|a| a.code.is_some() || now.saturating_sub(a.since) < EARLY_MS)
    }

    pub fn note_asking(&mut self, id: &str, code: Option<&'static str>, now: u64) {
        if self.asking.get(id).and_then(|a| a.code) != code {
            self.asking.insert(id.to_string(), Asking { code, since: now });
        }
    }

    pub fn early_pace(&self, id: &str, now: u64) -> Pace {
        let recent = |at: &u64| now.saturating_sub(*at) < EARLY_MS;
        if self.first_seen.get(id).is_some_and(recent) || self.asking.get(id).is_some_and(|a| recent(&a.since)) {
            Pace::Frequent
        } else {
            Pace::Slow
        }
    }

    pub fn early_stopped(&mut self, id: &str, current: &[&str]) -> Option<String> {
        self.early_stopped.retain(|k| current.contains(&k.as_str()));
        self.early_stopped.insert(id.to_string()).then(|| early_stop_line(id))
    }

    /// 到目前為止被每分鐘配額擋掉的輪數（累計到下次寫統計行歸零；cli-gate 統計用它算每一輪的差）
    pub fn capped_total(&self) -> u64 {
        self.capped
    }

    /// 這一輪要讀哪幾扇。`windows`＝（編號, 頻率）；`free_bytes` 讀不到（None）就不靠它判斷。
    /// 最久沒讀的排前面，所以總量不夠時大家輪流，不會一直讀前面幾扇
    pub fn due(&mut self, now: u64, windows: &[(String, Pace)], free_bytes: Option<u64>) -> Vec<String> {
        self.next_at.retain(|id, _| windows.iter().any(|(w, _)| w == id));
        self.fails.retain(|id, _| windows.iter().any(|(w, _)| w == id));
        self.failed_at.retain(|id, _| windows.iter().any(|(w, _)| w == id));
        if free_bytes.is_some_and(|b| b < PAUSE_BELOW_BYTES) {
            self.paused += 1;
            return Vec::new();
        }
        if now.saturating_sub(self.window_start) >= MINUTE_MS {
            self.window_start = now;
            self.window_reads = 0;
        }
        // 閒置時排在一分鐘後的下一次，開始工作後要提早：權限提示就出現在這時候。讀失敗退避中的不動
        for (id, pace) in windows {
            if !self.fails.contains_key(id) {
                if let Some(at) = self.next_at.get_mut(id) {
                    *at = (*at).min(now + pace.interval());
                }
            }
        }
        let mut ready: Vec<(u64, &String)> = windows.iter().map(|(id, _)| (self.next_at.get(id).copied().unwrap_or(0), id)).filter(|(at, _)| *at <= now).collect();
        ready.sort();
        let room = MAX_READS_PER_MIN.saturating_sub(self.window_reads) as usize;
        if ready.len() > room {
            self.capped += 1;
        }
        let picked: Vec<String> = ready.into_iter().take(room).map(|(_, id)| id.clone()).collect();
        self.window_reads += picked.len() as u32;
        self.reads += picked.len() as u64;
        picked
    }

    /// 讀完回報。成功照頻率排下一次；失敗依連續失敗次數加倍退避，不重試。
    /// 失敗後要等 60 秒以上時回一行紀錄（呼叫端寫進 ui.log），否則回 None
    pub fn done(&mut self, id: &str, pace: Pace, ok: bool, now: u64) -> Option<String> {
        if ok {
            self.fails.remove(id);
            self.failed_at.remove(id);
            self.next_at.insert(id.to_string(), now + pace.interval());
            return None;
        }
        self.failed += 1;
        self.failed_at.insert(id.to_string(), now);
        let n = self.fails.entry(id.to_string()).or_insert(0);
        *n = n.saturating_add(1);
        let fails = *n;
        let wait = pace.interval().saturating_mul(1u64 << fails.min(16)).min(MAX_BACKOFF_MS);
        self.next_at.insert(id.to_string(), now + wait);
        (wait >= BACKOFF_LOG_MS).then(|| backoff_line(id, fails, wait))
    }

    /// 這一次讀畫面被暫停略過（終端服務剛逾時，指令根本沒送出）：不算讀失敗，不累計、不退避加倍、不觸發「好幾扇讀不到」，
    /// 只是稍後再排一次，所以服務恢復後權限提示的通知不會被延遲
    pub fn skipped(&mut self, id: &str, now: u64) {
        self.next_at.insert(id.to_string(), now + SKIP_RETRY_MS);
    }

    /// 該不該請終端服務監看馬上重看一次（#1887）：`WAKE_WITHIN_MS` 內有 `WAKE_WINDOWS` 扇以上的視窗讀失敗才算；
    /// 只有一扇失敗不算。叫過之後 `WAKE_COOLDOWN_MS` 內不再叫（這一輪的失敗只叫一次）。回 true 時呼叫端去要求重看
    pub fn take_wake(&mut self, now: u64) -> bool {
        if self.last_wake.is_some_and(|t| now.saturating_sub(t) < WAKE_COOLDOWN_MS) {
            return false;
        }
        let recent = self.failed_at.values().filter(|&&t| now.saturating_sub(t) <= WAKE_WITHIN_MS).count();
        let wake = recent >= WAKE_WINDOWS;
        if wake {
            self.last_wake = Some(now);
        }
        wake
    }

    /// 該寫開銷紀錄時回一行（累計值），之後歸零
    pub fn report(&mut self, now: u64, windows: usize) -> Option<String> {
        if self.reported_at == 0 {
            self.reported_at = now;
            return None;
        }
        if now.saturating_sub(self.reported_at) < REPORT_EVERY_MS {
            return None;
        }
        let secs = now.saturating_sub(self.reported_at) / 1000;
        let line = format!("screen-watch secs={secs} windows={windows} reads={} failed={} capped={} paused={}", self.reads, self.failed, self.capped, self.paused);
        self.reported_at = now;
        (self.reads, self.failed, self.capped, self.paused) = (0, 0, 0, 0);
        Some(line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FREE: Option<u64> = Some(8 * 1024 * 1024 * 1024);
    const NOW: u64 = 1_000_000;

    fn w(n: usize, pace: Pace) -> Vec<(String, Pace)> {
        (0..n).map(|i| (format!("w{i}"), pace)).collect()
    }

    #[test]
    fn 各平台預設開_只有剛好_0_才關_打錯字不會悄悄關掉() {
        for v in [None, Some(""), Some("1"), Some("true"), Some("11"), Some(" 0"), Some("00")] {
            assert!(enabled(v), "{v:?}");
        }
        assert!(!enabled(Some("0")));
    }

    #[test]
    fn 環境變數關或設定頁關_權限命令都回錯() {
        assert!(check_allowed(true, false).is_ok());
        assert!(check_allowed(false, false).is_err());
        assert!(check_allowed(true, true).is_err());
        assert!(check_allowed(false, true).is_err());
    }

    #[test]
    fn _7904_閒置的視窗_切換還沒做完或停在切換模型那一問就照一般頻率讀() {
        let pace = |changing: bool, state: Option<&str>, code: Option<&str>| {
            window_pace(changing, |dir, key| match (dir, key) {
                ("status", "state") => state.map(String::from),
                (crate::bridge::roster::SCREEN_DIR, "code") => code.map(String::from),
                other => panic!("{other:?}"),
            })
        };
        assert_eq!(pace(false, None, None), Pace::Frequent, "沒有外掛狀態檔");
        assert_eq!(pace(false, Some("idle"), None), Pace::Slow);
        assert_eq!(pace(true, Some("idle"), None), Pace::Frequent, "Claude 可能停下來問");
        assert_eq!(pace(false, Some("idle"), Some("switch_model")), Pace::Frequent, "回答之後名單要馬上跟著收");
        assert_eq!(pace(false, Some("idle"), Some("usage_limit")), Pace::Slow, "額度用完會停很久，照舊慢慢讀");
        assert_eq!(pace(false, Some("busy"), None), Pace::Frequent);
    }

    #[test]
    fn 閒置才放慢_沒有外掛或狀態不明照一般頻率() {
        assert_eq!(pace_of(Some("idle")), Pace::Slow);
        for s in [None, Some("busy"), Some("waiting_user"), Some("怪東西")] {
            assert_eq!(pace_of(s), Pace::Frequent);
        }
    }

    #[test]
    fn 依頻率排下一次() {
        let mut s = Schedule::default();
        let ws = vec![("忙".to_string(), Pace::Frequent), ("閒".to_string(), Pace::Slow)];
        assert_eq!(s.due(NOW, &ws, FREE).len(), 2);
        s.done("忙", Pace::Frequent, true, NOW);
        s.done("閒", Pace::Slow, true, NOW);
        assert!(s.due(NOW + 4_999, &ws, FREE).is_empty());
        assert_eq!(s.due(NOW + 5_000, &ws, FREE), vec!["忙"]);
        s.done("忙", Pace::Frequent, true, NOW + 5_000);
        assert_eq!(s.due(NOW + 60_000, &ws, FREE).len(), 2, "閒置的一分鐘才讀");
    }

    #[test]
    fn 閒置轉成工作中_下一次提早_不用等滿一分鐘() {
        let mut s = Schedule::default();
        let id = "w0".to_string();
        assert_eq!(s.due(NOW, &[(id.clone(), Pace::Slow)], FREE).len(), 1);
        s.done("w0", Pace::Slow, true, NOW);
        let busy = [(id.clone(), Pace::Frequent)];
        let t = NOW + 1_000;
        assert!(s.due(t, &busy, FREE).is_empty(), "剛轉成工作中，這一輪還不用讀");
        assert_eq!(s.due(t + FREQUENT_MS, &busy, FREE), vec!["w0"], "工作中的頻率內就讀到，不等滿一分鐘");
    }

    #[test]
    fn 讀失敗退避中_轉成工作中也不提早() {
        let mut s = Schedule::default();
        let busy = [("w0".to_string(), Pace::Frequent)];
        for _ in 0..5 {
            s.done("w0", Pace::Slow, false, NOW);
        }
        assert_eq!(s.next_at["w0"], NOW + MAX_BACKOFF_MS);
        assert!(s.due(NOW + 10_000, &busy, FREE).is_empty());
        assert_eq!(s.next_at["w0"], NOW + MAX_BACKOFF_MS);
    }

    #[test]
    fn 一分鐘總量有上限_視窗多也不超過_而且大家輪流() {
        let mut s = Schedule::default();
        let ws = w(50, Pace::Frequent);
        let mut seen = std::collections::HashSet::new();
        let mut per_min = vec![];
        for minute in 0..2u64 {
            let mut count = 0;
            for t in 0..12u64 {
                let now = NOW + minute * MINUTE_MS + t * TICK_MS;
                for id in s.due(now, &ws, FREE) {
                    s.done(&id, Pace::Frequent, true, now);
                    seen.insert(id);
                    count += 1;
                }
            }
            per_min.push(count);
        }
        assert!(per_min.iter().all(|c| *c <= MAX_READS_PER_MIN), "{per_min:?}");
        assert_eq!(seen.len(), 50, "兩分鐘內每一扇都輪得到");
    }

    #[test]
    fn 空記憶體低就暫停_讀不到就不靠它判斷() {
        let mut s = Schedule::default();
        let ws = w(2, Pace::Frequent);
        assert!(s.due(NOW, &ws, Some(PAUSE_BELOW_BYTES - 1)).is_empty());
        assert_eq!(s.due(NOW, &ws, Some(PAUSE_BELOW_BYTES)).len(), 2);
        let mut s = Schedule::default();
        assert_eq!(s.due(NOW, &ws, None).len(), 2);
    }

    #[test]
    fn 讀失敗加倍退避_有上限_成功歸零() {
        let mut s = Schedule::default();
        let ws = w(1, Pace::Frequent);
        s.done("w0", Pace::Frequent, false, NOW);
        assert!(s.due(NOW + 9_999, &ws, FREE).is_empty());
        assert_eq!(s.due(NOW + 10_000, &ws, FREE).len(), 1);
        s.done("w0", Pace::Frequent, false, NOW + 10_000);
        assert!(s.due(NOW + 29_999, &ws, FREE).is_empty(), "第二次失敗等 20 秒");
        for _ in 0..40 {
            s.done("w0", Pace::Frequent, false, NOW);
        }
        assert_eq!(s.next_at["w0"], NOW + MAX_BACKOFF_MS);
        s.done("w0", Pace::Frequent, true, NOW);
        assert_eq!(s.next_at["w0"], NOW + FREQUENT_MS);
    }

    #[test]
    fn 沒有_session_檔的視窗_只在第一次看到後的一段時間內讀() {
        let mut s = Schedule::default();
        assert!(s.early("w0", NOW, &["w0"]));
        assert!(s.early("w0", NOW + EARLY_MS - 1, &["w0"]));
        assert!(!s.early("w0", NOW + EARLY_MS, &["w0"]), "時間到就不讀");
        assert!(s.early("w1", NOW + EARLY_MS, &["w0", "w1"]), "另一扇各算各的");
        assert!(s.early("w0", NOW + EARLY_MS + 1, &["w0"]) == false);
        s.first_seen.clear();
        s.early("w0", NOW, &["w0"]);
        s.early("w1", NOW, &["w1"]);
        assert!(!s.first_seen.contains_key("w0"), "關掉的視窗就忘記");
    }

    #[test]
    fn _8021_還停在要人選的畫面就一直讀_久了放慢_換頁又變快() {
        let mut s = Schedule::default();
        let later = NOW + 3 * EARLY_MS;
        assert!(s.early("w0", NOW, &["w0"]));
        s.note_asking("w0", Some("trust"), NOW);
        assert_eq!(s.early_pace("w0", NOW + EARLY_MS - 1), Pace::Frequent);
        assert!(s.early("w0", later, &["w0"]), "還在等人");
        s.note_asking("w0", Some("trust"), later);
        assert_eq!(s.early_pace("w0", later), Pace::Slow, "同一頁等很久，不佔別扇的次數");
        s.note_asking("w0", Some("bypass_warning"), later);
        assert_eq!(s.early_pace("w0", later), Pace::Frequent, "換了一頁");
        s.note_asking("w0", None, later + 1);
        assert_eq!(s.early_pace("w0", later + 1), Pace::Frequent, "剛按完，下一頁可能馬上出來");
        assert!(s.early("w0", later + EARLY_MS, &["w0"]));
        assert!(!s.early("w0", later + 1 + EARLY_MS, &["w0"]), "沒有再等人，照舊只再讀十分鐘");
        s.note_asking("w0", Some("trust"), later);
        assert!(s.early("w1", later, &["w1"]) && s.asking.is_empty(), "關掉的視窗就忘記");
    }

    #[test]
    fn _8021_從來沒在等人的視窗照舊十分鐘() {
        let mut s = Schedule::default();
        s.early("w0", NOW, &["w0"]);
        s.note_asking("w0", None, NOW + 1);
        assert!(s.asking.is_empty());
        assert!(!s.early("w0", NOW + EARLY_MS, &["w0"]));
        assert_eq!(s.early_pace("w0", NOW + EARLY_MS), Pace::Slow);
    }

    #[test]
    fn _8021_守門_讀到畫面才記有沒有在等人() {
        let watch = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/watch.rs"));
        assert!(watch.contains("None if schedule.early(id, now, &ids) => windows.push((id.clone(), schedule.early_pace(id, now))),"));
        let note = "if result.is_ok() {\n                    schedule.note_asking(&id, notices.get(&id).map(|n| n.code), now);\n                }";
        assert!(watch.find("record_notice(").unwrap() < watch.replace("\r\n", "\n").find(note).expect("讀失敗不算沒在等"), "先更新提醒再記");
    }

    #[test]
    fn 退避到一分鐘以上才回一行紀錄_只有編號次數秒數() {
        let mut s = Schedule::default();
        // 5 秒的視窗：失敗 1～3 次等 10、20、40 秒，不寫；第 4 次起 80 秒、160 秒，寫；之後頂在 300 秒
        for n in 1..=3 {
            assert_eq!(s.done("w0", Pace::Frequent, false, NOW), None, "第 {n} 次");
        }
        assert_eq!(s.done("w0", Pace::Frequent, false, NOW).as_deref(), Some("讀畫面 w0 連續失敗 4 次，下次在 80 秒後"));
        assert_eq!(s.done("w0", Pace::Frequent, false, NOW).as_deref(), Some("讀畫面 w0 連續失敗 5 次，下次在 160 秒後"));
        assert_eq!(s.done("w0", Pace::Frequent, false, NOW).as_deref(), Some("讀畫面 w0 連續失敗 6 次，下次在 300 秒後"));
        assert_eq!(s.done("w0", Pace::Frequent, true, NOW), None, "成功不寫");
        assert_eq!(s.done("w0", Pace::Frequent, false, NOW), None, "成功後從頭算");
        // 閒置的視窗（60 秒一次）第一次失敗就等 120 秒
        assert_eq!(s.done("w1", Pace::Slow, false, NOW).as_deref(), Some("讀畫面 w1 連續失敗 1 次，下次在 120 秒後"));
        for line in [backoff_line("w9", 7, 300_000), early_stop_line("w9")] {
            assert!(line.contains("w9") && !line.contains("screen") && !line.contains('\n'), "{line}");
        }
    }

    #[test]
    fn 沒有_session_檔的視窗不再讀時_每扇只寫一次紀錄_關掉的忘記() {
        let mut s = Schedule::default();
        assert_eq!(s.early_stopped("w0", &["w0"]).as_deref(), Some("讀畫面 w0 沒有對話紀錄檔，已超過 10 分鐘，不再讀這扇視窗的畫面"));
        assert_eq!(s.early_stopped("w0", &["w0"]), None, "同一扇只寫一次");
        assert!(s.early_stopped("w1", &["w0", "w1"]).is_some(), "另一扇各算各的");
        assert_eq!(s.early_stopped("w1", &["w1"]), None);
        assert!(s.early_stopped("w0", &["w0", "w1"]).is_some(), "視窗關掉又開了再寫一次");
    }

    #[test]
    fn 視窗關了就不留紀錄() {
        let mut s = Schedule::default();
        s.done("w0", Pace::Frequent, false, NOW);
        s.due(NOW, &[], FREE);
        assert!(s.next_at.is_empty() && s.fails.is_empty());
    }

    #[test]
    fn 開銷紀錄每十分鐘一行_只有數字() {
        let mut s = Schedule::default();
        assert!(s.report(NOW, 1).is_none(), "第一次只起算");
        s.due(NOW, &w(2, Pace::Frequent), FREE);
        assert!(s.report(NOW + 1_000, 2).is_none());
        let line = s.report(NOW + REPORT_EVERY_MS, 2).unwrap();
        assert!(line.contains("reads=2") && line.contains("windows=2"), "{line}");
        s.due(NOW + REPORT_EVERY_MS, &[], Some(0));
        assert!(s.report(NOW + 2 * REPORT_EVERY_MS, 0).unwrap().contains("reads=0 failed=0 capped=0 paused=1"));
    }

    #[test]
    fn t1887_兩扇以上視窗讀畫面失敗才叫監看重看_只有一扇不叫_叫過隔一陣才再叫() {
        let mut s = Schedule::default();
        let wins = w(3, Pace::Frequent);
        s.due(NOW, &wins, FREE);
        s.done("w0", Pace::Frequent, false, NOW);
        assert!(!s.take_wake(NOW), "只有一扇失敗不叫");
        s.done("w0", Pace::Frequent, false, NOW + 10_000);
        assert!(!s.take_wake(NOW + 10_000), "同一扇連續失敗還是一扇");
        s.done("w1", Pace::Frequent, false, NOW + 20_000);
        assert!(s.take_wake(NOW + 20_000), "第二扇也失敗了就叫");
        s.done("w2", Pace::Frequent, false, NOW + 30_000);
        assert!(!s.take_wake(NOW + 30_000), "剛叫過，冷卻期內不再叫");
        assert!(s.take_wake(NOW + 20_000 + WAKE_COOLDOWN_MS), "冷卻過了、失敗還在，再叫一次");
    }

    /// #2424 X2：被終端服務的指令閘門略過的讀取不算失敗——不退避加倍、不計入「好幾扇讀不到」。
    /// 若又改成呼叫 `done(.., false, ..)`，第三次略過就會退避到 80 秒以上、而且兩扇視窗會觸發叫監看重看（紅）
    #[test]
    fn t2424_讀畫面被暫停略過_不算失敗_不退避_不觸發重看() {
        let mut s = Schedule::default();
        let wins = w(2, Pace::Frequent);
        let mut now = NOW;
        for _ in 0..6 {
            assert_eq!(s.due(now, &wins, FREE).len(), 2, "兩扇都該讀");
            s.skipped("w0", now);
            s.skipped("w1", now);
            assert!(!s.take_wake(now), "略過不算讀不到，不叫監看重看");
            now += SKIP_RETRY_MS;
        }
        assert_eq!(s.due(now, &wins, FREE).len(), 2, "連略過六次後，下一輪照樣在固定的短間隔後再試，沒有被退避拖長");
        assert!(s.fails.is_empty() && s.failed_at.is_empty());
    }

    #[test]
    fn t1887_失敗太久以前的_或後來讀成功的_不算() {
        let mut s = Schedule::default();
        s.due(NOW, &w(2, Pace::Frequent), FREE);
        s.done("w0", Pace::Frequent, false, NOW);
        s.done("w1", Pace::Frequent, false, NOW + WAKE_WITHIN_MS + 1);
        assert!(!s.take_wake(NOW + WAKE_WITHIN_MS + 1), "w0 的失敗已經太舊，只剩一扇");
        let mut s = Schedule::default();
        s.due(NOW, &w(2, Pace::Frequent), FREE);
        s.done("w0", Pace::Frequent, false, NOW);
        s.done("w0", Pace::Frequent, true, NOW + 1_000);
        s.done("w1", Pace::Frequent, false, NOW + 2_000);
        assert!(!s.take_wake(NOW + 2_000), "w0 後來讀成功了，只剩一扇");
    }
}
