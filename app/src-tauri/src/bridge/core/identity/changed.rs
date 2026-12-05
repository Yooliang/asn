//! 診斷 log（#2727）：同一個視窗跨輪編號被換掉，與遠端開窗完成當下目錄給它的編號。只進 bridge.log，不上畫面、不上報、不拿來認人。
//! 視窗用程序編號（沒有程序編號才用對話編號）辨認「同一個」；視窗名只當 log 欄位。
use super::*;
use crate::partner::bind::present_keys;

/// 跨輪辨認同一個視窗的標記（不是名字）
#[derive(Clone, PartialEq, Eq, Hash)]
enum Mark {
    Pid(u32),
    Session(String),
}

/// 上一輪每個視窗的（編號, 當時帶的鍵）
#[derive(Default)]
pub(super) struct ChangedLog {
    last: HashMap<Mark, (PartnerId, String)>,
}

impl ChangedLog {
    /// 這一輪名單（`seen` 前 `list.len()` 筆對應名單）認完的結果跟上一輪比：同一個視窗編號變了就回一行 log。
    /// 前後兩輪都沒有任何可認的鍵時不記（沒鍵的視窗每輪都重發，是預期的，記了會洗版）
    pub(super) fn track(&mut self, list: &[Window], seen: &[Observation], ids: &[PartnerId]) -> Vec<String> {
        let mut next: HashMap<Mark, (PartnerId, String)> = HashMap::new();
        let mut lines = Vec::new();
        for ((w, o), id) in list.iter().zip(seen).zip(ids) {
            let mark = if w.pid != 0 {
                Mark::Pid(w.pid)
            } else if let Some(s) = o.session.as_ref().map(ToString::to_string).filter(|s| crate::bridge::roster::valid_session_id(s)) {
                Mark::Session(s)
            } else {
                continue;
            };
            let keys = present_keys(o);
            if let Some((old, old_keys)) = self.last.get(&mark) {
                if old != id && !(old_keys.is_empty() && keys.is_empty()) {
                    lines.push(format!("partner id changed for the same window between rounds: window={:?} old={old} new={id} keys_before=[{old_keys}] keys_now=[{keys}]", w.name));
                }
            }
            next.insert(mark, (id.clone(), keys));
        }
        self.last = next;
        lines
    }
}

impl Core {
    /// 遠端開窗完成、名單刷新之後：記目錄此刻給這個視窗的編號、是不是下一輪就換的、已有哪幾把鍵。
    /// launch 結果（`launch_result`）本來就不帶編號：手機的編號來自後台名冊，不是這個結果
    pub(in crate::bridge::core) fn note_launched_id(&mut self, launched: &crate::bridge::launcher::Launched) {
        let shown = launched.name.clone();
        let line = match self.partner_at(&shown) {
            Some(id) => {
                let mut keys = match self.identity.directory.get(&id) {
                    Some(p) => {
                        let mut k: Vec<&str> = Vec::new();
                        if p.session.is_some() {
                            k.push("session");
                        }
                        if p.process.is_some() {
                            k.push("process");
                        }
                        if p.terminal.is_some() {
                            k.push("terminal");
                        }
                        if let Some(e) = self.identity.directory.engine_of(&id) {
                            if !self.identity.directory.worker_ids(&id, &e).is_empty() {
                                k.push("stable");
                            }
                        }
                        k.join(",")
                    }
                    None => String::new(),
                };
                if keys.is_empty() {
                    keys = "none".into();
                }
                format!("launch finished: window={shown:?} directory_partner_id={id}fleeting={} keys=[{keys}] launch_result: no id in launch result", self.identity.is_fleeting(&id))
            }
            None => format!("launch finished: window={shown:?} directory_partner_id=none (not on roster) launch_result: no id in launch result"),
        };
        self.log.line(&line);
    }
}
