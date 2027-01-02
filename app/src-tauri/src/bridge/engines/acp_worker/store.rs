//! 內建通道工作者的對話帳本：工作資料夾的 acp-sessions.json
//! （{"version":1,"workers":{固定編號鍵: {session_id, protocol, command, preamble_fp, updated}}}），重啟後靠它接回同一段對話。
//! 以固定編號鍵認人（#2479）：改名不用搬，同名另開的是另一位、接不到舊對話。指令或協定換了也不沿用。
//! 每筆的 `preamble_fp`（#2351）是上次成功送出的開場說明全文的指紋；接回舊對話時，指紋缺或跟這次要送的不同就重送開場說明，
//! 免得舊對話裡還留著「你目前是唯讀的」之類過時的說明。
use crate::bridge::engines::acp_config::{WorkerCfg, WorkerKey};
use crate::bridge::engines::rpc::Log;
use serde_json::{json, Map, Value};
use crate::bridge::engines::acp_client::Spent;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// 帳本的檔名（工作資料夾底下）
pub const SESSIONS_FILE: &str = "acp-sessions.json";
const VERSION: u64 = 1;

#[derive(Clone)]
struct Entry {
    session_id: String,
    protocol: String,
    command: String,
    preamble_fp: String,
    intro: String,
    spent: Option<Spent>,
    compactions: Option<u64>,
}

impl Entry {
    fn fits(&self, cfg: &WorkerCfg) -> bool {
        self.protocol == cfg.protocol && self.command == cfg.command
    }
}

/// 帳本檔讀到哪裡（和夥伴目錄存檔同樣的分法）
#[derive(Clone, Copy, Default, PartialEq)]
enum Disk {
    /// 讀成了、沒有檔、或壞檔（當沒有，之後蓋掉）
    #[default]
    Usable,
    /// 暫時讀不到：下次用到帳本時再讀一次，讀成之前不寫
    Unread,
    /// 較新版本寫的：不用、不覆寫
    Newer,
}

#[derive(Default)]
struct Ledger {
    disk: Disk,
    aside: HashMap<WorkerKey, (String, Spent)>,
    aside_compactions: HashMap<WorkerKey, (String, u64)>,
    rows: HashMap<WorkerKey, Entry>,
    cleared: HashSet<WorkerKey>,
    shared: HashSet<WorkerKey>,
}

/// 讀帳本檔：回 (讀到哪裡, 各筆, 要寫進 log 的話)
fn load(file: &Path) -> (Disk, HashMap<WorkerKey, Entry>, Option<String>) {
    let none = |disk, note: String| (disk, HashMap::new(), Some(note));
    let damaged = |e: &dyn std::fmt::Display| none(Disk::Usable, format!("{SESSIONS_FILE} 讀不懂，當作沒有：{e}"));
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Disk::Usable, HashMap::new(), None),
        // 內容不是合法文字＝壞檔；其餘（被占用、權限…）是暫時讀不到
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return damaged(&e),
        Err(e) => return none(Disk::Unread, format!("{SESSIONS_FILE} 暫時讀不到，讀成之前不寫：{e}")),
    };
    let v: Value = match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(e) => return damaged(&e),
    };
    // 先看版本再解結構：較新版本的結構可能完全不同，不能當成壞檔蓋掉
    if v.get("version").and_then(Value::as_u64).is_some_and(|n| n != VERSION) {
        return none(Disk::Newer, format!("{SESSIONS_FILE} 是較新版本寫的：不用、不覆寫"));
    }
    let rows = v.get("workers").and_then(Value::as_object).into_iter().flatten().filter_map(|(k, s)| {
        let g = |f: &str| s.get(f).and_then(Value::as_str).unwrap_or("").to_string();
        Some((WorkerKey::new(k)?, Entry { session_id: g("session_id"), protocol: g("protocol"), command: g("command"), preamble_fp: g("preamble_fp"), intro: g("intro"), spent: s.get("spent").and_then(|v| serde_json::from_value(v.clone()).ok()), compactions: s.get("compactions").and_then(Value::as_u64) }))
    });
    (Disk::Usable, rows.collect(), None)
}

pub struct Store {
    file: PathBuf,
    state: Mutex<Ledger>,
    log: Log,
}

impl Store {
    pub fn beside(&self, file: &str) -> PathBuf {
        self.file.with_file_name(file)
    }

    pub fn open(file: PathBuf, log: Log) -> Arc<Store> {
        let (disk, rows, note) = load(&file);
        if let Some(n) = note {
            log(n);
        }
        Arc::new(Store { file, state: Mutex::new(Ledger { disk, rows, ..Default::default() }), log })
    }

