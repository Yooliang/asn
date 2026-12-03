//! 共用終端服務（mux）掛掉要有人知道（#596 第 4 項，0.2.4）。
//! mux 掛了，底下所有夥伴的窗格一起結束；以前沒有偵測、沒有通知、沒有接回，只有下操作時 `verify_mux` 才發現。
//! 這裡每 30 秒看一次：mux 還活著時記下「mux 的（程序編號，建立時間）和裡面的夥伴名字」，下一輪發現
//! mux 不見了（或換成別的 mux）而且不是我們自己收的，就算一次事故：
//! - 寫進 mux.log；
//! - 把這些夥伴交給 #788 的自動接回（`auto_resume::after_mux_crash`），畫面跳「已自動接回…／沒有接回…」，原因寫「終端服務中斷了」；
//! - **一次事故接一次**；十分鐘內又掛，只通知（把名字與原因列出來），不再接，不能循環。
//! 不算掛掉：ASN 自己停／收空的 mux（留記號）、使用者關單一窗格（mux 還活著）、重開機（交給 #788）。
//! 只掉一輪的偵測不算（連續兩輪都看不到才算，查程序偶爾會暫時失敗）。ASN 關著期間掛掉的，下次啟動時對照狀態檔補報。
//! 夥伴程式以當掉類結束碼結束（#2578 S0，見 [`crash_exit_code`]）不算「自己結束」：走同一套事故流程（接回或通知本人）。
#![cfg(desktop)]

use super::watch_ledger::WatchLedger;
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// 多久看一次
pub const TICK_MS: u64 = 30_000;
/// 一次事故接回之後，這段時間內又掛就只通知
pub const RESUME_GAP_MS: u64 = 600_000;
/// 狀態檔（機器資料夾）：最後看到的 mux 與夥伴、上次接回的時間、當時的開機時間。
/// 名單以夥伴代號認人（#2479），和舊格式不同檔名；舊檔留在原地，不讀也不刪
pub const STATE_FILE: &str = "mux-watch.json";
/// 畫面與紀錄用的原因（一個字都不要改，測試比對）
/// 事故後「還沒接回來」的夥伴，寄給它們的信先留著的最久時間（和重開機後等接回一樣 12 小時）
pub const LOST_KEEP_MS: u64 = 12 * 3_600_000;
/// 監看超過這麼久沒寫狀態檔（看 `watch_at`，不看檔案時間），就當監看沒在跑，不拿「還看得到的夥伴」當依據
pub const STATE_FRESH_MS: u64 = 120_000;
pub const CAUSE: &str = "共用的終端服務中斷了";
/// 十分鐘內又中斷時，每位夥伴的失敗原因
pub const COOLDOWN_REASON: &str = "終端服務十分鐘內又中斷了，這次沒有自動接回，請手動喚醒";

/// 夥伴窗格的結束碼是不是「當掉類」（#2578 S0）：`0xC0000000`～`0xCFFFFFFF`（`0xC000013A` 除外），或 `0x40010004`。
/// 其他（含 0、1、-1、`0xC000013A`）照舊當自己結束
pub fn crash_exit_code(code: i32) -> bool {
    let c = code as u32;
    ((0xC000_0000..=0xCFFF_FFFF).contains(&c) && c != 0xC000_013A) || c == 0x4001_0004
}

/// 夥伴結束寫進 ui.log 的那一行（純函式）：編號、結束碼（十進位與十六進位）、判成哪一種。不放畫面內容。
/// `record_only`＝這條路只記結束碼、行為不變（找同名夥伴時收到死窗格）
pub fn partner_exit_line(id: &str, code: i32, record_only: bool) -> String {
    let kind = match (crash_exit_code(code), record_only) {
        (false, _) => "自己結束",
        (true, false) => "當掉",
        (true, true) => "當掉類（這條路只記錄，照舊收掉）",
    };
    format!("終端：夥伴程式的結束碼（編號 {id}）：{code}（0x{:08X}），判成{kind}", code as u32)
}

/// 夥伴窗格結束、但這一列還沒認到代號時寫進 ui.log 的那一行（純函式，#2479）：不接回、不退信，事後要查得到。
/// 只有窗格編號與結束碼，不放名字
pub fn keyless_end_line(id: &str, code: i32) -> String {
    format!("終端：第 {id} 號窗格結束（結束碼 {code}），因為還沒認到是哪位夥伴，不接回、不退信")
}

/// 事故紀錄補的一行（純函式，#2479）：終端對照表裡還有 `n` 個夥伴視窗沒認到代號，不在事故名單內，所以沒有接回。只給數量
pub fn keyless_incident_line(n: usize) -> String {
    format!("另有 {n} 個視窗還沒認到是誰，沒有接回")
}

/// 監看名單上的一位（#2479）：認人只看代號；名字只拿來寫給人看與接回時用
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Member {
    pub id: PartnerId,
    pub label: String,
}

impl PartialEq for Member {
    fn eq(&self, other: &Member) -> bool {
        self.id == other.id
    }
}

impl Eq for Member {}

/// 測試用：代號由字算出（同一串字＝同一位），名字就是那串字
#[cfg(test)]
impl From<&str> for Member {
    fn from(text: &str) -> Member {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        text.hash(&mut h);
        Member { id: format!("p_{:020x}", h.finish()).parse().expect("代號格式"), label: text.to_string() }
    }
}

/// 測試用：拿一串字比的是寫給人看的名字
#[cfg(test)]
impl PartialEq<&str> for Member {
    fn eq(&self, other: &&str) -> bool {
        self.label == *other
    }
}

/// 同一位只留第一筆（看代號），順序不變
pub fn first_of_each(list: impl IntoIterator<Item = Member>) -> Vec<Member> {
    let mut seen = std::collections::HashSet::new();
    list.into_iter().filter(|m| seen.insert(m.id.clone())).collect()
}

/// 寫給人看的名字串
pub fn labels(list: &[Member]) -> Vec<String> {
    list.iter().map(|m| m.label.clone()).collect()
}

/// 事故原因裡「夥伴當掉」那一句（純函式）：結束碼用十六進位，相同的只寫一次
pub fn crash_reason(crashed: &[(Member, i32)]) -> String {
    let mut codes: Vec<String> = Vec::new();
    for (_, code) in crashed {
        let text = format!("0x{:08X}", *code as u32);
        if !codes.contains(&text) {
            codes.push(text);
        }
    }
    format!("夥伴程式異常結束（結束碼 {}）", codes.join("、"))
}

/// 這一輪看到的 mux 現況
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Observed {
    /// mux 活著：（程序編號, 建立時間）；沒有 mux 或不活就是 None
    pub live: Option<(u32, u64)>,
    /// 共用 mux 裡的夥伴（還沒認到代號的列不在內）
    pub partners: Vec<Member>,
    /// 共用 mux 裡「暫時接不回」（parked）的列上的夥伴（#2578 P1a-1）。不併進 `partners`；監看只寫進狀態檔，判斷不讀
    pub parked: Vec<Member>,
    /// 終端對照表裡的夥伴列（含暫時接不回的）中，還沒認到代號、所以不在 `partners` 裡的列數（#2479）。
    /// 只給事故紀錄補一句數量（沒有接回），判斷邏輯不讀
    pub keyless: usize,
    /// ASN 上一次自己停 mux 的記號：（程序編號, 毫秒）
    pub stopped: Option<(u32, u64)>,
    /// 終端服務記錄檔（pid 檔）裡記的（程序編號, 建立時間）；沒有記錄檔就是 None（#1887）。
    /// 和監看記著的 mux 對不上，代表記著的那個一定不在了（記錄被換掉、或編號被別的程序佔用），不必再等第二輪
    pub record: Option<(u32, u64)>,
    /// 終端服務心跳（#1897 ③）。只讀不判：`Watch::tick` 完全不看它，下一張才切換
    pub hb: super::mux_heartbeat::Hb,
    /// 判成 `Stale` 的那一輪：心跳所屬的（程序編號, 建立時間）與停在的 seq。卡死處置前用來核對（#1897 ④）；不是 `Stale` 就是 None
    pub hb_at: Option<((u32, u64), u64)>,
}

/// 一次事故
#[derive(Debug, Clone, PartialEq)]
pub struct Incident {
    pub partners: Vec<Member>,
    /// 這次要不要自動接回（十分鐘內第二次是 false）
    pub resume: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
struct Seen {
    mux: (u32, u64),
    partners: Vec<Member>,
    /// 同 [`Observed::parked`]（#2578 P1a-1）：只寫下來，判斷邏輯不讀。沒有這欄＝空的；空的不寫出
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parked: Vec<Member>,
    /// 記下的時間：ASN 的停止記號晚於這個才算「我們收的」
    at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Watch {
    seen: Option<Seen>,
    pub last_resume_at: Option<u64>,
    /// 上次因為「只有夥伴當掉」而接回的時間（#2578 S0）：自己的十分鐘額度，不占服務中斷的
    #[serde(default)]
    pub last_crash_resume_at: Option<u64>,
    /// 存檔時的開機時間：開機時間變了＝重開機，夥伴不見了是 #788 的事，不重複接
    #[serde(default)]
    boot: Option<u64>,
    /// 事故後還沒接回來的夥伴：寄給它們的信先留著、不退回（橋接核心讀這份）。回來了或過 12 小時就拿掉
    #[serde(default)]
    lost: Vec<Member>,
    #[serde(default)]
    lost_at: u64,
    /// 確定自己結束的夥伴（誰, 記下的時間）。寄給它們的信馬上退回，不當成還沒接回
    #[serde(default)]
    exited: Vec<(Member, u64)>,
    /// 監看最後一次寫狀態檔的時間（牆上時間、毫秒），只由 [`super::watch_ledger::write_state`] 蓋（#2578 P1a-1）。
    /// 新鮮與否、啟動紀錄的年齡都看它；沒有這一欄（舊版寫的檔）＝不算新鮮
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) watch_at: Option<u64>,
    /// 沒掛共用紀錄時，上一次寫狀態檔失敗了（只在記憶體）：寫失敗與恢復各只記一次紀錄
    #[serde(skip)]
    pub(super) write_failing: bool,
    /// 和終端服務共用的那一本紀錄（#2578 P1a-2）；掛上之後寫檔經它的鎖。檔裡的 `ledger` 欄由它讀寫，這裡不解
    #[serde(skip)]
    pub(super) ledger: Option<std::sync::Arc<WatchLedger>>,
    /// 上一輪就看不到 mux（還沒下結論）
    #[serde(skip)]
    suspect: bool,
    /// 載入時因為開機時間變了（重開機）而丟掉了記著的 mux（只給啟動紀錄用，不存檔）
    #[serde(skip)]
    dropped_by_reboot: bool,
    /// 這一輪「服務換了、卻不算事故」的白話原因（#1837）：呼叫端讀走寫進 mux.log。
    /// 每次換服務 `seen` 就改記新的，同一個情況不會下一輪又出現，所以只會寫一次
    #[serde(skip)]
    swallowed: Option<String>,
}

impl Watch {
    /// 讀狀態檔；沒有或看不懂就是空的。`boot_now` 和存檔的開機時間不同（重開機）就丟掉記著的 mux，交給 #788
    pub fn load(file: &Path, boot_now: Option<u64>) -> Watch {
        let mut w: Watch = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        if let (Some(a), Some(b)) = (w.boot, boot_now) {
            if !crate::bridge::known::same_boot(a, b) {
                w.dropped_by_reboot = w.seen.is_some() || !w.lost.is_empty();
                w.seen = None;
                w.lost.clear();
            }
        }
        w.boot = boot_now;
        w
    }

    /// 掛上終端服務持有的那一本共用紀錄（#2578 P1a-2）
    #[cfg_attr(not(feature = "gui"), allow(dead_code))]
    pub fn attach(&mut self, ledger: std::sync::Arc<WatchLedger>) {
        self.ledger = Some(ledger);
    }

    /// 監看上次寫狀態檔距今幾秒（啟動紀錄用，`load` 之後問）：看 `watch_at`，不看檔案時間（#2578 P1a-1）。
    /// 外層 None＝沒有狀態檔；內層 None＝有檔但沒有監看寫入時間（舊版寫的，或內容看不懂）
    pub fn written_age(&self, file: &Path, now_ms: u64) -> Option<Option<u64>> {
        file.exists().then(|| self.watch_at.map(|at| now_ms.saturating_sub(at) / 1000))
    }

