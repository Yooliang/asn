//! 名字對照表的接線（#2498 PR-3b-1）：每輪重掃 sessions 檔之後重算 `name_map`，送進視窗用 [`Core::raw_of`]，
//! worker／CLI 回報的視窗現名換回來用 [`Core::effective_of_raw`]。判斷與資料結構在 `bridge/name_map.rs`。
//! 名單顯示開關（`name_gate::display_effective`）關著時表是空的，兩個查詢都原樣回傳。
use super::*;
use crate::bridge::name_files;
use crate::bridge::name_map::pairs_for;

impl Core {
    /// 這一輪的本機視窗清單（不排除任何視窗，見 `roster::read_local_all`）。監看與名單回報每一輪各只呼叫一次：
    /// 快照、名單、對照表都出自這一份，兩次讀檔之間的改名或寫到一半的檔不會讓它們對不起來（#2498 H4c）。
    /// `mark_elevated` 為假就不查系統管理員標記
    pub(super) fn read_local_round(&self, mark_elevated: bool, now: u64) -> Option<Vec<Window>> {
        let (alive, is_claude) = (self.alive.clone(), self.claude_check.clone());
        roster::read_local_all(&self.cfg.sessions_dir, &self.cfg.status_dir, |p, _| alive(p) && is_claude(p), &|p| mark_elevated && (self.elevated_check)(p), now)
    }

    /// 用這一輪讀到的 Claude 視窗（`claude_roster`，現名）重算對照表，連同本機視窗清單快照（`all`＝同一次讀到的整份）。
    /// 最後合規名的來源與改名通知同一份（`prior_good`）
    pub(super) fn refresh_name_map(&mut self, all: Vec<Window>) {
        self.recompute_names(&self.claude_roster.clone(), all);
        self.write_name_files();
    }

    /// 監看每一輪（名單開關打開時）：`windows` 是 `all` 拿掉收發室的那些，重算對照表並換上新的快照（#2498 H4c）。
    /// 對照檔（給 asn-cli）仍只在 `refresh_roster` 寫
    pub(super) fn refresh_local_snapshot(&mut self, windows: &[Window], all: Vec<Window>) {
        if !self.show_effective {
            return;
        }
        self.recompute_names(windows, all);
    }

    /// 對照表用 `windows`、快照用 `all`（兩者出自同一次讀取）；名單顯示開關關著＝不留快照（`local_windows` 照舊自己讀）
    fn recompute_names(&mut self, windows: &[Window], all: Vec<Window>) {
        let created = self.created.clone();
        let pairs = pairs_for(windows, |w| self.prior_good(w.pid, created(w.pid), w.session_id.as_deref()), self.show_effective);
        let snapshot = self.show_effective.then_some(all);
        self.replace_name_map(pairs, snapshot);
    }

    /// 把這一輪的對照寫成給視窗裡 asn-cli 讀的對照檔（唯一的寫入口在 `name_files::sync`）。
    /// 開關關著、表是空的：entries 是空的，殘檔會被清掉。寫失敗只記 log（同一個原因記一次），不影響送達
    fn write_name_files(&mut self) {
        let created = self.created.clone();
        let bridge = name_files::Bridge::this_process(&*created);
        let entries = name_files::entries_for(&self.claude_roster, &crate::bridge::name_map::read_names(&self.name_map), bridge, &*created);
        match name_files::sync(&self.cfg.work_dir, &entries) {
            Ok(()) => self.name_files_err = None,
            Err(e) => {
                if self.name_files_err.as_deref() != Some(e.as_str()) {
                    self.log.line(&format!("name files not written (windows keep using their own names): {e}"));
                }
                self.name_files_err = Some(e);
            }
        }
    }

    /// 對照表與本機視窗清單快照的唯一寫入口（別處不准直接寫 `name_map`）。表是 Core、`PartnerOps`、`Manager` 共用的同一份，寫完大家馬上讀到，不用另外通知。
    /// 快照的時間戳在這裡蓋（真實時鐘，`local_windows` 拿它判斷過不過期）
    pub(super) fn replace_name_map(&mut self, pairs: Vec<(String, String)>, snapshot: Option<Vec<Window>>) {
        match self.name_map.write_for(self.name_gen) {
            Some(mut g) => g.replace_with(pairs, snapshot.map(|w| (w, crate::heartbeat::now_ms()))),
            // 新橋已經換上共用表，這是舊橋收尾時的寫入：丟掉，不能蓋掉新橋的對照
            None => self.log.line("name map write from an older bridge dropped"),
        }
    }

    /// 改用 `Manager` 持有的那一份對照表（橋啟動時、接上 `PartnerOps` 之前呼叫）。
    /// 名單顯示開關打開時**不清空**：留著上一個橋最後算出的對照，第一輪 `refresh_name_map` 會整份換掉；
    /// 清空的話，第一輪之前本機視窗清單（`local_windows`）拿不到換算，畫面會閃一下「離線」（#2498 H4b）。
    /// 留著不會留下錯的對映：對照表只是（ASN 用的名字, 現名）的副本，查詢時要現名真的對上才換，
    /// 視窗現名對不上的對映不會被用到；最多是第一輪之前慢一拍。開關關著時照舊清空（表一定是空的，所有查詢原樣回傳）。
    /// 上一個橋的本機視窗清單快照一律清掉（H4c）：第一輪之前 `local_windows` 退回直接讀。
    /// 沒呼叫就是自己的一份（測試與沒有 `Manager` 的執行方式）
    pub fn share_names(&mut self, shared: crate::bridge::name_map::SharedNames) {
        self.name_gen = shared.claim();
        self.name_map = shared;
        let kept = if self.show_effective { crate::bridge::name_map::read_names(&self.name_map).pairs() } else { Vec::new() };
        self.replace_name_map(kept, None);
        if let Some(po) = &self.partner_ops {
            po.share_names(self.name_map.clone());
        }
    }