    /// 拿帳本。先前暫時讀不到的，這裡再讀一次；讀成了把檔裡的接回來（這段時間記下與清掉的以記憶體為準）
    fn ledger(&self) -> MutexGuard<'_, Ledger> {
        let mut g = self.state.lock().unwrap();
        if g.disk != Disk::Unread {
            return g;
        }
        let (disk, rows, note) = load(&self.file);
        if disk != Disk::Unread {
            if let Some(n) = note {
                (self.log)(n);
            }
            let l = &mut *g;
            l.disk = disk;
            for (key, e) in rows {
                if !l.cleared.contains(&key) {
                    l.rows.entry(key).or_insert(e);
                }
            }
            l.cleared.clear();
            self.persist(l);
        }
        g
    }

    /// 同一個固定編號鍵有兩位以上在用（多半是手抄設定）：這些鍵不接回也不記對話，免得兩位接上同一段
    pub fn set_shared(&self, keys: HashSet<WorkerKey>) {
        self.state.lock().unwrap().shared = keys;
    }

    /// 這個固定編號鍵是不是有兩位以上在用
    pub fn is_shared(&self, key: &WorkerKey) -> bool {
        self.state.lock().unwrap().shared.contains(key)
    }

    fn entry(&self, cfg: &WorkerCfg) -> Option<Entry> {
        let key = cfg.key()?;
        let g = self.ledger();
        g.rows.get(&key).filter(|e| e.fits(cfg) && !g.shared.contains(&key)).cloned()
    }

    pub fn talk_of(&self, key: &WorkerKey) -> Option<String> {
        self.ledger().rows.get(key).map(|e| e.session_id.clone()).filter(|id| !id.is_empty())
    }

    pub fn get(&self, cfg: &WorkerCfg) -> String {
        self.entry(cfg).map(|e| e.session_id).unwrap_or_default()
    }

    /// 上次成功送出的開場說明的指紋；沒有這一筆、指令或協定換了、這一筆沒這欄，都是空字串（＝缺）
    pub fn preamble_fp(&self, cfg: &WorkerCfg) -> String {
        self.entry(cfg).map(|e| e.preamble_fp).unwrap_or_default()
    }

    /// 記對話編號。編號沒變（同協定、同指令）就保留指紋；換了新對話，指紋清空（新對話還沒收過開場說明）
    pub fn set(&self, cfg: &WorkerCfg, id: &str) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.shared.contains(&key) {
            return;
        }
        let kept = g.rows.get(&key).filter(|e| e.session_id == id && e.fits(cfg)).map(|e| (e.preamble_fp.clone(), e.spent, e.compactions));
        let intro = g.rows.get(&key).filter(|e| e.fits(cfg)).map(|e| e.intro.clone()).unwrap_or_default();
        let (fp, spent, compactions) = kept.unwrap_or_else(|| (String::new(), g.aside.get(&key).filter(|(sid, _)| sid == id).map(|(_, n)| *n), g.aside_compactions.get(&key).filter(|(sid, _)| sid == id).map(|(_, n)| *n)));
        g.cleared.remove(&key);
        g.put_aside(&key);
        g.rows.insert(key, Entry { session_id: id.to_string(), protocol: cfg.protocol.clone(), command: cfg.command.clone(), preamble_fp: fp, intro, spent, compactions });
        self.persist(&g);
    }

    /// 開場說明成功送出後記下指紋。這個工作者在帳本裡沒有對話編號（沒有這一筆）就不記
    pub fn set_preamble_fp(&self, cfg: &WorkerCfg, fp: &str) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.shared.contains(&key) {
            return;
        }
        let Some(e) = g.rows.get_mut(&key).filter(|e| e.fits(cfg) && e.preamble_fp != fp) else { return };
        e.preamble_fp = fp.to_string();
        self.persist(&g);
    }

    pub fn intro(&self, cfg: &WorkerCfg) -> String {
        self.entry(cfg).map(|e| e.intro).unwrap_or_default()
    }

    pub fn set_intro(&self, cfg: &WorkerCfg, text: &str) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.shared.contains(&key) {
            return;
        }
        match g.rows.get_mut(&key).filter(|e| e.fits(cfg)) {
            Some(e) if e.intro == text => return,
            Some(e) => e.intro = text.to_string(),
            None if text.is_empty() => return,
            None => {
                g.cleared.remove(&key);
                g.rows.insert(key, Entry { session_id: String::new(), protocol: cfg.protocol.clone(), command: cfg.command.clone(), preamble_fp: String::new(), intro: text.to_string(), spent: None, compactions: None });
            }
        }
        self.persist(&g);
    }

    pub fn spent(&self, cfg: &WorkerCfg) -> Option<(String, Spent)> {
        self.entry(cfg).and_then(|e| Some((e.session_id, e.spent?)))
    }

    pub fn spend(&self, cfg: &WorkerCfg, id: &str, n: Spent) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.shared.contains(&key) {
            return;
        }
        let Some(e) = g.rows.get_mut(&key).filter(|e| e.fits(cfg) && e.session_id == id) else { return };
        e.spent = Some(e.spent.unwrap_or_default().plus(n));
        self.persist(&g);
    }

    pub fn compactions(&self, cfg: &WorkerCfg) -> Option<(String, u64)> {
        self.entry(cfg).and_then(|e| Some((e.session_id, e.compactions?)))
    }

    pub fn set_compactions(&self, cfg: &WorkerCfg, id: &str, n: u64) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.shared.contains(&key) {
            return;
        }
        let Some(e) = g.rows.get_mut(&key).filter(|e| e.fits(cfg) && e.session_id == id) else { return };
        let next = e.compactions.map_or(n, |old| old.max(n));
        if e.compactions == Some(next) {
            return;
        }
        e.compactions = Some(next);
        self.persist(&g);
    }

    pub fn clear(&self, cfg: &WorkerCfg) {
        let Some(key) = cfg.key() else { return };
        let mut g = self.ledger();
        if g.disk == Disk::Unread {
            g.cleared.insert(key.clone());
        }
        g.put_aside(&key);
        if g.rows.remove(&key).is_some() {
            self.persist(&g);
        }
    }

    fn persist(&self, l: &Ledger) {
        if l.disk != Disk::Usable {
            return;
        }
        let workers: Map<String, Value> = l
            .rows
            .iter()
            .map(|(k, e)| (k.as_str().to_string(), json!({ "session_id": e.session_id, "protocol": e.protocol, "command": e.command, "preamble_fp": e.preamble_fp, "intro": e.intro, "spent": e.spent, "compactions": e.compactions, "updated": crate::heartbeat::now_ms() })))
            .collect();
        let text = json!({ "version": VERSION, "workers": workers }).to_string();
        if let Err(e) = crate::settings::atomic::write(&self.file, text.as_bytes(), crate::settings::atomic::STATE) {
            (self.log)(format!("{SESSIONS_FILE} 存不了：{e}"));
        }
    }

    /// 記一行 log（改名時檔案寫不進去的細節記在這裡，畫面只給簡短原因）
    pub fn note(&self, m: String) {
        (self.log)(m)
    }
}

