//! 認得的夥伴（todo-next-202、#766）：收發室每次更新名單時，把目前看得到的夥伴存檔（known-partners.json），鍵是夥伴代號（#2479）。
//! 名字只存來寫給人看、開視窗、給 name_gate 當冷啟動顯示名。以名字為鍵的舊檔 known-windows.json 留在原地，不讀也不刪。
//! 重開機或重開 ASN 後，夥伴視窗要過一陣子才會陸續接回來；這段時間寄給「存檔裡有、名單裡還沒有」的夥伴的信，
//! 不退回、不 ack（留在後台信箱），群組點名的游標不前進，等它接回來再依序送；等太久才照原本的做法退回並講明。
//! 本人在收發室跑著的時候關掉的視窗（從名單消失）立刻從存檔拿掉，照原本的做法退回。
//! 檔案壞了就當沒有（不影響收信），暫時讀不到的、較新版本寫的不覆寫；寫檔一律原子寫入；只留最近 7 天看過、最多 200 位。
//! 本人關掉、或在帳號層封存的夥伴不留在存檔裡（重開機後不接回）：封存名單記在同一個檔案的 archived，見 [`Known::set_archived`]。
//! #767 共用這份檔案：多記對話編號、資料夾、是不是 ASN 開的、原本的權限與開機時間，重開機後自動接回要用（見 launch::auto_resume）。
use super::name_gate::is_compliant;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const KNOWN_FILE: &str = "known-partners.json";
const VERSION: u64 = 1;
const KEEP_MS: u64 = 7 * 24 * 3_600_000;
const MAX_PARTNERS: usize = 200;
/// 名單沒有變動時，「最後看到的時間」至少隔這麼久寫回檔案一次（不然名單連續 7 天不變，重開後全部被當成過期）
const REFRESH_SAVE_MS: u64 = 3_600_000;

/// 重開機後接回要用的資料（#767）。只有 Claude 視窗有。不含對話內容
#[derive(Clone, Default, Debug, PartialEq)]
pub struct WindowFacts {
    pub session: String,
    pub cwd: String,
    /// ASN 開的視窗才接回；使用者自己開的不動
    pub asn_opened: bool,
    /// 原本的權限旗標（只留認得的，見 launch::auto_resume）
    pub perm: Vec<String>,
    pub hidden: bool,
}

/// 接回要用的一筆（代號、顯示名、引擎＋資料）
#[derive(Clone, Debug, PartialEq)]
pub struct KnownEntry {
    /// 夥伴代號（存檔讀出來的列、終端服務中斷的接回名單裡補的空列都有）
    pub id: Option<PartnerId>,
    /// 顯示名：寫給人看、開視窗用
    pub name: String,
    pub engine: String,
    pub facts: WindowFacts,
    /// 最後看到的時間（毫秒）：同一段對話在存檔裡有好幾列時，用它挑最新的一列（#2475）
    pub seen: u64,
}

/// 開機時間容許的誤差：開機時間是用「現在－開機至今」算的，校時會讓它飄。
/// 取 1 分鐘：太寬會把「開機後幾分鐘內又重開」算成同一次開機（30家用 11-04 09:48、09:50 連續重開兩次，
/// 第一次開機就登入的話第二次就不接回）；校時造成的誤判最多多接一次，已開著的視窗會跳過，所以寧可窄
pub const BOOT_TOLERANCE_MS: u64 = 60_000;

/// 一位認得的夥伴
#[derive(Clone, Debug)]
struct Row {
    /// 目前的顯示名
    shown: String,
    /// 最後一個合規（ASN 命名規則）的顯示名：改成不合規則的名字也留著上一個
    good: Option<String>,
    engine: String,
    alias: Option<String>,
    /// 最後看到的時間
    seen: u64,
}

/// 存檔讀到哪裡（和夥伴目錄存檔同樣的分法）
#[derive(Clone, Copy, Default, Debug, PartialEq)]
enum Disk {
    /// 讀成了、沒有檔、或壞檔（當沒有，之後蓋掉）
    #[default]
    Usable,
    /// 暫時讀不到：寫檔前再讀一次，讀成之前不寫
    Unread,
    /// 較新版本寫的：不用、不覆寫
    Newer,
}

