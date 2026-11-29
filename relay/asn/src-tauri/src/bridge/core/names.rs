//! 名字對照表的接線（#2498 PR-3b-1）：每輪重掃 sessions 檔之後重算 `name_map`，送進視窗用 [`Core::raw_of`]，
//! worker／CLI 回報的視窗現名換回來用 [`Core::effective_of_raw`]。判斷與資料結構在 `bridge/name_map.rs`。
//! 名單顯示開關（`name_gate::display_effective`）關著時表是空的，兩個查詢都原樣回傳。
use super::*;
use crate::bridge::name_files;
use crate::bridge::name_map::pairs_for;

impl Core {
    /// 用這一輪讀到的 Claude 視窗（現名）重算對照表。最後合規名的來源與改名通知同一份（`prior_good`）
    pub(super) fn refresh_name_map(&mut self) {
        let created = self.created.clone();
        let pairs = pairs_for(&self.claude_roster, |w| self.prior_good(w.pid, created(w.pid), w.session_id.as_deref()), self.show_effective);
        self.replace_name_map(pairs);
        self.migrate_name_keys();
        self.write_name_files();
    }

    /// #2498 H4（D1）舊資料遷移：打開名單顯示之前存的名字當鍵的資料，鍵是視窗現名；打開之後是 ASN 用的名字。
    /// 每輪重算完對照表之後，對這一輪每個「現名≠ASN 用的名字」的視窗，把以現名為鍵的舊資料接到 ASN 用的名字上：
    /// 認得的夥伴（known）、等回覆的信的收件名（pending.target）、最後寄信給它的人（last_requester）。冪等：搬完舊鍵就沒了，下一輪不動。
    /// ASN 用的名字那邊已經有資料時不覆蓋（known 同一段對話的重複列拿掉，其餘留著），同一組只記一行 log。
    /// 不搬：群組補轉交（room_redo）的鍵與編號都是後台給的成員字串（連游標、群組回信身分都用它，與名單上的名字無關，見 H1 的 B7）；
    /// 轉交中（Forwarding）的信不搬，原因同 `move_name_tables`。開關關著什麼都不做。名字的換算一律問 `effective_of_raw`
    pub(super) fn migrate_name_keys(&mut self) {
        if !self.show_effective {
            return;
        }
        let mut pairs: Vec<(String, String)> = Vec::new();
        for w in self.claude_roster.iter().filter(|w| w.engine == "claude") {
            let e = self.effective_of_raw(&w.name);
            if e != w.name && !pairs.iter().any(|(_, r)| *r == w.name) {
                pairs.push((e, w.name.clone()));
            }
        }
        let mut changed = false;
        for (e, r) in pairs {
            let told = |s: &mut Self| s.migrate_told.insert((r.clone(), e.clone()));
            match self.known.adopt_name(&r, &e) {
                crate::bridge::known::Adopt::Moved => self.log.line("name keys: known-windows entry moved to the name ASN uses (one window)"),
                crate::bridge::known::Adopt::Merged => self.log.line("name keys: duplicate known-windows entry of the same conversation dropped, the entry under the name ASN uses is kept"),
                crate::bridge::known::Adopt::Kept => {
                    if told(self) {
                        self.log.line("name keys: known-windows entry kept as is, the name ASN uses already has an entry of another conversation");
                    }
                }
                crate::bridge::known::Adopt::Nothing => {}
            }
            let mut moved = 0;
            for p in self.pending.iter_mut().filter(|p| p.target == r && p.state != State::Forwarding) {
                p.target = e.clone();
                moved += 1;
            }
            if moved > 0 {
                changed = true;
                self.log.line(&format!("name keys: {moved} pending mail target(s) moved to the name ASN uses"));
            }
            if self.last_requester.contains_key(&r) {
                if self.last_requester.contains_key(&e) {
                    if told(self) {
                        self.log.line("name keys: last requester kept as is, the name ASN uses already has one");
                    }
                } else if let Some(v) = self.last_requester.remove(&r) {
                    self.last_requester.insert(e.clone(), v);
                    changed = true;
                    self.log.line("name keys: last requester moved to the name ASN uses");
                }
            }
        }
        if changed {
            self.persist();
        }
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

    /// 對照表的唯一寫入口（別處不准直接寫 `name_map`）。表是 Core、`PartnerOps`、`Manager` 共用的同一份，寫完大家馬上讀到，不用另外通知
    pub(super) fn replace_name_map(&mut self, pairs: Vec<(String, String)>) {
        match self.name_map.write_for(self.name_gen) {
            Some(mut g) => g.replace(pairs),
            // 新橋已經換上共用表，這是舊橋收尾時的寫入：丟掉，不能蓋掉新橋的對照
            None => self.log.line("name map write from an older bridge dropped"),
        }
    }

    /// 改用 `Manager` 持有的那一份對照表（橋啟動時、接上 `PartnerOps` 之前呼叫）。
    /// 名單顯示開關打開時**不清空**：留著上一個橋最後算出的對照，第一輪 `refresh_name_map` 會整份換掉；
    /// 清空的話，第一輪之前本機視窗清單（`local_windows`）拿不到換算，畫面會閃一下「離線」（#2498 H4b）。
    /// 留著不會留下錯的對映：對照表只是（ASN 用的名字, 現名）的副本，查詢時要現名真的對上才換，
    /// 視窗現名對不上的對映不會被用到；最多是第一輪之前慢一拍。開關關著時照舊清空（表一定是空的，所有查詢原樣回傳）。
    /// 沒呼叫就是自己的一份（測試與沒有 `Manager` 的執行方式）
    pub fn share_names(&mut self, shared: crate::bridge::name_map::SharedNames) {
        self.name_gen = shared.claim();
        self.name_map = shared;
        if !self.show_effective {
            self.replace_name_map(Vec::new());
        }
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
        self.replace_name_map(pairs);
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
        self.known.touch(name, "claude", self.now);
        self.known.set_facts(name, crate::bridge::known::WindowFacts { session: session.to_string(), cwd: "D:\\x".into(), ..Default::default() });
    }
}