impl Ledger {
    fn put_aside(&mut self, key: &WorkerKey) {
        if let Some((sid, n)) = self.rows.get(key).and_then(|e| Some((e.session_id.clone(), e.spent?))) {
            self.aside.insert(key.clone(), (sid, n));
        }
        if let Some((sid, n)) = self.rows.get(key).and_then(|e| Some((e.session_id.clone(), e.compactions?))) {
            self.aside_compactions.insert(key.clone(), (sid, n));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::engines::acp_config::normalize_worker;

    fn keyed(key: &str) -> WorkerCfg {
        let raw = json!({"name": "A", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": key});
        normalize_worker(&raw, Path::new("/wd"), 0).unwrap().0
    }
    fn open(file: &Path) -> Arc<Store> {
        Store::open(file.to_path_buf(), Arc::new(|_| {}))
    }
    const ONE: &str = r#"{"version":1,"workers":{"k1":{"session_id":"s1","protocol":"acp","command":"x","preamble_fp":"fp1"}}}"#;

    #[test]
    fn _2479_帳本版本不認得就不用也不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        let newer = ONE.replace("\"version\":1", "\"version\":2");
        std::fs::write(&file, &newer).unwrap();
        let store = open(&file);
        assert_eq!(store.get(&keyed("k1")), "");
        store.set(&keyed("k2"), "s2");
        store.clear(&keyed("k1"));
        assert_eq!(store.get(&keyed("k2")), "s2", "這次執行內照記在記憶體");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), newer);
    }

    #[test]
    fn _2479_帳本壞檔當沒有_之後蓋掉() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        std::fs::write(&file, "{壞").unwrap();
        let store = open(&file);
        assert_eq!(store.get(&keyed("k1")), "");
        store.set(&keyed("k1"), "s1");
        assert_eq!(open(&file).get(&keyed("k1")), "s1");
    }