#[derive(Default, Debug)]
pub struct Known {
    modes: crate::key_tables::SessionIdTable<modes::Mode>,
    archived_workers: archived_workers::ArchivedWorkers,
    disk: Disk,
    rows: HashMap<PartnerId, Row>,
    dirty: bool,
    /// 上次寫檔（或讀檔）的時間
    saved_at: u64,
    facts: HashMap<PartnerId, WindowFacts>,
    /// 這份名單是哪一次開機記的（毫秒時間）
    boot_ms: Option<u64>,
    /// 後台記的「已封存」夥伴。只含我們認得或看得到的。
    /// 封存的視窗可能還開著、每輪名單都看得到，所以光 forget 不夠：touch／set_facts 看到這裡有的代號一律不記，
    /// 重開機後與終端服務中斷後接回也要排除（見 launch::auto_resume）
    archived: HashSet<PartnerId>,
}

impl Known {
    pub fn load(file: &Path, now: u64) -> Known {
        let mut k = Known { saved_at: now, ..Default::default() };
        let t = match std::fs::read_to_string(file) {
            Ok(t) => t,
            Err(e) => {
                // 沒有檔、內容不是合法文字（壞檔）當沒有；其餘（被占用、權限…）是暫時讀不到
                if !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData) {
                    k.disk = Disk::Unread;
                }
                return k;
            }
        };
        let Ok(v) = serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')) else { return k };
        // 先看版本再解結構：較新版本的結構可能完全不同，不能當成壞檔蓋掉；版本欄位不是數字也認不得，同樣不讀不寫
        if v.get("version").is_some_and(|n| n.as_u64() != Some(VERSION)) {
            k.disk = Disk::Newer;
            return k;
        }
        for (code, e) in v.get("partners").and_then(Value::as_object).into_iter().flatten() {
            let Ok(id) = code.parse::<PartnerId>() else { continue };
            let seen = e.get("seen").and_then(Value::as_u64).unwrap_or(0);
            let text = |key: &str| e.get(key).and_then(Value::as_str).unwrap_or("").to_string();
            let shown = text("name");
            if shown.is_empty() || now.saturating_sub(seen) >= KEEP_MS {
                continue;
            }
            let good = Some(text("good")).filter(|g| is_compliant(g));
            let alias = Some(text("alias")).filter(|a| is_compliant(a) && !is_compliant(&shown));
            k.rows.insert(id.clone(), Row { shown, good, engine: text("engine"), alias, seen });
            let perm: Vec<String> = e.get("perm").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
            let facts = WindowFacts { session: text("session"), cwd: text("cwd"), asn_opened: e.get("asn_opened").and_then(Value::as_bool).unwrap_or(false), perm, hidden: e.get("hidden").and_then(Value::as_bool).unwrap_or(false) };
            if facts != WindowFacts::default() {
                k.facts.insert(id, facts);
            }
        }
        k.boot_ms = v.get("boot_ms").and_then(Value::as_u64);
        k.load_modes(&v, now);
        k.archived = v
            .get("archived")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|code| code.as_str()?.parse::<PartnerId>().ok())
            .collect();
        k.load_archived_workers(&v);
        k.clear_duplicate_aliases();
        k
    }

    /// 存檔這次沒讀進來的原因（給呼叫端寫 log）
    pub fn load_note(&self) -> Option<&'static str> {
        match self.disk {
            Disk::Usable => None,
            Disk::Unread => Some("known-partners.json temporarily unreadable: will retry before writing"),
            Disk::Newer => Some("known-partners.json written by a newer or unrecognized version: not used, not overwritten"),
        }
    }

    /// 先前暫時讀不到的存檔讀成了：記憶體裡沒有的列接回來（這段時間看到的以記憶體為準；同一位現名沒變就用存檔裡的轉換名，最後合規名記憶體沒有就補上）
    fn absorb(&mut self, old: Known) {
        self.disk = old.disk;
        self.boot_ms = self.boot_ms.or(old.boot_ms);
        self.absorb_modes(old.modes);
        for id in old.archived {
            if !self.rows.contains_key(&id) {
                self.archived.insert(id);
            }
        }
        self.absorb_archived_workers(old.archived_workers);
        for (id, row) in old.rows {
            if self.archived.contains(&id) {
                continue;
            }
            match self.rows.get_mut(&id) {
                None => {
                    self.rows.insert(id, row);
                }
                Some(mine) => {
                    if mine.good.is_none() {
                        mine.good = row.good;
                    }
                    if mine.shown == row.shown && row.alias.is_some() && mine.alias != row.alias {
                        mine.alias = row.alias;
                        self.dirty = true;
                    }
                }
            }
        }
        for (id, facts) in old.facts {
            if self.rows.contains_key(&id) {
                self.facts.entry(id).or_insert(facts);
            }
        }
        self.clear_duplicate_aliases();
    }

    pub fn contains(&self, id: &PartnerId) -> bool {
        self.rows.contains_key(id)
    }

    /// 看到這一位（時間更新不算要存檔：只有新的一位、顯示名或引擎變了才存，避免每次更新名單都寫檔）
    pub fn touch(&mut self, id: &PartnerId, shown: &str, engine: &str, now: u64) {
        if self.archived.contains(id) {
            return;
        }
        let prior = self.rows.get(id);
        let unchanged = prior.is_some_and(|r| r.shown.as_str() == shown && r.engine == engine);
        let good = Some(shown).filter(|s| is_compliant(s)).map(String::from).or_else(|| prior.and_then(|r| r.good.clone()));
        let alias = prior.filter(|r| r.shown == shown).and_then(|r| r.alias.clone());
        let next = Row { shown: shown.to_string(), good, engine: engine.to_string(), alias, seen: now };
        self.dirty |= !unchanged;
        self.rows.insert(id.clone(), next);
    }

    pub fn forget(&mut self, id: &PartnerId) {
        self.facts.remove(id);
        if self.rows.remove(id).is_some() {
            self.dirty = true;
        }
    }

    /// 夥伴代號換號（後台併號、不收）：列、接回資料、封存記號跟著換。新代號那邊已有看到得比較晚的一列就留那一列
    pub fn rekey(&mut self, from: &PartnerId, to: &PartnerId) {
        if from == to {
            return;
        }
        if let Some(moved) = self.rows.remove(from) {
            let facts = self.facts.remove(from);
            if !self.rows.get(to).is_some_and(|r| r.seen > moved.seen) {
                self.rows.insert(to.clone(), moved);
                match facts {
                    Some(f) => self.facts.insert(to.clone(), f),
                    None => self.facts.remove(to),
                };
            }
            self.dirty = true;
        }
        self.rekey_archived_workers(from, to);
        if self.archived.remove(from) {
            self.archived.insert(to.clone());
            self.forget(to);
            self.dirty = true;
        }
    }

    /// 記下接回要用的資料；有變才存檔
    pub fn set_facts(&mut self, id: &PartnerId, facts: WindowFacts) {
        if self.archived.contains(id) {
            return;
        }
        if self.facts.get(id) != Some(&facts) {
            self.facts.insert(id.clone(), facts);
            self.dirty = true;
        }
    }

    pub fn facts_of(&self, id: &PartnerId) -> Option<&WindowFacts> {
        self.facts.get(id)
    }

    /// 後台說「已封存」的夥伴（整份換掉，不是累加：取消封存的要拿掉，之後看到它才會重新記）。
    /// 已封存的立刻從認得的清單拿掉；有變才存檔
    pub fn set_archived(&mut self, now_archived: HashSet<PartnerId>) {
        if self.archived != now_archived {
            self.archived = now_archived;
            self.dirty = true;
        }
        self.prune_archived_workers();
        for id in self.archived_ids() {
            self.forget(&id);
        }
    }

    pub fn archived_ids(&self) -> HashSet<PartnerId> {
        self.archived.clone()
    }

    pub fn boot_ms(&self) -> Option<u64> {
        self.boot_ms
    }

    /// 記下現在這次開機。誤差內不算換了，不寫檔
    pub fn set_boot(&mut self, boot: Option<u64>) {
        let Some(boot) = boot else { return };
        if !self.boot_ms.is_some_and(|b| same_boot(b, boot)) {
            self.boot_ms = Some(boot);
            self.dirty = true;
        }
    }

    /// 同一段對話（對話編號 `session`）在存檔裡最後一個合規的名字：同對話、記得合規名的列裡挑最後看到的那一列
    /// （#2498，出口 `name_gate` 的冷啟動來源）。對話編號空、或沒有合規的列＝None
    pub fn last_good_for(&self, session: &str) -> Option<String> {
        if session.is_empty() {
            return None;
        }
        self.rows
            .iter()
            .filter(|(id, r)| r.good.is_some() && self.facts.get(*id).is_some_and(|f| f.session == session))
            .max_by_key(|(id, r)| (r.seen, id.to_string()))
            .and_then(|(_, r)| r.good.clone())
    }

    /// 所有認得的夥伴與接回資料（沒有資料的是空的）。照顯示名排，同名的最後看到的排前面
    pub fn entries(&self) -> Vec<KnownEntry> {
        let mut out: Vec<KnownEntry> = self
            .rows
            .iter()
            .map(|(id, r)| KnownEntry { id: Some(id.clone()), name: r.shown.clone(), engine: r.engine.clone(), facts: self.facts.get(id).cloned().unwrap_or_default(), seen: r.seen })
            .collect();
        out.sort_by_cached_key(|e| (e.name.clone(), std::cmp::Reverse(e.seen), e.id.as_ref().map(ToString::to_string)));
        out
    }

    pub fn entry_of(&self, id: &PartnerId) -> Option<KnownEntry> {
        self.entries().into_iter().find(|e| e.id.as_ref() == Some(id))
    }

    pub fn save_if_dirty(&mut self, file: &Path, now: u64) -> Result<(), String> {
        if !self.dirty && (self.rows.is_empty() || now.saturating_sub(self.saved_at) < REFRESH_SAVE_MS) {
            return Ok(());
        }
        if self.disk == Disk::Unread {
            self.absorb(Known::load(file, now));
        }
        // 還是讀不到、或讀到較新版本寫的：不寫，名單照常用記憶體裡的
        if self.disk != Disk::Usable {
            return Ok(());
        }
        self.rows.retain(|_, r| now.saturating_sub(r.seen) < KEEP_MS);
        while self.rows.len() > MAX_PARTNERS {
            let oldest = self.rows.iter().min_by_key(|(id, r)| (r.seen, id.to_string())).map(|(id, _)| id.clone());
            match oldest {
                Some(id) => {
                    self.rows.remove(&id);
                }
                None => break,
            }
        }
        let kept = &self.rows;
        self.facts.retain(|id, _| kept.contains_key(id));
        let partners: serde_json::Map<String, Value> = self
            .rows
            .iter()
            .map(|(id, r)| {
                let mut e = json!({ "name": r.shown, "engine": r.engine, "seen": r.seen });
                if let Some(g) = &r.good {
                    e["good"] = json!(g);
                }
                if let Some(a) = &r.alias {
                    e["alias"] = json!(a);
                }
                if let Some(f) = self.facts.get(id) {
                    e["session"] = json!(f.session);
                    e["cwd"] = json!(f.cwd);
                    e["asn_opened"] = json!(f.asn_opened);
                    e["perm"] = json!(f.perm);
                    e["hidden"] = json!(f.hidden);
                }
                (id.to_string(), e)
            })
            .collect();
        let mut body = json!({ "version": VERSION, "partners": partners });
        self.write_modes(&mut body, now);
        if let Some(b) = self.boot_ms {
            body["boot_ms"] = json!(b);
        }
        if !self.archived.is_empty() {
            // 封存記號沒有時間可比、挑不出「最近的」，截掉哪幾位就變成碰運氣（截掉的視窗重開機後會被接回）：不設上限，
            // 數量本來就受「認得的＋看得到的＋已記為封存的」限制。排序寫出，存檔內容不隨雜湊順序變
            let mut codes: Vec<String> = self.archived.iter().map(ToString::to_string).collect();
            codes.sort();
            body["archived"] = json!(codes);
        }
        self.write_archived_workers(&mut body);
        crate::settings::atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("{}：{e}", file.display()))?;
        self.dirty = false;
        self.saved_at = now;
        Ok(())
    }
}