    /// 啟動時讀到的上次狀態（#1837）：寫進 mux.log，下次「新 ASN 沒接上舊狀態」才有依據。
    /// 只記程序編號與數量、監看寫入離現在多久，不記夥伴名字。`file_age_secs` 是 [`Self::written_age`] 的結果
    /// 夥伴幾位、還沒接回幾位，讀終端對照表（sessions＋parked，`counts`＝（已登記, 暫時接不回））那一份，
    /// 不再讀這份監看檔自己記的名單（兩邊會不一致）；監看檔只提供記著的終端服務程序與已結束的數量
    pub fn startup_line(&self, file_age_secs: Option<Option<u64>>, counts: (usize, usize)) -> String {
        let age = match file_age_secs {
            None => "沒有狀態檔".to_string(),
            Some(None) => "狀態檔沒有監看寫入時間".to_string(),
            Some(Some(s)) => format!("狀態檔 {s} 秒前寫入"),
        };
        let seen = match &self.seen {
            Some(s) => format!("記著的終端服務=程序 {}", s.mux.0),
            None if self.dropped_by_reboot => "記著的終端服務=無（開機時間變了，已丟掉，交給開機接回）".to_string(),
            None => "記著的終端服務=無".to_string(),
        };
        format!("ASN 啟動，讀到上次監看狀態：{seen}，夥伴 {} 位，還沒接回 {} 位，已結束 {} 位，{age}", counts.0 + counts.1, counts.1, self.exited.len())
    }

    /// 看一輪。有事故就回（同一次事故只回一次）
    /// 記下確定自己結束的夥伴。它們不再算還沒接回，也從這一輪記的名單拿掉
    pub fn note_exited(&mut self, ended: &[Member], now: u64) {
        for m in ended {
            self.exited.retain(|(e, _)| e != m);
            self.exited.push((m.clone(), now));
            self.lost.retain(|l| l != m);
            if let Some(s) = self.seen.as_mut() {
                s.partners.retain(|p| p != m);
            }
        }
    }

    /// 手上有沒有紀錄（看著的服務，或還沒接回的夥伴）。要在這一輪改任何東西之前問（#2578 S0：沒有紀錄的當掉不接回）
    pub fn has_record(&self) -> bool {
        self.seen.is_some() || !self.lost.is_empty()
    }

    /// 當掉的夥伴在 `tick` 之前先擱一邊（#2578 S0）：同一位只留一筆，從上一輪名單與「已結束」拿掉。回要併進事故的那幾位
    pub fn set_aside_crashed(&mut self, crashed: &[(Member, i32)]) -> Vec<(Member, i32)> {
        let mut held: Vec<(Member, i32)> = Vec::new();
        for (m, code) in crashed {
            if held.iter().any(|(h, _)| h == m) {
                continue;
            }
            self.exited.retain(|(e, _)| e != m);
            if let Some(s) = self.seen.as_mut() {
                s.partners.retain(|p| p != m);
            }
            held.push((m.clone(), *code));
        }
        held
    }

    /// `tick` 之後、存檔之前併入當掉的夥伴（#2578 S0）。回（事故, 是不是只有當掉）：
    /// - 加進還沒接回的名單，寄給它們的信先留著
    /// - 同一輪有服務事故就合成一次：服務事故已決定接回就沿用、不再查額度；服務事故名單原本是空的（當掉的先拿掉了）要重算
    /// - 只有當掉：用自己的接回額度（十分鐘一次），不占服務中斷的
    pub fn merge_crashed(&mut self, service: Option<Incident>, crashed: &[(Member, i32)], now: u64) -> Option<(Incident, bool)> {
        if crashed.is_empty() {
            return service.map(|inc| (inc, false));
        }
        let ended: Vec<Member> = crashed.iter().map(|(m, _)| m.clone()).collect();
        for m in &ended {
            if !self.lost.contains(m) {
                self.lost.push(m.clone());
            }
        }
        self.lost_at = now;
        match service {
            Some(mut inc) => {
                if !inc.resume && inc.partners.is_empty() {
                    inc.resume = self.resume_quota_ok(now);
                    if inc.resume {
                        self.last_resume_at = Some(now);
                    }
                }
                for m in ended {
                    if !inc.partners.contains(&m) {
                        inc.partners.push(m);
                    }
                }
                Some((inc, false))
            }
            None => {
                let resume = self.last_crash_resume_at.is_none_or(|t| now.saturating_sub(t) >= RESUME_GAP_MS);
                if resume {
                    self.last_crash_resume_at = Some(now);
                }
                Some((Incident { partners: ended, resume }, true))
            }
        }
    }

    pub fn tick(&mut self, o: &Observed, now: u64) -> Option<Incident> {
        self.tick_with(o, now, false)
    }

    /// 「已確認消失」入口（#1897 ④）：呼叫端剛把卡死的終端服務結束、確認它與子程序都消失了。
    /// 這一輪直接當成消失（略過「連續兩輪」的懷疑）；`o.live` 要已經是 None。
    /// 原因文字不在這裡：由呼叫端帶入（結束碼是我們自己殺的，沒有意義）
    pub fn tick_gone(&mut self, o: &Observed, now: u64) -> Option<Incident> {
        self.tick_with(o, now, true)
    }

    /// 讀走這一輪「換了服務卻不算事故」的原因（沒有就 None）
    pub fn take_swallowed(&mut self) -> Option<String> {
        self.swallowed.take()
    }

    /// 記著正在看的那個 mux 是不是這一組（程序編號, 建立時間）
    pub fn seen_mux_is(&self, mux: (u32, u64)) -> bool {
        self.seen.as_ref().is_some_and(|s| s.mux == mux)
    }

    /// 接回額度可用（距上次接回已滿 [`RESUME_GAP_MS`]）
    pub fn resume_quota_ok(&self, now: u64) -> bool {
        self.last_resume_at.is_none_or(|t| now.saturating_sub(t) >= RESUME_GAP_MS)
    }

    fn tick_with(&mut self, o: &Observed, now: u64, confirmed_gone: bool) -> Option<Incident> {
        // 同一位又開起來了：不再算已結束。記太久的也拿掉
        self.exited.retain(|(m, at)| !o.partners.contains(m) && now.saturating_sub(*at) <= LOST_KEEP_MS);
        // 已經回來的（又出現在 mux 裡）、或等太久的，不再算還沒接回
        self.lost.retain(|m| !o.partners.contains(m));
        if self.lost_at > 0 && now.saturating_sub(self.lost_at) > LOST_KEEP_MS {
            self.lost.clear();
        }
        let prev = self.seen.clone();
        // 這一輪看到的：mux 活著就記，裡面沒有夥伴也記（11-10 30家用：服務崩潰後一直沒有任何訊號）。
        // 沒有夥伴的那種事故不接回，只寫紀錄、發一次通知；正常結束（結束碼 0）由呼叫端略過
        let current = o.live.map(|mux| Seen { mux, partners: o.partners.clone(), parked: o.parked.clone(), at: now });
        let Some(p) = prev else {
            self.suspect = false;
            self.seen = current;
            return None;
        };
        let replaced = o.live.is_some_and(|m| m != p.mux);
        let missing = o.live.is_none();
        if !replaced && !missing {
            // 還是同一個 mux：更新夥伴名單（可能有人加入、有人自己關了）
            self.suspect = false;
            self.seen = match current {
                Some(c) => Some(Seen { at: p.at, ..c }),
                None => None,
            };
            return None;
        }
        // 消失了：換成別的 mux（確定舊的沒了）馬上算；只是暫時看不到 mux，要連續兩輪。
        // 看不到 mux、但記錄檔記的已經不是我們在看的那個（#1887：編號跟記錄對不上），也是確定舊的沒了，馬上算
        let record_moved = missing && o.record.is_some_and(|r| r != p.mux);
        if missing && !self.suspect && !record_moved && !confirmed_gone {
            self.suspect = true;
            return None;
        }
        self.suspect = false;
        self.seen = current;
        // 記著的那個 mux 是這次開機以前的（重開機前留下的紀錄，開機時間沒能讓 load 丟掉它）：
        // 新起的終端服務不是「這次開機的終端服務掛了」，不算事故、也不算還沒接回，重開機後該接回的交給開機接回（auto_resume）
        if let Some(b) = self.boot.filter(|b| p.mux.1.saturating_add(crate::bridge::known::BOOT_TOLERANCE_MS) < *b) {
            self.swallowed = Some(format!("終端服務換了但不算事故：記著的服務（程序 {}）是這次開機以前的，早了 {} 秒，夥伴 {} 位交給開機接回", p.mux.0, (b - p.mux.1) / 1000, p.partners.len()));
            return None;
        }
        // 我們自己收的（記號是這個 mux、晚於記下的時間）：不算掛掉
        if let Some((_, at)) = o.stopped.filter(|(pid, at)| *pid == p.mux.0 && at.saturating_add(5_000) >= p.at) {
            self.swallowed = Some(format!("終端服務換了但不算事故：判成我們自己停的（程序 {}，停止記號比記下的時間晚 {} 秒），夥伴 {} 位", p.mux.0, (at as i64 - p.at as i64) / 1000, p.partners.len()));
            return None;
        }
        // 沒有夥伴就沒有東西要接回，也不佔「十分鐘一次」的接回額度
        let resume = !p.partners.is_empty() && self.resume_quota_ok(now);
        if resume {
            self.last_resume_at = Some(now);
        }
        for m in &p.partners {
            if !self.lost.contains(m) {
                self.lost.push(m.clone());
            }
        }
        self.lost_at = now;
        Some(Incident { partners: p.partners, resume })
    }
}

/// 橋接核心要知道的夥伴：現在名單上沒有，但很可能只是共用的終端服務掛了、正在（或等著）接回，
/// 寄給它們的信先留著、不退回，也先別當成本人關掉而忘掉。
/// 包含：①事故後還沒接回來的（最久 12 小時）；②監看最近一輪還看到、現在可能剛掛的（狀態檔很新才算；
/// 本人剛關掉的下一輪監看就會拿掉，最多多留一輪）
pub fn pending_members(file: &Path, now_ms: u64) -> Vec<Member> {
    let (lost, recent) = pending_split(file, now_ms);
    first_of_each(lost.into_iter().chain(recent))
}

/// 確定自己結束的夥伴（狀態檔沒有、看不懂、或記太久的都不算）
pub fn exited_members(file: &Path, now_ms: u64) -> Vec<Member> {
    let Some(w) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Watch>(&t).ok()) else { return Vec::new() };
    w.exited.into_iter().filter(|(_, at)| now_ms.saturating_sub(*at) <= LOST_KEEP_MS).map(|(m, _)| m).collect()
}

/// 同 [`pending_members`]，分成兩份：（確定中斷、還沒接回的, 最近還看得到、可能剛掛的）。
/// 只有前者可以跟寄件人說「服務中斷」：後者也可能是夥伴自己結束了，下一輪監看就會知道
pub fn pending_split(file: &Path, now_ms: u64) -> (Vec<Member>, Vec<Member>) {
    let Some(w) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Watch>(&t).ok()) else { return (Vec::new(), Vec::new()) };
    let lost: Vec<Member> = if w.lost_at > 0 && now_ms.saturating_sub(w.lost_at) <= LOST_KEEP_MS { w.lost.clone() } else { Vec::new() };
    let mut recent: Vec<Member> = Vec::new();
    // 取差的絕對值：時鐘倒退不會永遠新鮮，監看剛寫完也不會瞬間變舊。沒有 `watch_at` 就不算新鮮
    let fresh = w.watch_at.is_some_and(|at| now_ms.abs_diff(at) <= STATE_FRESH_MS);
    if fresh {
        if let Some(s) = &w.seen {
            recent = first_of_each(s.partners.iter().filter(|m| !lost.contains(m)).cloned());
        }
    }
    (lost, recent)
}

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
    misses: u32,
    blind: bool,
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