    /// 測試用：目前這份對照表（共用的同一份，不是副本）
    #[cfg(test)]
    pub fn shared_names(&self) -> crate::bridge::name_map::SharedNames {
        self.name_map.clone()
    }

    /// 送進視窗那一刻用的名字（視窗現名）；對照表沒有就原樣
    pub(super) fn raw_of(&self, name: &str) -> String {
        crate::bridge::name_map::read_names(&self.name_map).raw_of(name)
    }

    /// worker／CLI 回報的收件名或寄件名（視窗現名）→ ASN 用的名字；對照表沒有就原樣
    pub(super) fn effective_of_raw(&self, raw: &str) -> String {
        crate::bridge::name_map::read_names(&self.name_map).effective_of_raw(raw)
    }

    /// 群組成員（後台存的 `節點~名字`）要交給哪個視窗：成員名先換成 ASN 用的名字（成員字串打開前存的是現名），再找名單上的視窗。
    /// 沒有對應視窗的成員（節點本身的成員）回空字串。只用在「找視窗」；對後台讀訊息的 `as_agent` 仍用成員字串裡原本的名字（後台認的是它）
    pub(super) fn member_target(&self, id: &str, member: &str) -> String {
        let window = rooms::member_window(member);
        if window.is_empty() {
            return window;
        }
        self.canonical_target(id, &self.effective_of_raw(&window))
    }

    /// 以名字為鍵的各張表現在用的名字：名單顯示開關關著＝視窗現名；開著＝ASN 用的名字（`effective`，`good` 是最後一個合規名）。
    /// 和 `display_claude_roster` 同一個規則，鍵與名單上的名字才對得起來
    pub(super) fn table_key(&self, raw: &str, good: Option<&str>) -> String {
        if self.show_effective {
            crate::bridge::name_gate::effective(raw, good).name
        } else {
            raw.to_string()
        }
    }

    /// 名單上 Claude 視窗要顯示的名字：開關關著原樣（現名）；開著把對照表裡的視窗換成 ASN 用的名字。
    /// `refresh_roster` 組名單只走這一處；`claude_roster`（正本讀進來的現名）不動，改名偵測、對照表、找實際視窗都還是看現名
    pub(super) fn display_claude_roster(&self) -> Vec<Window> {
        let list = self.claude_roster.clone();
        if self.show_effective {
            crate::bridge::name_map::read_names(&self.name_map).effective_windows(list)
        } else {
            list
        }
    }

    /// 測試用：把名單開關打開（正式值固定關著，見 `name_gate::display_effective`）
    #[cfg(test)]
    pub fn set_show_effective(&mut self, on: bool) {
        self.show_effective = on;
    }

    /// 測試用：直接指定對照（ASN 用的名字, 現名），走正式的 `replace_name_map`（`PartnerOps` 與 `Manager` 讀同一份，立刻看得到）
    #[cfg(test)]
    pub fn test_replace_name_map(&mut self, pairs: Vec<(String, String)>) {
        self.replace_name_map(pairs, None);
    }

    /// 測試用：橋用來算「某個程序的啟動時間」的那個函式（正式值是 `heartbeat::process_started_ms`）
    #[cfg(test)]
    pub fn test_created_ms(&self, pid: u32) -> Option<u64> {
        (self.created)(pid)
    }

    /// 測試用：橋寫對照檔時帶的「自己」的程序編號與啟動時間
    #[cfg(test)]
    pub fn test_bridge_stamp(&self) -> name_files::Bridge {
        name_files::Bridge::this_process(&*self.created)
    }

    /// 測試用：對照表是不是空的
    #[cfg(test)]
    pub fn name_map_is_empty(&self) -> bool {
        crate::bridge::name_map::read_names(&self.name_map).is_empty()
    }

    /// 測試用：名單上 Claude 視窗現在顯示的名字（排序後）
    #[cfg(test)]
    pub fn roster_names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.roster.iter().filter(|w| w.engine == "claude").map(|w| w.name.clone()).collect();
        v.sort();
        v
    }

    /// 測試用：事先記一個「這段對話最後一個合規的名字」（模擬重開 ASN 前記過的存檔），之後的 `refresh_roster` 才算得出舊名。
    /// 名單上的名字不再有測試專用的改寫：開關用 `set_show_effective(true)` 打開，名單走正式的 `refresh_roster`
    #[cfg(test)]
    pub fn test_seed_last_good(&mut self, name: &str, session: &str) {
        let id = crate::bridge::known::test_id(session);
        self.known.touch(&id, name, "claude", self.now);
        self.known.set_facts(&id, crate::bridge::known::WindowFacts { session: session.to_string(), cwd: "D:\\x".into(), ..Default::default() });
    }
}