pub fn same_boot(a: u64, b: u64) -> bool {
    a.abs_diff(b) <= BOOT_TOLERANCE_MS
}

/// 本人剛關掉的視窗（夥伴代號 → 關掉的時間）。關閉成功到名單掃不到它之間有空檔：這段時間的名單更新若還看得到它，
/// 不能又把它記回認得的夥伴（重開機後會被接回）。那一位在某一輪名單裡消失、或超過 [`JUST_CLOSED_MS`] 就移出；
/// 120 秒是保底，不然本人馬上喚醒同一位會一直被略過
pub const JUST_CLOSED_MS: u64 = 120_000;

#[derive(Default, Debug)]
pub struct JustClosed {
    at: HashMap<PartnerId, u64>,
}

impl JustClosed {
    pub fn mark(&mut self, id: &PartnerId, now: u64) {
        self.at.insert(id.clone(), now);
    }

    pub fn contains(&self, id: &PartnerId) -> bool {
        self.at.contains_key(id)
    }

    /// 夥伴代號換號：剛關掉的記號跟著換
    pub fn rekey(&mut self, from: &PartnerId, to: &PartnerId) {
        if let Some(t) = self.at.remove(from) {
            self.at.insert(to.clone(), t);
        }
    }

    /// 每輪名單更新先呼叫：`is_present`＝這一輪名單裡還看不看得到這一位
    pub fn sweep(&mut self, is_present: impl Fn(&PartnerId) -> bool, now: u64) {
        self.at.retain(|id, t| is_present(id) && now.saturating_sub(*t) < JUST_CLOSED_MS);
    }
}