/// 使用者自己結束 ASN（比照 #788「自己關的不接」）：忘掉記著的 mux，之後 ASN 不在時 mux 才掛掉，下次啟動不補報、不接回
/// 有人要求馬上多看一輪（#1887：讀畫面連續失敗，可能是終端服務卡住）。監看的等待會提早結束去看
static RECHECK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 要求監看馬上重新判斷一次（不碰別的狀態；多次要求只算一次）
pub fn request_recheck() {
    RECHECK.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn take_recheck() -> bool {
    RECHECK.swap(false, std::sync::atomic::Ordering::SeqCst)
}

/// 等下一輪：每 `step_ms` 看一次有沒有人要求提早，有就馬上回 true（並清掉要求），等滿 `total_ms` 回 false。
/// 睡眠與要求都由外面給，測試不真的等
pub fn wait_tick(total_ms: u64, step_ms: u64, sleep: &dyn Fn(u64), take: &dyn Fn() -> bool) -> bool {
    let mut waited = 0;
    while waited < total_ms {
        if take() {
            return true;
        }
        let s = step_ms.min(total_ms - waited).max(1);
        sleep(s);
        waited += s;
    }
    take()
}

static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn note_user_quit(work_dir: &Path, ledger: Option<&WatchLedger>) {
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    // 先封存：進行中那一輪的監看寫入不能把檔寫回來（#2578 P1a-2）
    if let Some(l) = ledger {
        l.seal();
    }
    // 刪檔不靠封存：記憶體版、或取不到終端服務時照樣刪
    if let Some(f) = state_file(work_dir) {
        if let Err(e) = std::fs::remove_file(f) {
            if e.kind() != std::io::ErrorKind::NotFound {
                elog!("結束時監看狀態檔刪不掉：{:?}", e.kind());
            }
        }
    }
}

/// 狀態檔的路徑。還沒有節點金鑰時工作資料夾是空路徑：不能組成目前目錄的同名檔去讀寫、刪除（#859）
fn state_file(work_dir: &Path) -> Option<std::path::PathBuf> {
    (!work_dir.as_os_str().is_empty()).then(|| work_dir.join(STATE_FILE))
}

/// 把工作丟到另一條執行緒，馬上回來（接回要等登入、等記憶體，最久 12 小時；監看不能跟著停住，
/// 不然這段時間第二次中斷沒人知道）。同時只有一條在接回由 `auto_resume` 的鎖保證
pub fn dispatch<F: FnOnce() + Send + 'static>(name: &str, f: F) -> bool {
    std::thread::Builder::new().name(name.into()).spawn(f).is_ok()
}

/// 終端服務程序的控制代碼（只在記憶體，不存檔）。拿掉（drop）就關掉
pub trait ProcHandle {
    /// 結束碼；讀不到回 None
    fn exit_code(&self) -> Option<u32>;
}

/// Windows 的控制代碼：只用 SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION 開，唯讀，不能用它結束程序
#[cfg(windows)]
struct WinHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl ProcHandle for WinHandle {
    fn exit_code(&self) -> Option<u32> {
        let mut code: u32 = 0;
        // SAFETY: 控制代碼在 self 活著期間有效
        let ok = unsafe { windows_sys::Win32::System::Threading::GetExitCodeProcess(self.0, &mut code) } != 0;
        ok.then_some(code)
    }
}

