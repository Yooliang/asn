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
mod tests;