/// 後台名單（`list` 的回應）裡，這台電腦的「已封存的鍵」命中 `ids` 裡的哪幾位。只認夥伴代號的鍵。
/// 回 None＝看不出來（舊後台沒有 archived_keys、名單沒有這台）：呼叫端不要改動現有的封存名單
pub fn archived_among(list: &Value, node: &str, ids: &HashSet<PartnerId>) -> Option<HashSet<PartnerId>> {
    let member = list.get("members")?.as_array()?.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(node))?;
    let keys: HashSet<PartnerId> = member.get("archived_keys")?.as_array()?.iter().filter_map(Value::as_str).filter_map(|k| k.parse().ok()).collect();
    Some(ids.intersection(&keys).cloned().collect())
}

/// 本人在別處（本機名單右鍵）封存／取消封存之後，請收發室馬上重查封存名單，不等下一輪定時查。
/// 全程序共用一個旗標：只是提早查一次，多餘的觸發無害
static ARCHIVE_REFRESH: AtomicBool = AtomicBool::new(false);

pub fn request_archive_refresh() {
    ARCHIVE_REFRESH.store(true, Ordering::Relaxed);
}

/// 取走旗標（有人要求過回 true，並清掉）
pub fn take_archive_refresh() -> bool {
    ARCHIVE_REFRESH.swap(false, Ordering::Relaxed)
}