    #[test]
    fn _2479_帳本暫時讀不到_讀成之前不寫_讀成後接回_期間清掉的不接回() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        std::fs::create_dir_all(&file).unwrap(); // 同名資料夾：讀不到、但不是沒有檔
        let store = open(&file);
        let two = r#"{"version":1,"workers":{"k1":{"session_id":"s1","protocol":"acp","command":"x"},"k3":{"session_id":"s3","protocol":"acp","command":"x"}}}"#;
        store.set(&keyed("k2"), "s2");
        store.clear(&keyed("k3"));
        assert!(file.is_dir(), "讀成之前不寫");
        std::fs::remove_dir(&file).unwrap();
        std::fs::write(&file, two).unwrap();
        let got = ["k1", "k2", "k3"].map(|k| store.get(&keyed(k)));
        assert_eq!(got, ["s1".to_string(), "s2".to_string(), String::new()]);
        assert_eq!(open(&file).get(&keyed("k2")), "s2", "接回後寫得進去");
    }

    #[test]
    fn _2479_沒有鍵的不記_撞值的鍵不接回也不記() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        std::fs::write(&file, ONE).unwrap();
        let store = open(&file);
        store.set(&keyed(""), "s0");
        assert_eq!(store.get(&keyed("")), "");
        store.set_shared([WorkerKey::new("k1").unwrap()].into_iter().collect());
        assert_eq!((store.get(&keyed("k1")).as_str(), store.preamble_fp(&keyed("k1")).as_str()), ("", ""));
        store.set(&keyed("k1"), "s9");
        store.set_preamble_fp(&keyed("k1"), "fp9");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), ONE, "檔案沒動");
    }

    #[test]
    fn _7808_用掉的加在同一段對話_存得住_換對話換指令或撞值就不加() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        std::fs::write(&file, ONE).unwrap();
        let n = Spent { input: 1, output: 2, cache_write: 3, cache_read: 4 };
        let store = open(&file);
        assert_eq!(store.spent(&keyed("k1")), None, "舊帳本沒有這一欄");
        store.spend(&keyed("k1"), "s1", n);
        store.spend(&keyed("k1"), "別段", n);
        store.set(&keyed("k1"), "s1");
        store.set_preamble_fp(&keyed("k1"), "fp2");
        let store = open(&file);
        store.spend(&keyed("k1"), "s1", n);
        assert_eq!(open(&file).spent(&keyed("k1")), Some(("s1".to_string(), n.plus(n))));
        assert_eq!(open(&file).preamble_fp(&keyed("k1")), "fp2");
        let other = WorkerCfg { command: "y".into(), ..keyed("k1") };
        store.spend(&other, "s1", n);
        assert_eq!((store.spent(&other), store.spent(&keyed("k1"))), (None, Some(("s1".to_string(), n.plus(n)))));
        store.set_shared([WorkerKey::new("k1").unwrap()].into_iter().collect());
        store.spend(&keyed("k1"), "s1", n);
        store.set_shared(HashSet::new());
        assert_eq!(store.spent(&keyed("k1")), Some(("s1".to_string(), n.plus(n))), "兩位共用同一個鍵時不加");
        store.set(&keyed("k1"), "s2");
        assert_eq!(store.spent(&keyed("k1")), None, "新對話從頭算");
        store.set(&keyed("k1"), "s1");
        assert_eq!(store.spent(&keyed("k1")), Some(("s1".to_string(), n.plus(n))), "放回舊對話，累積跟著回來");
        store.clear(&keyed("k1"));
        store.set_intro(&keyed("k1"), "前情");
        assert_eq!(store.spent(&keyed("k1")), None);
        store.set(&keyed("k1"), "s1");
        assert_eq!(open(&file).spent(&keyed("k1")), Some(("s1".to_string(), n.plus(n))), "清掉之後又放回去也一樣");
    }
    #[test]
    fn _6489_壓縮次數跟對話一起存_舊帳本沒有就不列_換對話不沿用() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join(SESSIONS_FILE);
        std::fs::write(&file, ONE).unwrap();
        let store = open(&file);
        assert_eq!(store.compactions(&keyed("k1")), None, "舊帳本沒有這一欄");
        store.set_compactions(&keyed("k1"), "別段", 9);
        assert_eq!(store.compactions(&keyed("k1")), None, "不是這段對話的不記");
        store.set_compactions(&keyed("k1"), "s1", 2);
        store.set_compactions(&keyed("k1"), "s1", 1);
        assert_eq!(open(&file).compactions(&keyed("k1")), Some(("s1".to_string(), 2)), "存得住，舊驅動晚寫也不倒退");
        store.set(&keyed("k1"), "s2");
        assert_eq!(store.compactions(&keyed("k1")), None, "新對話不沿用上一段");
        store.set(&keyed("k1"), "s1");
        assert_eq!(store.compactions(&keyed("k1")), Some(("s1".to_string(), 2)), "放回舊對話，次數跟著回來");
        store.clear(&keyed("k1"));
        store.set(&keyed("k1"), "s1");
        assert_eq!(open(&file).compactions(&keyed("k1")), Some(("s1".to_string(), 2)), "清掉之後又放回去也一樣");
    }

}