#[cfg(windows)]
impl Drop for WinHandle {
    fn drop(&mut self) {
        // SAFETY: 只在這裡關一次
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}

/// 開程序控制代碼；開不了回 None
#[cfg(windows)]
pub fn open_process(pid: u32) -> Option<Box<dyn ProcHandle>> {
    use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: 純查詢；權限只要 SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    let h = unsafe { OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if h.is_null() {
        None
    } else {
        Some(Box::new(WinHandle(h)))
    }
}

/// 其他平台讀不到結束碼
#[cfg(not(windows))]
pub fn open_process(_pid: u32) -> Option<Box<dyn ProcHandle>> {
    None
}

/// 「監看看不到」那一行（純函式）
pub fn blind_line(reason: &str) -> String {
    format!("看不到終端服務的狀態已經連續 {BLIND_ROUNDS} 輪（約 {} 分鐘）：{reason}", u64::from(BLIND_ROUNDS) * TICK_MS / 60_000)
}

/// 裡面沒有夥伴、而且結束碼是 0（正常結束）：不算事故（純函式）
pub fn empty_normal_exit(inc: &Incident, reason: &str) -> bool {
    inc.partners.is_empty() && reason == exit_text(Some(0))
}

/// 結束碼的白話（純函式）
pub fn exit_text(code: Option<u32>) -> String {
    const STILL_ACTIVE: u32 = 259;
    match code {
        None => "結束碼不明（讀不到）".to_string(),
        Some(STILL_ACTIVE) => "還在但連不上".to_string(),
        Some(0) => "正常結束（結束碼 0）".to_string(),
        Some(1) => "結束碼 1（可能是被強制結束）".to_string(),
        Some(c) if c >= 0xC000_0000 => {
            let name = match c {
                0xC000_00FD => "，堆疊溢位",
                0xC000_0005 => "，存取違規",
                0xC000_0409 => "，堆疊緩衝區溢位／快速失敗",
                _ => "",
            };
            format!("崩潰（0x{c:08X}{name}）")
        }
        Some(c) if c >= 0x10000 => format!("結束碼 {c}（0x{c:X}）"),
        Some(c) => format!("結束碼 {c}"),
    }
}

/// 台北時間（UTC+8）的 HH:MM:SS
pub fn taipei_hms(ms: u64) -> String {
    let s = ms / 1000 % 86_400 + 8 * 3600;
    let s = s % 86_400;
    format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

/// 事故紀錄那一行（純函式）。前半和以前一字不差，後面只是多附的資訊
pub fn incident_line(inc: &Incident, reason: &str, last_alive_ms: Option<u64>, uptime_secs: u64, event: Option<&str>) -> String {
    let head = if inc.partners.is_empty() {
        "終端服務停了：ASN 沒看到裡面有夥伴，沒有自動接回".to_string()
    } else {
        format!("終端服務中斷：{} 位夥伴（{}）{}", inc.partners.len(), labels(&inc.partners).join("、"), if inc.resume { "，自動接回" } else { "，十分鐘內又中斷，只通知不接回" })
    };
    let alive = match last_alive_ms {
        Some(t) => format!("最後看到它活著是 {}（台北）", taipei_hms(t)),
        None => "最後看到它活著的時間不明".to_string(),
    };
    let line = format!("{head}｜{reason}｜{alive}｜這台 ASN 已經跑了 {} 小時 {} 分", uptime_secs / 3600, uptime_secs / 60 % 60);
    match event {
        Some(e) => format!("{line}｜{e}"),
        None => line,
    }
}

type Slot = ((u32, u64), Option<Box<dyn ProcHandle>>);

/// 記著正在看的那個 mux 的控制代碼與最後看到它活著的時間（只在記憶體）。
/// `slot`：Some((mux, Some(h)))＝握著；Some((mux, None))＝開不了；None＝ASN 沒看過（例如 ASN 關著期間掛的）
pub struct Tracker {
    supported: bool,
    slot: Option<Slot>,
    pub last_alive_ms: Option<u64>,
}

impl Tracker {
    pub fn new(supported: bool) -> Tracker {
        Tracker { supported, slot: None, last_alive_ms: None }
    }

    /// 每輪看完 `Watch::tick` 之後呼叫：mux 活著就記時間；第一次看到（或換了一個）就開控制代碼，舊的隨之關掉
    pub fn observe(&mut self, o: &Observed, now: u64, open: &dyn Fn(u32) -> Option<Box<dyn ProcHandle>>) {
        let Some(mux) = o.live else { return };
        self.last_alive_ms = Some(now);
        if self.slot.as_ref().is_none_or(|(m, _)| *m != mux) {
            self.slot = Some((mux, if self.supported { open(mux.0) } else { None }));
        }
    }

    /// 事故時呼叫（要在 `observe` 之前）：讀結束碼並關掉控制代碼，回原因的白話
    /// 握著的 mux 的程序編號（事件記錄對照用）；要在 `take_reason` 之前讀
    pub fn held_pid(&self) -> Option<u32> {
        self.slot.as_ref().map(|(m, _)| m.0)
    }

    pub fn take_reason(&mut self) -> String {
        if !self.supported {
            return "這個平台讀不到結束碼".to_string();
        }
        match self.slot.take() {
            Some((_, Some(h))) => exit_text(h.exit_code()),
            Some((_, None)) => "結束碼不明（拿不到程序控制代碼）".to_string(),
            None => "結束碼不明（ASN 那時沒在看）".to_string(),
        }
    }
}

/// 事件記錄（Application，事件 1000）裡終端服務的當機紀錄。只取這幾項，其他欄位不讀不記
#[derive(Debug, Clone, PartialEq)]
pub struct CrashEvent {
    pub app: String,
    pub module: String,
    pub code: String,
    pub offset: String,
    /// 當機程序編號（只拿來和我們握著的 mux 對照，不寫進紀錄）
    pub pid: String,
    pub at_ms: u64,
}

/// 事件記錄的來源（正式用 Windows API，測試用假的）。None＝讀不到
pub trait EventSource {
    fn crashes(&self) -> Option<Vec<CrashEvent>>;
}

/// 只找這個程式的當機
pub const CRASH_APP: &str = "wezterm-mux-server.exe";
/// 只查 Application 記錄、事件 1000、程式名稱完全相符、最近 5 分鐘
pub const EVENT_QUERY: &str = "*[System[(EventID=1000) and TimeCreated[timediff(@SystemTime) <= 300000]] and EventData[Data[@Name='AppName']='wezterm-mux-server.exe']]";
/// 只讀這幾個欄位（依序：程式名稱、出錯模組、例外碼、偏移、程序編號、事件時間）。用欄位名稱，不用位置：EvtCreateRenderContext 不接受 Data[1] 這種寫法（實機回 15001）
pub const EVENT_FIELDS: [&str; 6] = ["Event/EventData/Data[@Name='AppName']", "Event/EventData/Data[@Name='ModuleName']", "Event/EventData/Data[@Name='ExceptionCode']", "Event/EventData/Data[@Name='FaultingOffset']", "Event/EventData/Data[@Name='ProcessId']", "Event/System/TimeCreated/@SystemTime"];

/// 「0xC00000FD」「0x0000000000032CC6」「c00000fd」→「0xc00000fd」「0x32cc6」；不是十六進位回 None
fn hex_text(s: &str) -> Option<String> {
    let t = s.trim();
    let t = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")).unwrap_or(t);
    if t.is_empty() || t.len() > 16 || !t.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let t = t.trim_start_matches('0').to_ascii_lowercase();
    Some(format!("0x{}", if t.is_empty() { "0" } else { &t }))
}

/// 程序編號：「0x1a2c」或十進位
fn parse_pid(s: &str) -> Option<u32> {
    let t = s.trim();
    match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        Some(h) => u32::from_str_radix(h, 16).ok(),
        None => t.parse().ok(),
    }
}

/// 從讀到的事件挑出這次的：程式名稱要完全相符；我們握著 mux 的程序編號時，編號也要一樣；取最新的
pub fn pick_event(events: &[CrashEvent], pid: Option<u32>) -> Option<&CrashEvent> {
    events.iter().filter(|e| e.app == CRASH_APP && pid.is_none_or(|p| parse_pid(&e.pid) == Some(p))).max_by_key(|e| e.at_ms)
}

/// 事件記錄那一段的白話（純函式）：讀不到、沒有紀錄、找到
pub fn crash_event_text(found: Option<Option<&CrashEvent>>) -> String {
    match found {
        None => "事件記錄讀不到".to_string(),
        Some(None) => "事件記錄沒有這次的紀錄".to_string(),
        Some(Some(e)) => format!(
            "事件記錄：{} 崩潰，出錯模組 {}，例外碼 {}，偏移 {}，{}（台北）",
            e.app,
            e.module,
            hex_text(&e.code).unwrap_or_else(|| "不明".into()),
            hex_text(&e.offset).unwrap_or_else(|| "不明".into()),
            taipei_hms(e.at_ms)
        ),
    }
}

/// 查事件記錄並寫成白話；任何失敗都只是文字，不影響其他流程
pub fn lookup_crash_text(src: &dyn EventSource, pid: Option<u32>) -> String {
    let events = src.crashes();
    crash_event_text(events.as_ref().map(|v| pick_event(v, pid)))
}

#[cfg(windows)]
struct EvtH(isize);

#[cfg(windows)]
impl Drop for EvtH {
    fn drop(&mut self) {
        // SAFETY: 只在這裡關一次
        unsafe { windows_sys::Win32::System::EventLog::EvtClose(self.0) };
    }
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 用 Windows 事件記錄 API 查（不開別的程式）
#[cfg(windows)]
pub struct WinEventLog;

#[cfg(windows)]
impl EventSource for WinEventLog {
    fn crashes(&self) -> Option<Vec<CrashEvent>> {
        use windows_sys::Win32::System::EventLog::{EvtCreateRenderContext, EvtNext, EvtQuery, EvtQueryChannelPath, EvtQueryReverseDirection, EvtRenderContextValues};
        const ERROR_NO_MORE_ITEMS: i32 = 259;
        let (path, query) = (wide("Application"), wide(EVENT_QUERY));
        // SAFETY: 參數都是以 0 結尾的寬字串，活到呼叫結束
        let rs = unsafe { EvtQuery(0, path.as_ptr(), query.as_ptr(), EvtQueryChannelPath | EvtQueryReverseDirection) };
        if rs == 0 {
            return None;
        }
        let rs = EvtH(rs);
        let fields: Vec<Vec<u16>> = EVENT_FIELDS.iter().map(|f| wide(f)).collect();
        let ptrs: Vec<*const u16> = fields.iter().map(|f| f.as_ptr()).collect();
        // SAFETY: ptrs 指向上面的字串
        let ctx = unsafe { EvtCreateRenderContext(ptrs.len() as u32, ptrs.as_ptr(), EvtRenderContextValues) };
        if ctx == 0 {
            return None;
        }
        let ctx = EvtH(ctx);
        let mut handles = [0isize; 16];
        let mut got = 0u32;
        // 最多等 1 秒
        // SAFETY: handles 有 16 格
        let ok = unsafe { EvtNext(rs.0, 16, handles.as_mut_ptr(), 1000, 0, &mut got) } != 0;
        if !ok {
            return if std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NO_MORE_ITEMS) { Some(Vec::new()) } else { None };
        }
        let events: Vec<EvtH> = handles.iter().take(got as usize).map(|h| EvtH(*h)).collect();
        Some(events.iter().filter_map(|e| render_crash(&ctx, e)).collect())
    }
}

/// 把一筆事件的六個欄位讀出來；任何一項不對就當沒這筆
#[cfg(windows)]
fn render_crash(ctx: &EvtH, ev: &EvtH) -> Option<CrashEvent> {
    use windows_sys::Win32::System::EventLog::{EvtRender, EvtRenderEventValues, EvtVarTypeFileTime, EvtVarTypeHexInt32, EvtVarTypeHexInt64, EvtVarTypeString, EvtVarTypeUInt32, EvtVarTypeUInt64, EVT_VARIANT};
    let (mut used, mut count) = (0u32, 0u32);
    // 先問需要多大的緩衝區
    // SAFETY: 緩衝區給空的，只拿大小
    unsafe { EvtRender(ctx.0, ev.0, EvtRenderEventValues, 0, std::ptr::null_mut(), &mut used, &mut count) };
    if used == 0 || used > 65_536 {
        return None;
    }
    let mut buf = vec![0u64; (used as usize).div_ceil(8)];
    // SAFETY: 緩衝區夠大、8 位元組對齊
    let ok = unsafe { EvtRender(ctx.0, ev.0, EvtRenderEventValues, (buf.len() * 8) as u32, buf.as_mut_ptr().cast(), &mut used, &mut count) } != 0;
    if !ok || count < EVENT_FIELDS.len() as u32 {
        return None;
    }
    let vars = buf.as_ptr().cast::<EVT_VARIANT>();
    // 欄位可能是字串，也可能是數字（實機：ProcessId 是 EvtVarTypeHexInt32）；數字一律寫成十六進位字串，後面照字串解析
    let text = |i: usize| -> Option<String> {
        // SAFETY: i < count；依 Type 讀對應的聯合欄位，字串指標指在 buf 內、以 0 結尾
        unsafe {
            let v = &*vars.add(i);
            match v.Type {
                t if t == EvtVarTypeString as u32 => {
                    let p = v.Anonymous.StringVal;
                    if p.is_null() {
                        return None;
                    }
                    // 只在緩衝區內找結尾的 0（西川 #1104 意見）：字串指標要落在 buf 裡，最多掃到 buf 結尾，也不超過 512 個字元
                    let (start, end) = (buf.as_ptr() as usize, buf.as_ptr() as usize + buf.len() * 8);
                    let at = p as usize;
                    if at < start || at >= end {
                        return None;
                    }
                    let room = ((end - at) / 2).min(512);
                    let len = (0..room).take_while(|&k| *p.add(k) != 0).count();
                    Some(String::from_utf16_lossy(std::slice::from_raw_parts(p, len)))
                }
                t if t == EvtVarTypeUInt32 as u32 || t == EvtVarTypeHexInt32 as u32 => Some(format!("0x{:x}", v.Anonymous.UInt32Val)),
                t if t == EvtVarTypeUInt64 as u32 || t == EvtVarTypeHexInt64 as u32 => Some(format!("0x{:x}", v.Anonymous.UInt64Val)),
                _ => None,
            }
        }
    };
    // SAFETY: 第 6 個是時間
    let ft = unsafe {
        let v = &*vars.add(5);
        if v.Type != EvtVarTypeFileTime as u32 {
            return None;
        }
        v.Anonymous.FileTimeVal
    };
    // FILETIME（1601 年起、100 奈秒）→ Unix 毫秒
    let at_ms = ft.checked_sub(116_444_736_000_000_000)? / 10_000;
    Some(CrashEvent { app: text(0)?, module: text(1)?, code: text(2)?, offset: text(3)?, pid: text(4)?, at_ms })
}

/// 事故時查事件記錄（只有 Windows 有；其他平台整段省略）
#[cfg(all(windows, feature = "gui"))]
fn event_log_text(pid: Option<u32>) -> Option<String> {
    Some(lookup_crash_text(&WinEventLog, pid))
}
#[cfg(all(not(windows), feature = "gui"))]
fn event_log_text(_pid: Option<u32>) -> Option<String> {
    None
}

/// 正式環境的對外動作
#[cfg(feature = "gui")]
struct RealSink {
    work_dir: std::path::PathBuf,
    data_dir: std::path::PathBuf,
    terms: std::sync::Arc<super::term::LiveTerms>,
}

#[cfg(feature = "gui")]
impl super::mux_round::Sink for RealSink {
    fn open(&self, pid: u32) -> Option<Box<dyn ProcHandle>> {
        open_process(pid)
    }
    fn event_text(&self, pid: Option<u32>) -> Option<String> {
        event_log_text(pid)
    }
    fn record(&self, line: &str) {
        elog!("{line}");
        if let Some(base) = super::mux::default_base() {
            super::mux::note(&base.join("ASN").join("m"), line);
        }
    }
    fn dispose_stuck(&self, expected: (u32, u64), seq: u64) -> super::mux::Disposal {
        self.terms.dispose_stuck_mux(expected, seq)
    }
    fn resume(&self, partners: Vec<Member>, resume: bool) {
        let (wd, dd) = (self.work_dir.clone(), self.data_dir.clone());
        if !dispatch("asn-mux-resume", move || super::auto_resume::after_mux_crash(&wd, &dd, &partners, resume)) {
            elog!("接回夥伴的背景工作開不了（不影響監看）");
        }
    }
}

/// 把啟動時讀到的上次狀態寫進程式紀錄與 mux.log
#[cfg(feature = "gui")]
fn log_startup_state(w: &Watch, file_age_secs: Option<Option<u64>>, counts: (usize, usize)) {
    let line = w.startup_line(file_age_secs, counts);
    elog!("{line}");
    if let Some(base) = super::mux::default_base() {
        super::mux::note(&base.join("ASN").join("m"), &line);
    }
}

/// 背景執行緒：ASN 啟動後一直跑。沒開 mux 模式時 `mux_snapshot` 回 None，什麼都不做
#[cfg(feature = "gui")]
pub fn start(terms: std::sync::Arc<super::term::LiveTerms>, work_dir: &Path, data_dir: &Path) {
    // 沒有工作資料夾（還沒有節點金鑰）：沒有地方記，也沒有收發室能通知，不監看（#859）
    if std::env::args().any(|a| a == "--shot") || state_file(work_dir).is_none() {
        return;
    }
    let (work_dir, data_dir) = (work_dir.to_path_buf(), data_dir.to_path_buf());
    let spawned = std::thread::Builder::new().name("asn-mux-watch".into()).spawn(move || {
        let file = work_dir.join(STATE_FILE);
        let mut w = Watch::load(&file, super::auto_resume::boot_ms(crate::heartbeat::now_ms()));
        w.attach(terms.watch_ledger());
        let age = w.written_age(&file, crate::heartbeat::now_ms());
        // 啟動時讀到的上次狀態留一行（#1837）：之後查「新 ASN 有沒有接上舊狀態」有依據
        log_startup_state(&w, age, terms.partner_term_counts());
        let mut first = true;
        let started = std::time::Instant::now();
        let mut tracker = Tracker::new(cfg!(windows));
        // 監看自己看不到終端服務時也要有訊號（11-10 30家用：02:22～11:59 每輪都看不到，一行紀錄都沒有）
        let mut blind = Blind::default();
        let sink = RealSink { work_dir: work_dir.clone(), data_dir: data_dir.clone(), terms: terms.clone() };
        let mut guard = super::mux_round::StuckGuard::default();
        loop {
            // 第一輪不等：ASN 重開時收掉的已結束夥伴，要盡快讓收發室知道
            if !first {
                wait_tick(TICK_MS, 1_000, &|ms| std::thread::sleep(std::time::Duration::from_millis(ms)), &take_recheck);
            }
            first = false;
            if QUITTING.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            let Some(o) = terms.mux_snapshot() else {
                // 不用終端服務（沒有原因）不算；用了卻連續看不到，寫紀錄並發一次通知（後台限同一台 24 小時一次）
                if let Some(reason) = terms.mux_blind_reason() {
                    if blind.step(false) == BlindEvent::Became {
                        let now = crate::heartbeat::now_ms();
                        let line = blind_line(&reason);
                        elog!("{line}");
                        if let Some(base) = super::mux::default_base() {
                            super::mux::note(&base.join("ASN").join("m"), &line);
                        }
                        let _ = crate::ui_log::append(&work_dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now as i64))]);
                        queue_blind(&work_dir, now);
                    }
                }
                continue;
            };
            if blind.step(true) == BlindEvent::Recovered {
                let line = "又看得到終端服務的狀態了";
                elog!("{line}");
                if let Some(base) = super::mux::default_base() {
                    super::mux::note(&base.join("ASN").join("m"), line);
                }
                clear_blind(&work_dir);
            }
            let now = crate::heartbeat::now_ms();
            let ctx = super::mux_round::Round { state_file: &file, work_dir: &work_dir, uptime_secs: started.elapsed().as_secs() };
            super::mux_round::run_round_stuck(&mut w, &mut tracker, &mut guard, &o, &terms.take_exited(), &terms.take_crashed(), now, &ctx, &sink);
        }
    });
    if let Err(e) = spawned {
        elog!("終端服務監看的背景工作開不了（不影響啟動）：{e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::watch_ledger::write_state;

    #[test]
    fn 沒有工作資料夾_不碰目前目錄() {
        assert_eq!(state_file(Path::new("")), None, "不能組成目前目錄的路徑");
        assert_eq!(state_file(Path::new("a")), Some(Path::new("a").join(STATE_FILE)));
        let notice = std::env::current_dir().unwrap().join(NOTICE_FILE);
        let before = notice.exists();
        queue_notice(Path::new(""), 1, true, 0);
        assert_eq!(notice.exists(), before, "通知檔不能寫到目前目錄");
        let src = include_str!("mux_watch.rs").replace("\r\n", "\n");
        let start = src.find("pub fn start(terms").unwrap();
        let (guard, spawn) = (src[start..].find("state_file(work_dir).is_none()").unwrap(), src[start..].find("spawn(move").unwrap());
        assert!(guard < spawn, "要在開監看之前擋下");
    }

    const M1: (u32, u64) = (100, 20_000_000);
    const M2: (u32, u64) = (200, 30_000_000);

    fn obs(live: Option<(u32, u64)>, names: &[&str]) -> Observed {
        Observed { live, partners: names.iter().map(|s| Member::from(*s)).collect(), stopped: None, ..Default::default() }
    }

    /// #2479：監看認人只看代號。改名是同一位（接回來就不再算還沒接回），同名不同代號是兩位
    #[test]
    fn _2479_監看認人只看代號_改名是同一位_同名不同代號是兩位() {
        let one = Member { id: "p_00000000000000000001".parse().unwrap(), label: "甲".into() };
        let renamed = Member { label: "新甲".into(), ..one.clone() };
        let twin = Member { id: "p_00000000000000000002".parse().unwrap(), label: "甲".into() };
        assert!(one == renamed && one != twin);
        let with = |mux: (u32, u64), list: Vec<Member>| Observed { live: Some(mux), partners: list, ..Default::default() };
        let mut w = Watch::default();
        w.tick(&with(M1, vec![one.clone(), twin.clone()]), 0);
        w.note_exited(std::slice::from_ref(&twin), 1);
        let inc = w.tick(&with(M2, vec![]), TICK_MS).expect("換服務算事故");
        assert_eq!(inc.partners, vec![one.clone()], "同名那一位自己結束了，不在事故名單");
        w.tick(&with(M2, vec![renamed]), 2 * TICK_MS);
        assert!(w.lost.is_empty(), "改了名字的同一位接回來了");
    }

    /// #1897 ③ 守門：心跳只讀不判。同一串觀察，`hb` 填任何值，`Watch::tick` 的每一輪結果都和 `hb` 預設值時一模一樣
    #[test]
    fn t1897_tick_對_hb_的任何值結果都不變() {
        use crate::launch::mux_heartbeat::Hb;
        let all = [Hb::NotSupported, Hb::Fresh, Hb::Stale { secs: 500 }, Hb::Unreadable];
        // 活著、停了、換成別的 mux、又回來，各種情境都走一遍
        let script: Vec<Observed> = vec![
            obs(Some(M1), &["甲", "乙"]),
            obs(Some(M1), &["甲", "乙"]),
            obs(None, &[]),
            obs(None, &[]),
            obs(Some(M2), &["甲"]),
            Observed { live: None, record: Some(M1), ..Default::default() },
            Observed { live: None, record: Some(M1), ..Default::default() },
        ];
        let run = |hb: Hb| {
            let mut w = Watch::default();
            script.iter().enumerate().map(|(i, o)| w.tick(&Observed { hb, ..o.clone() }, i as u64 * TICK_MS)).collect::<Vec<_>>()
        };
        let base = run(Hb::default());
        assert!(base.iter().any(|r| r.is_some()), "劇本要真的出過事故，不然這個守門是空的");
        for hb in all {
            assert_eq!(run(hb), base, "hb={hb:?} 不能影響判斷");
        }
    }

    #[test]
    fn mux_不見了_連續兩輪才算_同一次事故只回一次() {
        let mut w = Watch::default();
        assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), 0), None);
        assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), TICK_MS), None);
        assert_eq!(w.tick(&obs(None, &[]), 2 * TICK_MS), None, "第一輪看不到只是懷疑（查程序偶爾會暫時失敗）");
        let inc = w.tick(&obs(None, &[]), 3 * TICK_MS).expect("第二輪還看不到才算");
        assert!(inc.resume);
        assert_eq!(inc.partners, ["甲", "乙"]);
        assert_eq!(w.tick(&obs(None, &[]), 4 * TICK_MS), None, "同一個 mux 只算一次");
        assert_eq!(w.tick(&obs(None, &[]), 5 * TICK_MS), None);
    }

    /// #1818 的時間線：06:34:15 ASN 開起來（mux 活著）→ 06:47:17 mux 崩潰（程序結束但 ASN 握著 handle）→
    /// 06:49:16 更新把 ASN 結束 → 06:49:36 新 ASN → 06:49:49 新 mux。舊判斷下 live 一直是舊 mux，沒有任何一輪下結論；
    /// 修正後 live 在崩潰後變成 None，兩輪（60 秒）內報一次，重開後不重複
    #[test]
    fn t1818_崩潰後兩分鐘內更新重開_舊ASN來得及報一次_新ASN不重複() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let t0 = 0u64; // 06:34:15
        let crash = t0 + (12 * 60 + 62) * 1000; // 06:47:17
        let exit_at = t0 + (14 * 60 + 61) * 1000; // 06:49:16
        let mut w = Watch::default();
        let mut reports = 0;
        let mut t = t0;
        while t < exit_at {
            // 崩潰之前活著；崩潰之後 live_pid 回 None（修正後）
            let o = if t < crash { obs(Some(M1), &["asn西川"]) } else { obs(None, &[]) };
            if let Some(inc) = w.tick(&o, t) {
                assert_eq!(inc.partners, ["asn西川"]);
                reports += 1;
            }
            write_state(&f, &mut w, t);
            t += TICK_MS;
        }
        assert_eq!(reports, 1, "新 ASN 起來之前，舊 ASN 就該報出這一次");
        // 06:49:36 新 ASN 載入狀態、06:49:49 起新 mux
        let mut w2 = Watch::load(&f, None);
        let new_start = exit_at + 20_000;
        assert_eq!(w2.tick(&obs(None, &[]), new_start), None);
        assert_eq!(w2.tick(&obs(Some(M2), &["asn西川"]), new_start + TICK_MS), None, "同一次崩潰不報第二次");
        assert_eq!(w2.tick(&obs(Some(M2), &["asn西川"]), new_start + 2 * TICK_MS), None);
    }

    /// #1837：新 ASN 啟動時讀到的上次狀態要留一行（只有程序編號與數量，不含夥伴名字）
    #[test]
    fn t1837_啟動時讀到的上次狀態_寫成一行_不含夥伴名字() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["機密夥伴名", "乙"]), 0);
        write_state(&f, &mut w, 0);
        // 夥伴數與還沒接回數讀終端對照表（已登記 2、暫時接不回 1），不是監看檔自己記的名單（那份記了 2 位、沒有還沒接回）
        let line = Watch::load(&f, None).startup_line(Some(Some(42)), (2, 1));
        assert!(line.contains(&format!("程序 {}", M1.0)), "{line}");
        assert!(line.contains("夥伴 3 位，還沒接回 1 位") && line.contains("42 秒前"), "{line}");
        assert!(!line.contains("機密夥伴名"), "不記名字：{line}");
        assert!(Watch::default().startup_line(None, (0, 0)).contains("無") && Watch::default().startup_line(None, (0, 0)).contains("沒有狀態檔"));
        let no_time = Watch::default().startup_line(Some(None), (0, 0));
        assert!(no_time.contains("狀態檔沒有監看寫入時間") && !no_time.contains("沒有狀態檔"), "{no_time}");
    }

    /// #1837：重開機丟掉狀態的情況，紀錄要講得出來
    #[test]
    fn t1837_開機時間變了丟掉記著的_啟動紀錄寫明() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::load(&f, Some(5_000_000));
        w.tick(&obs(Some(M1), &["甲"]), 0);
        write_state(&f, &mut w, 0);
        let line = Watch::load(&f, Some(9_999_999)).startup_line(Some(Some(1)), (0, 0));
        assert!(line.contains("開機時間變了"), "{line}");
        let same = Watch::load(&f, Some(5_000_100)).startup_line(Some(Some(1)), (0, 0));
        assert!(same.contains(&format!("程序 {}", M1.0)) && !same.contains("開機時間變了"), "{same}");
    }

    #[test]
    fn 暫時看不到又回來_不算掛掉() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 0);
        assert_eq!(w.tick(&obs(None, &[]), TICK_MS), None);
        assert_eq!(w.tick(&obs(Some(M1), &["甲"]), 2 * TICK_MS), None);
        assert_eq!(w.tick(&obs(None, &[]), 3 * TICK_MS), None, "又懷疑一次，懷疑的次數重新算");
        assert_eq!(w.tick(&obs(Some(M1), &["甲"]), 4 * TICK_MS), None);
    }

    #[test]
    fn 換成別的_mux_馬上算_舊的夥伴名單照記著的報() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲", "乙"]), 0);
        // 舊 mux 沒了、被下一次 ensure 起了新的；對照表那幾列已被移除
        let inc = w.tick(&obs(Some(M2), &[]), TICK_MS).expect("換了 mux 就是舊的沒了");
        assert_eq!(inc.partners, ["甲", "乙"]);
    }

    #[test]
    fn 我們自己收的不算掛掉_記號是這個_mux_而且晚於記下的時間() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 10_000);
        let mut gone = obs(None, &[]);
        gone.stopped = Some((M1.0, 20_000));
        assert_eq!(w.tick(&gone, 40_000), None);
        assert_eq!(w.tick(&gone, 70_000), None, "留記號的收法不算事故");
        // 記號是別的 mux 的、或比記下的時間早很多（上一個 mux 的記號）：不能拿來放過這一次
        let mut w2 = Watch::default();
        w2.tick(&obs(Some(M1), &["甲"]), 100_000);
        let mut other = obs(None, &[]);
        other.stopped = Some((999, 120_000));
        w2.tick(&other, 130_000);
        assert!(w2.tick(&other, 160_000).is_some(), "別的 mux 的記號不算");
        let mut w3 = Watch::default();
        w3.tick(&obs(Some(M1), &["甲"]), 100_000);
        let mut old = obs(None, &[]);
        old.stopped = Some((M1.0, 10_000));
        w3.tick(&old, 130_000);
        assert!(w3.tick(&old, 160_000).is_some(), "記號早於記下的時間，是更早收掉的上一個 mux");
    }

    /// #1860 F：工作管理員重啟（停了、馬上換成新服務）帶著停止記號，監看不下結論、不動十分鐘冷卻的紀錄；
    /// 沒有記號的同樣換服務才算事故（拿掉記號就會紅，證明測的是記號）
    #[test]
    fn t1860f_帶停止記號的換服務_不算事故_不動冷卻紀錄() {
        // 記下 M1 的時間 100_000；使用者重啟：記號是 M1、時間 110_000；下一輪看到的已是 M2（舊夥伴還沒接回，名單是空的）
        let mut stopped = obs(Some(M2), &[]);
        stopped.stopped = Some((M1.0, 110_000));
        let mut w = Watch::default();
        w.last_resume_at = Some(7);
        w.tick(&obs(Some(M1), &["甲", "乙"]), 100_000);
        assert_eq!(w.tick(&stopped, 130_000), None, "有記號的換服務不算事故");
        assert_eq!(w.last_resume_at, Some(7), "不動冷卻紀錄：使用者重啟不占十分鐘一次的自動接回額度");
        assert!(w.resume_quota_ok(7 + RESUME_GAP_MS), "冷卻照原本的時間算");
        // 對照：同樣的換服務、沒有記號，就是事故，而且會佔額度
        let mut w2 = Watch::default();
        w2.last_resume_at = Some(7);
        w2.tick(&obs(Some(M1), &["甲", "乙"]), 100_000);
        let inc = w2.tick(&obs(Some(M2), &[]), 130_000).expect("沒有記號就是事故");
        assert_eq!(inc.partners, ["甲", "乙"]);
    }

    /// 二審 1／5：重啟時 stop 寫了停止記號、新服務起不來（沒有服務了）：監看這一輪不當事故（有 notify_down 與存下的名單接手），
    /// 但記號只綁舊服務：之後別的服務（M2）起來、又掛掉，要照常報事故，不能被舊記號一直放過
    #[test]
    fn t1860f_起新服務失敗後_舊記號只放過舊服務_之後的服務掛了照常處理() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 100_000);
        let mut gone = obs(None, &[]);
        gone.stopped = Some((M1.0, 110_000));
        // 起不來：之後每一輪都看不到服務
        assert_eq!(w.tick(&gone, 130_000), None);
        assert_eq!(w.tick(&gone, 160_000), None, "舊服務是我們收的，不報事故");
        assert_eq!(w.tick(&gone, 190_000), None, "一直沒有服務也不重複報");
        // 之後使用者開了視窗（或再按重啟），M2 起來；記號檔還是 M1 的
        let mut m2 = obs(Some(M2), &["甲"]);
        m2.stopped = Some((M1.0, 110_000));
        assert_eq!(w.tick(&m2, 220_000), None);
        // M2 掛了：記號是 M1 的，不能放過
        let mut gone2 = obs(None, &[]);
        gone2.stopped = Some((M1.0, 110_000));
        assert_eq!(w.tick(&gone2, 250_000), None, "第一輪只是懷疑");
        let inc = w.tick(&gone2, 280_000).expect("M2 自己掛了，舊記號不能蓋掉它");
        assert_eq!(inc.partners, ["甲"]);
    }

    #[test]
    fn 沒有夥伴的服務不見了_也算一次事故_不接回也不佔接回額度() {
        let empty = Incident { partners: vec![], resume: false };
        let mut w = Watch::default();
        assert_eq!(w.tick(&obs(Some(M1), &[]), 0), None, "第一輪只記下");
        assert_eq!(w.tick(&obs(None, &[]), TICK_MS), None, "只掉一輪不算");
        assert_eq!(w.tick(&obs(None, &[]), 2 * TICK_MS), Some(empty.clone()), "11-10 30家用：裡面沒有夥伴也要有訊號");
        // 夥伴都自己關了，之後服務不見：也是沒有夥伴的那種（結束碼 0 的由呼叫端略過，見 empty_normal_exit）
        let mut w2 = Watch::default();
        w2.tick(&obs(Some(M1), &["甲"]), 0);
        w2.tick(&obs(Some(M1), &[]), TICK_MS);
        assert_eq!(w2.tick(&obs(None, &[]), 2 * TICK_MS), None);
        assert_eq!(w2.tick(&obs(None, &[]), 3 * TICK_MS), Some(empty));
        // 沒有夥伴的事故不佔接回額度：接著有夥伴的那台掛了照樣自動接回
        let mut w3 = Watch::default();
        w3.tick(&obs(Some(M1), &[]), 0);
        w3.tick(&obs(Some(M2), &["甲"]), TICK_MS);
        w3.tick(&obs(None, &[]), 2 * TICK_MS);
        assert!(w3.tick(&obs(None, &[]), 3 * TICK_MS).unwrap().resume, "前一次沒有夥伴，不算用掉十分鐘一次的接回");
        // ASN 自己收的（有記號）照舊不算
        let mut w4 = Watch::default();
        w4.tick(&obs(Some(M1), &[]), 100_000);
        let mut gone = obs(None, &[]);
        gone.stopped = Some((M1.0, 110_000));
        w4.tick(&gone, 130_000);
        assert_eq!(w4.tick(&gone, 160_000), None);
    }

    #[test]
    fn 監看連續看不到_十輪才算_只算一次_看得到了記恢復() {
        let mut b = Blind::default();
        for _ in 0..BLIND_ROUNDS - 1 {
            assert_eq!(b.step(false), BlindEvent::Same);
        }
        assert_eq!(b.step(false), BlindEvent::Became, "第 10 輪");
        for _ in 0..30 {
            assert_eq!(b.step(false), BlindEvent::Same, "只算一次");
        }
        assert_eq!(b.step(true), BlindEvent::Recovered);
        assert_eq!(b.step(true), BlindEvent::Same);
        // 中間看到一次就重新數
        for _ in 0..BLIND_ROUNDS - 1 {
            b.step(false);
        }
        b.step(true);
        assert_eq!(b.step(false), BlindEvent::Same);
        assert_eq!(blind_line("找不到終端服務的程式"), "看不到終端服務的狀態已經連續 10 輪（約 5 分鐘）：找不到終端服務的程式");
    }

    #[test]
    fn 監看看不到的通知檔_寫了讀得到_壞檔當沒有() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read_blind(d.path()), None);
        queue_blind(d.path(), 42);
        assert_eq!(read_blind(d.path()), Some(42));
        clear_blind(d.path());
        assert_eq!(read_blind(d.path()), None);
        std::fs::write(d.path().join(BLIND_FILE), "壞掉").unwrap();
        assert_eq!(read_blind(d.path()), None);
        assert!(!d.path().join(BLIND_FILE).exists());
        queue_blind(Path::new(""), 1);
    }

    #[test]
    fn 沒有夥伴而且正常結束_不算事故_被強制結束或崩潰才算() {
        let empty = Incident { partners: vec![], resume: false };
        assert!(empty_normal_exit(&empty, &exit_text(Some(0))));
        assert!(!empty_normal_exit(&empty, &exit_text(Some(1))), "被強制結束要算");
        assert!(!empty_normal_exit(&empty, &exit_text(Some(0xC000_00FD))), "崩潰（11-10 30家用 06:33 那種）要算");
        assert!(!empty_normal_exit(&empty, "結束碼不明（ASN 那時沒在看）"), "ASN 關著期間不見的也算");
        assert!(!empty_normal_exit(&Incident { partners: vec!["甲".into()], resume: true }, &exit_text(Some(0))), "有夥伴的照舊算");
        let line = incident_line(&empty, "崩潰（0xC00000FD，堆疊溢位）", None, 60, Some("事件記錄：…"));
        assert!(line.starts_with("終端服務停了：ASN 沒看到裡面有夥伴，沒有自動接回｜崩潰（0xC00000FD，堆疊溢位）"), "{line}");
    }

    #[test]
    fn 十分鐘內又掛_只通知不接回_隔夠久又可以接() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 0);
        w.tick(&obs(None, &[]), TICK_MS);
        let first = w.tick(&obs(None, &[]), 2 * TICK_MS).unwrap();
        assert!(first.resume);
        // 接回後新的 mux 起來又掛（不到十分鐘）
        let t = 3 * TICK_MS;
        w.tick(&obs(Some(M2), &["甲"]), t);
        w.tick(&obs(None, &[]), t + TICK_MS);
        let second = w.tick(&obs(None, &[]), t + 2 * TICK_MS).unwrap();
        assert!(!second.resume, "十分鐘內第二次只通知");
        // 又過了十分鐘以上
        let t2 = t + 2 * TICK_MS + RESUME_GAP_MS + 1;
        let m3 = (300, 3_000);
        w.tick(&obs(Some(m3), &["甲"]), t2);
        w.tick(&obs(None, &[]), t2 + TICK_MS);
        let third = w.tick(&obs(None, &[]), t2 + 2 * TICK_MS).unwrap();
        assert!(third.resume, "隔夠久再掛又可以接回一次");
        // 只通知的那一次不更新接回時間：不會因為連續掛而一直延後
        assert_eq!(w.last_resume_at, Some(t2 + 2 * TICK_MS));
    }

    #[test]
    fn 狀態檔_ASN_關著期間掛掉_下次啟動補報_重開機不重複接() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::load(&f, Some(5_000_000));
        w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
        write_state(&f, &mut w, 1_000);
        // ASN 關掉、mux 掛了、ASN 又開（開機時間沒變）：第一輪對照狀態檔發現 mux 不見
        let mut again = Watch::load(&f, Some(5_000_100));
        assert_eq!(again.tick(&obs(None, &[]), 900_000), None, "先懷疑一輪");
        let inc = again.tick(&obs(None, &[]), 930_000).expect("補報");
        assert_eq!(inc.partners, ["甲", "乙"]);
        // 開機時間變了（重開機）：夥伴是跟著電腦一起沒的，#788 會接，這裡丟掉記著的
        let mut rebooted = Watch::load(&f, Some(9_999_999));
        assert_eq!(rebooted.tick(&obs(None, &[]), 900_000), None);
        assert_eq!(rebooted.tick(&obs(None, &[]), 930_000), None, "重開機交給 #788，不重複接");
        // 壞檔當空的
        std::fs::write(&f, "壞掉").unwrap();
        assert_eq!(Watch::load(&f, None).tick(&obs(None, &[]), 0), None);
    }

    #[test]
    fn 通知檔_寫了讀得到_人數夾在零到一百_刪了就沒有() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read_notice(d.path()), None);
        queue_notice(d.path(), 250, false, 42);
        assert_eq!(read_notice(d.path()), Some((100, false, 42)));
        queue_notice(d.path(), 0, false, 43);
        assert_eq!(read_notice(d.path()), Some((100, false, 42)), "有夥伴的通知還在排隊：不拿 0 蓋掉");
        clear_notice(d.path());
        queue_notice(d.path(), 0, false, 43);
        assert_eq!(read_notice(d.path()), Some((0, false, 43)), "0＝ASN 沒看到夥伴，只通知服務停了");
        queue_notice(d.path(), 2, true, 44);
        assert_eq!(read_notice(d.path()), Some((2, true, 44)), "有夥伴的可以蓋掉 0");
        clear_notice(d.path());
        assert_eq!(read_notice(d.path()), None);
        std::fs::write(d.path().join(NOTICE_FILE), "壞掉").unwrap();
        assert_eq!(read_notice(d.path()), None);
        assert!(!d.path().join(NOTICE_FILE).exists(), "壞檔要刪掉，不然每輪都讀");
    }

    #[test]
    fn 接回丟到另一條執行緒_呼叫馬上回來_監看不會被等登入卡住() {
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<&'static str>();
        let t = std::time::Instant::now();
        assert!(dispatch("asn-mux-resume-test", move || {
            release_rx.recv().unwrap(); // 模擬卡在等登入
            done_tx.send("done").unwrap();
        }));
        assert!(t.elapsed() < std::time::Duration::from_secs(2), "dispatch 不能等工作做完");
        assert!(done_rx.try_recv().is_err(), "工作還在等，沒有完成");
        release_tx.send(()).unwrap();
        assert_eq!(done_rx.recv_timeout(std::time::Duration::from_secs(5)), Ok("done"));
    }

    #[test]
    fn 使用者自己結束_忘掉記著的_mux_之後不補報() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 0);
        write_state(&f, &mut w, 0);
        assert!(f.exists());
        note_user_quit(d.path(), None);
        assert!(!f.exists());
        // 下次啟動：沒有記著的 mux，mux 不在也不算事故
        let mut w2 = Watch::load(&f, None);
        assert_eq!(w2.tick(&obs(None, &[]), TICK_MS), None);
        assert_eq!(w2.tick(&obs(None, &[]), 2 * TICK_MS), None);
    }

    #[test]
    fn 事故後還沒接回來的夥伴記著_回來了或過十二小時就拿掉() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
        // 換成新 mux、夥伴都不在
        let inc = w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS).expect("事故");
        assert_eq!(inc.partners, ["甲", "乙"]);
        assert_eq!(w.lost, ["甲", "乙"]);
        // 甲接回來了
        w.tick(&obs(Some(M2), &["甲"]), 1_000 + 2 * TICK_MS);
        assert_eq!(w.lost, ["乙"]);
        // 乙一直沒回來，過 12 小時就不留了
        w.tick(&obs(Some(M2), &["甲"]), 1_000 + TICK_MS + LOST_KEEP_MS + 1);
        assert!(w.lost.is_empty());
    }

    #[test]
    fn 重開機後不留還沒接回來的_交給_788() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::load(&f, Some(1_000_000));
        w.tick(&obs(Some(M1), &["甲"]), 1_000);
        w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS);
        write_state(&f, &mut w, 1_000 + TICK_MS);
        assert_eq!(Watch::load(&f, Some(1_000_000)).lost, ["甲"]);
        assert!(Watch::load(&f, Some(1_000_000 + 10 * 3_600_000)).lost.is_empty());
    }

    #[test]
    fn 自己結束的_不算還沒接回_也不算可能剛掛_同名又開起來就拿掉() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
        w.note_exited(&["乙".into()], 1_500);
        write_state(&f, &mut w, 1_500);
        assert_eq!(pending_members(&f, 2_000), ["甲"], "乙確定結束了");
        assert_eq!(exited_members(&f, 2_000), ["乙"]);
        // 服務真的中斷：只接回甲
        let inc = w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS).unwrap();
        assert_eq!(inc.partners, ["甲"]);
        // 同名的又開起來了
        w.tick(&obs(Some(M2), &["乙"]), 1_000 + 2 * TICK_MS);
        write_state(&f, &mut w, 1_000 + 2 * TICK_MS);
        assert!(exited_members(&f, 1_000 + 2 * TICK_MS).is_empty());
        // 記太久的不算
        let mut w2 = Watch::default();
        w2.note_exited(&["丙".into()], 1_000);
        write_state(&f, &mut w2, 1_000);
        assert!(exited_members(&f, 1_000 + LOST_KEEP_MS + 1).is_empty());
    }

    #[test]
    fn 橋接核心讀的名單_事故後的加上最近還看得到的_狀態檔太舊就只看事故後的() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        assert!(pending_members(&f, 5_000).is_empty());
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
        write_state(&f, &mut w, 1_000);
        assert_eq!(pending_members(&f, 2_000), ["甲", "乙"], "最近還看得到的（可能剛掛）");
        assert!(pending_split(&f, 2_000).0.is_empty(), "還沒確定中斷");
        w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS);
        write_state(&f, &mut w, 1_000 + TICK_MS);
        assert_eq!(pending_members(&f, 1_000 + TICK_MS), ["甲", "乙"], "事故後還沒接回來的");
        let (lost, recent) = pending_split(&f, 1_000 + TICK_MS);
        assert_eq!((lost.len(), recent.len()), (2, 0), "事故後的才算確定中斷");
        assert!(pending_members(&f, 1_000 + TICK_MS + LOST_KEEP_MS + 1).is_empty(), "過 12 小時不留");
        // 監看很久沒寫狀態檔：監看沒在跑，不拿「還看得到的夥伴」當依據
        let mut w2 = Watch::default();
        w2.tick(&obs(Some(M1), &["丙"]), 1_000);
        write_state(&f, &mut w2, 1_000);
        assert!(pending_members(&f, 1_000 + 600_000).is_empty());
    }

    /// 把檔案時間往前調（用來證明判斷不看它）
    fn age_file(f: &Path, secs: u64) {
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(secs);
        std::fs::File::options().write(true).open(f).unwrap().set_modified(old).unwrap();
    }

    /// 缺欄位的狀態檔：沒有 `watch_at`、沒有 `seen.parked`
    const OLD_STATE: &str = r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[{"id":"p_00000000000000000002","label":"乙"}],"lost_at":1000,"exited":[]}"#;

    #[test]
    fn _2578_p1_新鮮看寫入時間_不看檔案時間_兩個方向() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let now = 10_000_000u64;
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["丙"]), now);
        // 檔案時間舊、寫入時間新＝新鮮
        write_state(&f, &mut w, now);
        age_file(&f, 600);
        assert_eq!(pending_split(&f, now), (vec![], vec!["丙".into()]));
        // 檔案時間新（剛寫完）、寫入時間舊＝不新鮮
        write_state(&f, &mut w, now - 600_000);
        assert!(pending_split(&f, now).1.is_empty());
        // 邊界與時鐘倒退：差多少看絕對值
        write_state(&f, &mut w, now);
        for (at, fresh) in [(now + STATE_FRESH_MS, true), (now + STATE_FRESH_MS + 1, false), (now - STATE_FRESH_MS, true), (now - STATE_FRESH_MS - 1, false)] {
            assert_eq!(!pending_split(&f, at).1.is_empty(), fresh, "現在時刻 {at}");
        }
    }

    #[test]
    fn _2578_p1_沒有寫入時間不算新鮮_監看寫過一次就有() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        std::fs::write(&f, OLD_STATE).unwrap();
        // 現在時刻給很小的值：缺這一欄如果被當成 0，就會變成新鮮
        let (lost, recent) = pending_split(&f, 2_000);
        assert!(recent.is_empty(), "檔案剛寫的也不算");
        assert_eq!(lost, ["乙"], "還沒接回的照舊讀得到");
        let mut w = Watch::load(&f, None);
        write_state(&f, &mut w, 2_000);
        assert_eq!(pending_split(&f, 2_000).1, ["甲"]);
    }

    #[test]
    fn _2578_p1_啟動紀錄年齡看寫入時間_分得出沒有檔與沒有時間() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let none = Watch::load(&f, None);
        assert_eq!(none.written_age(&f, 5_000), None, "沒有狀態檔");
        // 舊版寫的：有檔、沒有監看寫入時間
        std::fs::write(&f, OLD_STATE).unwrap();
        let old = Watch::load(&f, None);
        assert_eq!(old.written_age(&f, 5_000), Some(None));
        // 檔案時間是十分鐘前，監看寫入是 42 秒前：照監看寫入算
        let mut w = Watch::default();
        write_state(&f, &mut w, 1_000_000);
        age_file(&f, 600);
        let loaded = Watch::load(&f, None);
        let age = loaded.written_age(&f, 1_042_000);
        assert_eq!(age, Some(Some(42)));
        assert!(loaded.startup_line(age, (0, 0)).contains("狀態檔 42 秒前寫入"));
        // 接線：啟動紀錄的年齡在 load 之後用它算，監看正式碼不再讀檔案時間
        let src = crate::settings::src_scan::prod_source(include_str!("mux_watch.rs").replace("\r\n", "\n"));
        let load = src.find("let mut w = Watch::load(&file, ").expect("啟動讀狀態檔");
        let age = src.find("let age = w.written_age(&file, crate::heartbeat::now_ms());").expect("啟動紀錄年齡");
        assert!(load < age);
        assert!(!src.contains(concat!("modified", "()")), "不看檔案時間");
    }

    #[test]
    fn _2578_p1_parked_寫進狀態檔_事故名單照舊() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        let with_parked = |who: &str| Observed { parked: vec![who.into()], ..obs(Some(M1), &["甲"]) };
        let saved = || serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&f).unwrap()).unwrap();
        let mut w = Watch::default();
        w.tick(&with_parked("丁"), 0);
        write_state(&f, &mut w, 0);
        assert_eq!(saved()["seen"]["parked"], serde_json::json!([Member::from("丁")]));
        // 同一個服務的下一輪照這一輪看到的更新
        w.tick(&with_parked("戊"), TICK_MS);
        write_state(&f, &mut w, TICK_MS);
        assert_eq!((saved()["seen"]["parked"].clone(), saved()["seen"]["partners"].clone()), (serde_json::json!([Member::from("戊")]), serde_json::json!([Member::from("甲")])));
        assert_eq!(pending_split(&f, TICK_MS).1, ["甲"], "收發室的名單不含 parked");
        // 重開讀回來後換了服務：事故與接回的名單只看原本那份
        let mut again = Watch::load(&f, None);
        assert_eq!(again.seen.as_ref().map(|s| s.parked.clone()), Some(vec!["戊".into()]));
        let inc = again.tick(&obs(Some(M2), &[]), 2 * TICK_MS).expect("換服務算事故");
        assert_eq!(inc.partners, ["甲"]);
        assert_eq!(again.lost, ["甲"]);
        // 空的不寫出
        write_state(&f, &mut again, 2 * TICK_MS);
        assert!(saved()["seen"].is_object() && saved()["seen"].get("parked").is_none(), "{}", saved());
    }

    /// 寫不進去只在變壞的那一次記一行、恢復時再記一行；記的內容沒有夥伴名與路徑
    #[test]
    fn _2578_p1_狀態檔寫不進去記一次_連續失敗不重複_恢復再記一次() {
        let d = tempfile::tempdir().unwrap();
        // 上一層是一般檔案：建不出資料夾，一定寫不進去
        let blocker = d.path().join("blocker");
        std::fs::write(&blocker, "x").unwrap();
        let f = blocker.join(STATE_FILE);
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["機密夥伴名"]), 0);
        let first = write_state(&f, &mut w, 0).expect("第一次寫不進去要記");
        assert!(!f.exists(), "前提：真的沒寫進去");
        assert!(first.contains("寫不進去") && first.contains("系統代碼"), "{first}");
        assert!(!first.contains("機密夥伴名") && !first.contains("blocker") && !first.contains(STATE_FILE), "只放原因：{first}");
        assert_eq!(write_state(&f, &mut w, TICK_MS), None, "連續失敗不重複記");
        assert_eq!(write_state(&f, &mut w, 2 * TICK_MS), None);
        std::fs::remove_file(&blocker).unwrap();
        let back = write_state(&f, &mut w, 3 * TICK_MS).expect("恢復要記");
        assert!(f.exists() && back.contains("已恢復"), "{back}");
        assert_eq!(write_state(&f, &mut w, 4 * TICK_MS), None, "正常寫入不記");
        // 又壞了：再記一次
        std::fs::remove_dir_all(&blocker).unwrap();
        std::fs::write(&blocker, "x").unwrap();
        assert!(write_state(&f, &mut w, 5 * TICK_MS).is_some_and(|l| l.contains("寫不進去")));
        // 回傳的那一行確實寫進紀錄
        let src = crate::settings::src_scan::prod_source(include_str!("watch_ledger.rs").replace("\r\n", "\n"));
        let body = src.split("fn put(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body.contains("if let Some(l) = &line {") && body.contains("elog!(\"{l}\");"), "{body}");
    }

    /// #2578 S0：哪些結束碼算當掉
    #[test]
    fn _2578_當掉類結束碼的範圍() {
        for c in [0xC000_0000u32, 0xC000_0005, 0xC000_00FD, 0xC000_0409, 0xCFFF_FFFF, 0x4001_0004] {
            assert!(crash_exit_code(c as i32), "0x{c:08X} 是當掉類");
        }
        for c in [0u32, 1, 259, 0x4001_0003, 0x4001_0005, 0xBFFF_FFFF, 0xC000_013A, 0xD000_0000, 0xFFFF_FFFF] {
            assert!(!crash_exit_code(c as i32), "0x{c:08X} 照舊當自己結束");
        }
    }

    /// #2578 S0：ui.log 那一行要有編號、十進位與十六進位的結束碼、判成哪一種
    #[test]
    fn _2578_結束碼那一行_十進位與十六進位() {
        let crash = partner_exit_line("7", -1_073_740_791, false);
        assert_eq!(crash, "終端：夥伴程式的結束碼（編號 7）：-1073740791（0xC0000409），判成當掉");
        assert_eq!(partner_exit_line("7", 0, false), "終端：夥伴程式的結束碼（編號 7）：0（0x00000000），判成自己結束");
        assert!(partner_exit_line("8", -1, false).contains("-1（0xFFFFFFFF），判成自己結束"));
        assert!(partner_exit_line("9", -1_073_740_791, true).contains("判成當掉類（這條路只記錄，照舊收掉）"));
        assert_eq!(partner_exit_line("9", 1, true), partner_exit_line("9", 1, false), "不是當掉類的兩條路寫法一樣");
        let two: [(Member, i32); 3] = [("甲".into(), -1_073_740_791), ("乙".into(), -1_073_740_791), ("丙".into(), 0x4001_0004)];
        assert_eq!(crash_reason(&two), "夥伴程式異常結束（結束碼 0xC0000409、0x40010004）");
    }

    /// #2578 S0：舊版寫的狀態檔沒有當掉接回的時間欄，照樣讀得進
    #[test]
    fn _2578_舊狀態檔沒有當掉接回欄_照樣讀得進() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        std::fs::write(&f, r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[],"lost_at":0,"exited":[]}"#).unwrap();
        let w = Watch::load(&f, None);
        assert_eq!((w.last_resume_at, w.last_crash_resume_at), (Some(7), None));
        assert!(w.seen_mux_is(M1));
    }

    #[test]
    fn 結束碼白話對照() {
        assert_eq!(exit_text(Some(259)), "還在但連不上");
        assert_eq!(exit_text(Some(0)), "正常結束（結束碼 0）");
        assert_eq!(exit_text(Some(1)), "結束碼 1（可能是被強制結束）");
        assert_eq!(exit_text(Some(0xC00000FD)), "崩潰（0xC00000FD，堆疊溢位）");
        assert_eq!(exit_text(Some(0xC0000005)), "崩潰（0xC0000005，存取違規）");
        assert_eq!(exit_text(Some(0xC0000409)), "崩潰（0xC0000409，堆疊緩衝區溢位／快速失敗）");
        assert_eq!(exit_text(Some(0xC0000374)), "崩潰（0xC0000374）");
        assert_eq!(exit_text(Some(42)), "結束碼 42");
        assert_eq!(exit_text(Some(0x40010004)), "結束碼 1073807364（0x40010004）");
        assert_eq!(exit_text(None), "結束碼不明（讀不到）");
    }

    #[test]
    fn 事故那一行_格式與時間() {
        let inc = Incident { partners: vec!["甲".into(), "乙".into()], resume: true };
        // 2026-11-09 02:00:41 UTC ＝ 台北 10:00:41
        let utc = 1_794_189_641_000u64 - 1_794_189_641_000 % 86_400_000 + (2 * 3600 + 41) * 1000;
        assert_eq!(taipei_hms(utc), "10:00:41");
        let line = incident_line(&inc, "崩潰（0xC00000FD，堆疊溢位）", Some(utc), 6 * 3600 + 45 * 60 + 9, None);
        assert_eq!(line, "終端服務中斷：2 位夥伴（甲、乙），自動接回｜崩潰（0xC00000FD，堆疊溢位）｜最後看到它活著是 10:00:41（台北）｜這台 ASN 已經跑了 6 小時 45 分");
        let cool = incident_line(&Incident { partners: vec!["甲".into()], resume: false }, "x", None, 59, None);
        assert_eq!(cool, "終端服務中斷：1 位夥伴（甲），十分鐘內又中斷，只通知不接回｜x｜最後看到它活著的時間不明｜這台 ASN 已經跑了 0 小時 0 分");
    }

    struct Fake {
        code: Option<u32>,
        closed: std::rc::Rc<std::cell::RefCell<Vec<u32>>>,
        pid: u32,
    }
    impl ProcHandle for Fake {
        fn exit_code(&self) -> Option<u32> {
            self.code
        }
    }
    impl Drop for Fake {
        fn drop(&mut self) {
            self.closed.borrow_mut().push(self.pid);
        }
    }

    #[test]
    fn 控制代碼_第一次看到就開_換了就關舊的_事故讀結束碼後關掉() {
        let closed = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let opened = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let (c2, o2) = (closed.clone(), opened.clone());
        let open = move |pid: u32| -> Option<Box<dyn ProcHandle>> {
            o2.borrow_mut().push(pid);
            Some(Box::new(Fake { code: Some(0xC00000FD), closed: c2.clone(), pid }))
        };
        let mut t = Tracker::new(true);
        t.observe(&obs(Some(M1), &["甲"]), 1_000, &open);
        t.observe(&obs(Some(M1), &["甲"]), 2_000, &open);
        assert_eq!(*opened.borrow(), [100], "同一個 mux 只開一次");
        assert_eq!(t.last_alive_ms, Some(2_000));
        t.observe(&obs(None, &[]), 3_000, &open);
        assert_eq!(t.last_alive_ms, Some(2_000), "看不到時不更新");
        assert_eq!(t.take_reason(), "崩潰（0xC00000FD，堆疊溢位）");
        assert_eq!(*closed.borrow(), [100], "讀完就關");
        // 換成別的 mux：舊的關掉、開新的
        t.observe(&obs(Some(M1), &["甲"]), 4_000, &open);
        t.observe(&obs(Some(M2), &["甲"]), 5_000, &open);
        assert_eq!(*opened.borrow(), [100, 100, 200]);
        assert_eq!(*closed.borrow(), [100, 100]);
        drop(t);
        assert_eq!(*closed.borrow(), [100, 100, 200]);
    }

    #[test]
    fn 沒有控制代碼_說不明() {
        let none = |_pid: u32| -> Option<Box<dyn ProcHandle>> { None };
        let mut t = Tracker::new(true);
        assert_eq!(t.take_reason(), "結束碼不明（ASN 那時沒在看）");
        t.observe(&obs(Some(M1), &["甲"]), 1_000, &none);
        assert_eq!(t.take_reason(), "結束碼不明（拿不到程序控制代碼）");
        let mut other = Tracker::new(false);
        other.observe(&obs(Some(M1), &["甲"]), 1_000, &none);
        assert_eq!(other.take_reason(), "這個平台讀不到結束碼");
        assert_eq!(other.last_alive_ms, Some(1_000));
    }

    #[test]
    fn 記著的終端服務是重開機前的_新起的終端服務不算事故_同一次開機換掉才算() {
        let mut w = Watch { boot: Some(1_000_000), ..Default::default() };
        // 重開機前記下的 mux（建立時間早於這次開機）：開機時間沒能讓 load 丟掉它
        w.seen = Some(Seen { mux: (10, 500_000), partners: vec!["甲".into(), "乙".into()], at: 600_000, ..Default::default() });
        let fresh = Observed { live: Some((20, 1_100_000)), partners: vec![], stopped: None, ..Default::default() };
        assert_eq!(w.tick(&fresh, 1_200_000), None, "新起的 mux 不是這次開機的事故，交給開機接回");
        assert!(w.lost.is_empty(), "也不算還沒接回");
        assert_eq!(w.seen.as_ref().map(|s| s.mux), Some((20, 1_100_000)), "改記新的");
        // 這次開機的 mux 之後被換掉，才是真的事故
        w.seen = Some(Seen { mux: (20, 1_100_000), partners: vec!["丙".into()], at: 1_150_000, ..Default::default() });
        let newer = Observed { live: Some((30, 1_300_000)), partners: vec![], stopped: None, ..Default::default() };
        let inc = w.tick(&newer, 1_400_000).expect("同一次開機換掉 mux 要算事故");
        assert_eq!(inc.partners, ["丙"]);
    }

    #[test]
    fn 開機時間讀不到_照原本的判斷() {
        let mut w = Watch::default();
        w.seen = Some(Seen { mux: (10, 500_000), partners: vec!["甲".into()], at: 600_000, ..Default::default() });
        let fresh = Observed { live: Some((20, 1_100_000)), partners: vec![], stopped: None, ..Default::default() };
        assert!(w.tick(&fresh, 1_200_000).is_some(), "沒有開機時間就不能斷定是重開機前的紀錄");
    }

    fn ev(app: &str, pid: &str, at_ms: u64) -> CrashEvent {
        CrashEvent { app: app.into(), module: "ntdll.dll".into(), code: "0xC00000FD".into(), offset: "0x0000000000032CC6".into(), pid: pid.into(), at_ms }
    }

    struct FakeLog(Option<Vec<CrashEvent>>);
    impl EventSource for FakeLog {
        fn crashes(&self) -> Option<Vec<CrashEvent>> {
            self.0.clone()
        }
    }

    #[test]
    fn 事件記錄_十六進位與程序編號整理() {
        assert_eq!(hex_text("0xC00000FD").as_deref(), Some("0xc00000fd"));
        assert_eq!(hex_text("0x0000000000032CC6").as_deref(), Some("0x32cc6"));
        assert_eq!(hex_text("0x0").as_deref(), Some("0x0"));
        assert_eq!(hex_text("不是數字"), None);
        assert_eq!(hex_text(""), None);
        assert_eq!(parse_pid("0x1a2c"), Some(0x1a2c));
        assert_eq!(parse_pid("6700"), Some(6700));
        assert_eq!(parse_pid("亂"), None);
    }

    #[test]
    fn 事件記錄_挑對的那一筆_讀不到與沒紀錄各有說法() {
        let utc = 1_794_189_641_000u64 - 1_794_189_641_000 % 86_400_000 + (2 * 3600 + 46) * 1000;
        let events = vec![ev("wezterm-mux-server.exe", "0x1a2c", utc), ev("wezterm-mux-server.exe", "0x9999", utc + 5), ev("other.exe", "0x1a2c", utc + 9)];
        let pick = pick_event(&events, Some(0x1a2c)).unwrap();
        assert_eq!((pick.app.as_str(), pick.at_ms), ("wezterm-mux-server.exe", utc), "程式名稱要完全相符、程序編號要一樣");
        assert!(pick_event(&events, Some(1)).is_none());
        assert!(pick_event(&events, None).is_some(), "沒握著 mux 就不比對編號");
        let found = lookup_crash_text(&FakeLog(Some(events)), Some(0x1a2c));
        assert_eq!(found, "事件記錄：wezterm-mux-server.exe 崩潰，出錯模組 ntdll.dll，例外碼 0xc00000fd，偏移 0x32cc6，10:00:46（台北）");
        assert_eq!(lookup_crash_text(&FakeLog(Some(vec![])), Some(1)), "事件記錄沒有這次的紀錄");
        assert_eq!(lookup_crash_text(&FakeLog(None), Some(1)), "事件記錄讀不到");
        // 完整的一行
        let inc = Incident { partners: vec!["甲".into(), "乙".into()], resume: true };
        let last = utc - 5_000;
        let line = incident_line(&inc, "崩潰（0xC00000FD，堆疊溢位）", Some(last), 6 * 3600 + 45 * 60, Some(&found));
        assert_eq!(
            line,
            "終端服務中斷：2 位夥伴（甲、乙），自動接回｜崩潰（0xC00000FD，堆疊溢位）｜最後看到它活著是 10:00:41（台北）｜這台 ASN 已經跑了 6 小時 45 分｜事件記錄：wezterm-mux-server.exe 崩潰，出錯模組 ntdll.dll，例外碼 0xc00000fd，偏移 0x32cc6，10:00:46（台北）"
        );
        println!("{line}");
    }

    #[test]
    fn 事件記錄_不開別的程式_只讀六個欄位() {
        let all = include_str!("mux_watch.rs").replace("\r\n", "\n");
        let src = &crate::settings::src_scan::prod_source(all);
        for bad in [concat!("Command", "::new"), concat!("power", "shell"), concat!("wevt", "util"), concat!("std::", "process")] {
            assert!(!src.contains(bad), "不能出現 {bad}");
        }
        assert_eq!(
            EVENT_FIELDS,
            ["Event/EventData/Data[@Name='AppName']", "Event/EventData/Data[@Name='ModuleName']", "Event/EventData/Data[@Name='ExceptionCode']", "Event/EventData/Data[@Name='FaultingOffset']", "Event/EventData/Data[@Name='ProcessId']", "Event/System/TimeCreated/@SystemTime"]
        );
        assert_eq!(src.matches("\"Event/").count(), 6, "原始碼裡只有這六條路徑");
        assert!(EVENT_QUERY.contains("EventID=1000") && EVENT_QUERY.contains("Data[@Name='AppName']='wezterm-mux-server.exe'") && EVENT_QUERY.contains("timediff(@SystemTime) <= 300000"));
        assert_eq!(src.matches("wide(\"Application\")").count(), 1, "只查 Application");
    }

    #[test]
    fn 只用唯讀權限開控制代碼_不呼叫結束程序() {
        let all = include_str!("mux_watch.rs").replace("\r\n", "\n");
        let src = &crate::settings::src_scan::prod_source(all);
        assert!(!src.contains(concat!("Terminate", "Process")));
        assert!(!src.contains(concat!("PROCESS_", "TERMINATE")));
        assert!(!src.contains(concat!("PROCESS_", "ALL_ACCESS")));
        let calls: Vec<String> = src.match_indices(concat!("OpenProcess", "(")).map(|(i, _)| src[i..].chars().take(80).collect()).collect();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].starts_with("OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)"));
    }

    #[test]
    fn t1887_等下一輪_有人要求就提早結束_沒有就等滿() {
        use std::cell::Cell;
        let slept = Cell::new(0u64);
        let sleep = |ms: u64| slept.set(slept.get() + ms);
        assert!(!wait_tick(30_000, 1_000, &sleep, &|| false), "沒人要求，等滿");
        assert_eq!(slept.get(), 30_000);
        slept.set(0);
        let polls = Cell::new(0);
        let take = || {
            polls.set(polls.get() + 1);
            polls.get() > 3
        };
        assert!(wait_tick(30_000, 1_000, &sleep, &take), "第四次問到要求，提早結束");
        assert_eq!(slept.get(), 3_000, "只等了三秒，不是三十秒");
    }

    /// 服務卡住但程序還在：監看只看程序在不在，自己看不出事。兩扇視窗同時讀不到畫面，就要把等待叫醒、馬上重看
    #[test]
    fn t1887_服務卡住_程序還在_兩扇視窗讀畫面失敗_要叫醒監看重看() {
        use crate::launch::screen_watch::{Pace, Schedule};
        let mut w = Watch::default();
        // 程序一直在：每一輪都是同一個 mux，沒有事故（只看程序的監看看不出來）
        assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), 0), None);
        assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), TICK_MS), None);
        let mut s = Schedule::default();
        let wins = [("甲".to_string(), Pace::Frequent), ("乙".to_string(), Pace::Frequent)];
        s.due(TICK_MS, &wins, Some(u64::MAX));
        s.done("甲", Pace::Frequent, false, TICK_MS);
        assert!(!s.take_wake(TICK_MS), "一扇失敗不叫");
        let _ = take_recheck();
        let slept = std::cell::Cell::new(0u64);
        let woke_one = wait_tick(TICK_MS, 1_000, &|ms| slept.set(slept.get() + ms), &take_recheck);
        assert!(!woke_one && slept.get() == TICK_MS, "只有一扇失敗，等待照常等滿");
        s.done("乙", Pace::Frequent, false, TICK_MS + 5_000);
        // 和 term.rs 的讀畫面迴圈同一步：兩扇都失敗 → 要求監看重看
        if s.take_wake(TICK_MS + 5_000) {
            request_recheck();
        }
        let slept = std::cell::Cell::new(0u64);
        let woke = wait_tick(TICK_MS, 1_000, &|ms| slept.set(slept.get() + ms), &take_recheck);
        assert!(woke, "兩扇都失敗，等待要被叫醒");
        assert_eq!(slept.get(), 0, "馬上就重看，不用再等");
    }

    /// mux 看不到、但記錄檔記的已經不是我們在看的那個：不等第二輪，馬上算事故
    #[test]
    fn t1887_pid_跟記錄對不上_馬上算事故_記錄檔沒變就還是等兩輪() {
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 0);
        let moved = Observed { live: None, record: Some(M2), ..Default::default() };
        let inc = w.tick(&moved, TICK_MS).expect("記錄換成別的 mux 了，第一輪就下結論");
        assert_eq!(inc.partners, ["甲"]);
        // 記錄檔還是同一筆（程序暫時查不到）：照舊要連續兩輪
        let mut w = Watch::default();
        w.tick(&obs(Some(M1), &["甲"]), 0);
        let same = Observed { live: None, record: Some(M1), ..Default::default() };
        assert_eq!(w.tick(&same, TICK_MS), None);
        assert!(w.tick(&same, 2 * TICK_MS).is_some());
    }
}