/// 測試用：由一段字推出固定的夥伴代號（同一段字同一個代號）
#[cfg(test)]
pub(crate) fn test_id(tag: &str) -> PartnerId {
    let hash = tag.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    format!("p_{hash:020x}").parse().expect("測試代號格式")
}

mod alias;
mod archive_checked;
mod archived_workers;
mod modes;
pub use {archive_checked::{archive_checked, note_archive_checked, ARCHIVE_WAIT_MS}, archived_workers::archived_workers_in};
#[cfg(test)]
mod alias_tests;
#[cfg(test)]
mod absorb_alias_tests;
#[cfg(test)]
mod archived_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// 看到一位：代號由 `tag` 推出，顯示名就用 `tag`
    fn see(k: &mut Known, tag: &str, engine: &str, now: u64) {
        k.touch(&test_id(tag), tag, engine, now);
    }

    fn has(k: &Known, tag: &str) -> bool {
        k.contains(&test_id(tag))
    }

    fn ids(tags: &[&str]) -> HashSet<PartnerId> {
        tags.iter().map(|t| test_id(t)).collect()
    }

    #[test]
    fn 接回資料與開機時間存得回來_缺欄位的列也讀得起來_忘記就一起拿掉() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let who = test_id("舊");
        std::fs::write(&f, json!({ "version": 1, "partners": { who.to_string(): { "name": "舊", "engine": "claude", "seen": 1000 } } }).to_string()).unwrap();
        let mut k = Known::load(&f, 1000);
        assert!(k.contains(&who) && k.boot_ms().is_none());
        assert_eq!(k.entries()[0].facts, WindowFacts::default(), "沒有接回資料的列");
        let facts = WindowFacts { session: "s1".into(), cwd: "D:/w".into(), asn_opened: true, perm: vec!["--permission-mode".into(), "auto".into()], hidden: true };
        k.set_facts(&who, facts.clone());
        k.set_boot(Some(500));
        k.save_if_dirty(&f, 1000).unwrap();
        let mut back = Known::load(&f, 1000);
        assert_eq!(back.entries()[0].facts, facts);
        assert_eq!(back.entries()[0].id.as_ref(), Some(&who));
        assert_eq!(back.boot_ms(), Some(500));
        back.forget(&who);
        back.save_if_dirty(&f, 1000).unwrap();
        assert!(Known::load(&f, 1000).entries().is_empty());
    }

    #[test]
    fn _2479_以名字為鍵的舊檔不讀也不刪() {
        let d = tempfile::tempdir().unwrap();
        let old = d.path().join("known-windows.json");
        let text = r#"{"version":1,"names":{"舊":{"engine":"claude","seen":1000}}}"#;
        std::fs::write(&old, text).unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::load(&f, 1000);
        assert!(k.entries().is_empty());
        see(&mut k, "甲", "claude", 1000);
        k.save_if_dirty(&f, 1000).unwrap();
        assert_eq!(std::fs::read_to_string(&old).unwrap(), text, "舊檔原樣留著");
    }

    #[test]
    fn _2479_較新版本寫的存檔不用也不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let text = r#"{"version":2,"別的結構":true}"#;
        std::fs::write(&f, text).unwrap();
        let mut k = Known::load(&f, 1000);
        assert!(k.load_note().is_some() && k.entries().is_empty());
        see(&mut k, "甲", "claude", 1000);
        k.save_if_dirty(&f, 1000).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), text);
        assert!(has(&k, "甲"), "記憶體裡照常用");
    }

    /// 暫時讀不到（這裡用「同名的是資料夾」模擬）：讀成之前不寫；讀成之後舊的列接回來、這段時間看到的也在
    #[test]
    fn _2479_暫時讀不到的存檔讀成之前不寫_讀成後兩邊都在() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        std::fs::create_dir(&f).unwrap();
        let mut k = Known::load(&f, 1000);
        assert!(k.load_note().is_some());
        see(&mut k, "甲", "claude", 1000);
        k.save_if_dirty(&f, 1000).unwrap();
        assert!(f.is_dir(), "沒有寫");
        std::fs::remove_dir(&f).unwrap();
        let mut earlier = Known::default();
        see(&mut earlier, "乙", "claude", 900);
        earlier.save_if_dirty(&f, 900).unwrap();
        k.save_if_dirty(&f, 2000).unwrap();
        let back = Known::load(&f, 2000);
        assert!(has(&back, "甲") && has(&back, "乙"));
        assert!(back.load_note().is_none() && k.load_note().is_none());
    }

    #[test]
    fn 同一次開機的誤差約一分鐘_開機後幾分鐘內又重開算換了() {
        assert_eq!(BOOT_TOLERANCE_MS, 60_000);
        assert!(same_boot(1_000_000, 1_000_000 + 59_000), "校時的小誤差還是同一次開機");
        assert!(!same_boot(1_000_000, 1_000_000 + 2 * 60_000), "兩分鐘後又重開（30家用 09:48、09:50 那種）要算換了");
    }

    #[test]
    fn 開機時間在誤差內不算換了_不寫檔() {
        let mut k = Known { boot_ms: Some(1_000_000), ..Default::default() };
        k.set_boot(Some(1_000_000 + BOOT_TOLERANCE_MS));
        assert!(!k.dirty);
        assert_eq!(k.boot_ms(), Some(1_000_000));
        k.set_boot(None);
        assert!(!k.dirty, "讀不到開機時間就不動");
        k.set_boot(Some(1_000_000 + BOOT_TOLERANCE_MS + 1));
        assert!(k.dirty);
    }

    #[test]
    fn 資料沒變不寫檔() {
        let mut k = Known::default();
        let facts = WindowFacts { session: "s".into(), ..Default::default() };
        k.set_facts(&test_id("甲"), facts.clone());
        assert!(k.dirty);
        k.dirty = false;
        k.set_facts(&test_id("甲"), facts);
        assert!(!k.dirty);
    }

    #[test]
    fn 存檔讀回來_壞檔當沒有_過期的不留() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let now = 10 * KEEP_MS;
        assert!(!has(&Known::load(&f, now), "甲"), "沒有檔案");
        std::fs::write(&f, "不是 json").unwrap();
        assert!(!has(&Known::load(&f, now), "甲"), "壞檔當沒有");
        let mut k = Known::default();
        see(&mut k, "甲", "claude", now - 1000);
        see(&mut k, "乙", "gemini", now - KEEP_MS - 1);
        k.save_if_dirty(&f, now - 1000).unwrap();
        let back = Known::load(&f, now);
        assert!(has(&back, "甲") && !has(&back, "乙"), "超過 7 天沒看到的不留");
    }

    #[test]
    fn 只有新的一位或顯示名引擎變了才要存檔_忘記一位也要存() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::default();
        let who = test_id("甲");
        see(&mut k, "甲", "claude", 1000);
        assert!(k.dirty);
        k.save_if_dirty(&f, 1000).unwrap();
        see(&mut k, "甲", "claude", 2000);
        assert!(!k.dirty, "只是看到的時間更新：不存");
        see(&mut k, "甲", "codex", 3000);
        assert!(k.dirty);
        k.save_if_dirty(&f, 3000).unwrap();
        k.touch(&who, "乙", "codex", 3500);
        assert!(k.dirty, "改名要存");
        k.save_if_dirty(&f, 3500).unwrap();
        k.forget(&who);
        assert!(k.dirty);
        k.save_if_dirty(&f, 4000).unwrap();
        assert!(!Known::load(&f, 4000).contains(&who));
    }

    #[test]
    fn 名單沒變動也要定時把最後看到的時間寫回_不然連續七天不變重開後全不認得() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let who = test_id("甲");
        let mut k = Known::default();
        see(&mut k, "甲", "claude", 1000);
        k.save_if_dirty(&f, 1000).unwrap();
        // 之後每分鐘看到一次（名單沒變）：不到 1 小時不寫
        for m in 1..=59u64 {
            see(&mut k, "甲", "claude", 1000 + m * 60_000);
            k.save_if_dirty(&f, 1000 + m * 60_000).unwrap();
        }
        assert_eq!(Known::load(&f, 1000).rows[&who].seen, 1000, "還沒到 1 小時：檔案裡仍是第一次看到的時間");
        see(&mut k, "甲", "claude", 1000 + 3_600_000);
        k.save_if_dirty(&f, 1000 + 3_600_000).unwrap();
        assert_eq!(Known::load(&f, 1000 + 3_600_000).rows[&who].seen, 1000 + 3_600_000, "滿 1 小時寫回最後看到的時間");
        // 連續很久都在：檔案裡的時間跟著更新，超過 7 天後重開仍認得
        let mut t = 1000 + 3_600_000;
        for _ in 0..(8 * 24) {
            t += 3_600_000;
            see(&mut k, "甲", "claude", t);
            k.save_if_dirty(&f, t).unwrap();
        }
        assert!(has(&Known::load(&f, t + 1000), "甲"), "名單連續 8 天沒變動，重開後還認得");
    }

    #[test]
    fn 最多留_200_位_留最近看到的() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::default();
        for i in 0..210u64 {
            see(&mut k, &format!("夥伴{i}"), "claude", 1000 + i);
        }
        k.save_if_dirty(&f, 2000).unwrap();
        let back = Known::load(&f, 2000);
        assert_eq!(back.rows.len(), MAX_PARTNERS);
        assert!(!has(&back, "夥伴0") && has(&back, "夥伴209"));
    }

    #[test]
    fn 封存的夥伴不再被記_存檔讀得回來_取消封存後才會重新記() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let sealed = test_id("乙");
        let facts = WindowFacts { session: "s".into(), asn_opened: true, ..Default::default() };
        let mut k = Known::default();
        see(&mut k, "甲", "claude", 1000);
        see(&mut k, "乙", "claude", 1000);
        k.set_facts(&sealed, facts.clone());
        k.set_archived(ids(&["乙"]));
        assert!(has(&k, "甲") && !has(&k, "乙"), "封存的立刻從認得的清單拿掉");
        assert!(k.entries().iter().all(|e| e.id.as_ref() != Some(&sealed)));
        assert!(k.archived_ids().contains(&sealed), "封存名單記代號");
        // 封存的視窗還開著：每輪名單都看得到它，不能又被記回來
        see(&mut k, "乙", "claude", 2000);
        k.set_facts(&sealed, facts);
        assert!(!has(&k, "乙"));
        // 封存的視窗改名：仍是封存的
        k.touch(&sealed, "丙", "claude", 2000);
        assert!(!k.contains(&sealed));
        k.set_archived(ids(&["乙"]));
        k.save_if_dirty(&f, 2000).unwrap();
        let mut back = Known::load(&f, 2000);
        assert!(back.archived_ids().contains(&sealed) && has(&back, "甲") && !back.contains(&sealed));
        assert_eq!(back.archived_ids(), ids(&["乙"]), "存檔讀回來的封存名單只有那一位的代號");
        // 取消封存：名單換掉之後，再看到它才重新記
        back.set_archived(HashSet::new());
        see(&mut back, "乙", "claude", 3000);
        assert!(has(&back, "乙"));
    }

    #[test]
    fn 後台名單的封存鍵只認夥伴代號_看不出來就回_none() {
        let sealed = test_id("有編號");
        let list = json!({ "members": [
            { "id": "H", "archived_keys": [sealed.to_string(), "n:H/沒有編號"] },
            { "id": "X", "archived_keys": [test_id("別台").to_string()] },
            { "id": "舊後台" }
        ]});
        let all = ids(&["有編號", "沒有編號", "沒封存", "別台"]);
        let got = archived_among(&list, "H", &all).unwrap();
        assert_eq!(got, ids(&["有編號"]), "名字組的鍵不認；別台的封存不算在這台");
        assert!(archived_among(&list, "舊後台", &all).is_none(), "舊後台沒有 archived_keys：不改動");
        assert!(archived_among(&list, "Z", &all).is_none(), "名單裡沒有這台");
        assert!(archived_among(&json!({ "error": "x" }), "H", &all).is_none());
    }

    /// #2475、#2479：改名只更新顯示名，同一位仍是同一列（事實保留）；改成不合規則的名字，最後合規名留著
    #[test]
    fn _2479_改名只更新顯示名_事實保留_最後合規名留著_存檔讀得回來() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let who = test_id("甲");
        let mut k = Known::default();
        k.touch(&who, "甲", "claude", 5000);
        let facts = WindowFacts { session: "s1".into(), cwd: "D:/w".into(), asn_opened: true, perm: vec!["--permission-mode".into(), "auto".into()], hidden: true };
        k.set_facts(&who, facts.clone());
        k.touch(&who, "含 空格", "claude", 6000);
        let e = k.entries();
        assert_eq!((e.len(), e[0].name.as_str(), e[0].engine.as_str(), e[0].seen), (1, "含 空格", "claude", 6000));
        assert_eq!(e[0].facts, facts, "事實保留");
        assert_eq!(k.last_good_for("s1").as_deref(), Some("甲"));
        k.save_if_dirty(&f, 6000).unwrap();
        let back = Known::load(&f, 6000);
        assert_eq!(back.entries(), k.entries());
        assert_eq!(back.last_good_for("s1").as_deref(), Some("甲"));
    }

    /// 後台換號：列、事實、封存記號跟著換；新代號那邊有看到得比較晚的一列就留那一列
    #[test]
    fn _2479_換號把整列搬到新代號() {
        let (a, b) = (test_id("甲"), test_id("乙"));
        let mut k = Known::default();
        k.touch(&a, "甲", "claude", 5000);
        k.set_facts(&a, WindowFacts { session: "s-甲".into(), ..Default::default() });
        k.rekey(&a, &b);
        assert!(!k.contains(&a) && k.contains(&b));
        assert_eq!(k.facts_of(&b).map(|f| f.session.as_str()), Some("s-甲"));
        k.touch(&a, "甲", "claude", 1000);
        k.rekey(&a, &b);
        assert_eq!(k.entries().iter().map(|e| e.seen).collect::<Vec<_>>(), [5000], "舊的那列不蓋掉較新的");
        k.set_archived(ids(&["乙"]));
        k.rekey(&b, &a);
        assert!(k.archived_ids().contains(&a) && !k.archived_ids().contains(&b));
    }

    #[test]
    fn 要求重查的旗標取走就清掉() {
        let _ = take_archive_refresh();
        request_archive_refresh();
        assert!(take_archive_refresh());
        assert!(!take_archive_refresh());
    }

    /// 照核心每輪名單更新的做法跑一輪：先 sweep，剛關掉的不 touch，其餘照記
    fn round(k: &mut Known, jc: &mut JustClosed, present: &[&str], now: u64) {
        let here = ids(present);
        jc.sweep(|id| here.contains(id), now);
        for tag in present {
            if jc.contains(&test_id(tag)) {
                continue;
            }
            see(k, tag, "claude", now);
        }
    }

    #[test]
    fn 剛關掉的視窗_下一輪名單還看得到也不被記回_消失之後再出現才記() {
        let mut k = Known::default();
        let mut jc = JustClosed::default();
        let closed = test_id("甲");
        see(&mut k, "甲", "claude", 1000);
        see(&mut k, "乙", "claude", 1000);
        // 本人關掉甲：從認得的清單拿掉，記下剛關掉
        k.forget(&closed);
        jc.mark(&closed, 2000);
        // 下一輪名單（關閉前掃的、視窗還沒消失）還有甲：不記回
        round(&mut k, &mut jc, &["甲", "乙"], 3000);
        assert!(!has(&k, "甲") && has(&k, "乙"));
        round(&mut k, &mut jc, &["甲", "乙"], 4000);
        assert!(!has(&k, "甲"), "還看得到就一直不記");
        // 名單裡消失：移出剛關掉的清單
        round(&mut k, &mut jc, &["乙"], 5000);
        assert!(!jc.contains(&closed) && !has(&k, "甲"));
        // 重新喚醒、又出現了：這時才記回
        round(&mut k, &mut jc, &["甲", "乙"], 6000);
        assert!(has(&k, "甲"));
    }

    #[test]
    fn 剛關掉的超過一百二十秒保底移出_本人馬上喚醒同一位也不會一直被略過() {
        let mut k = Known::default();
        let mut jc = JustClosed::default();
        jc.mark(&test_id("甲"), 1000);
        round(&mut k, &mut jc, &["甲"], 1000 + JUST_CLOSED_MS - 1);
        assert!(!has(&k, "甲"), "還沒到 120 秒");
        round(&mut k, &mut jc, &["甲"], 1000 + JUST_CLOSED_MS);
        assert!(has(&k, "甲") && !jc.contains(&test_id("甲")), "滿 120 秒保底移出，照常記");
    }
}
