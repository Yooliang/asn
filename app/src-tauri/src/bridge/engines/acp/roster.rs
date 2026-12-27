//! 重啟後把名冊裡的工作者建回來（開新夥伴名冊、接手名冊）；開機時讀不到的名冊之後每輪再試。
use super::{shared_keys, Arc, EngineEvent, RosterRow, Slot, Store, WorkerCfg, ADOPTED_FILE};
use super::{load_workers_config, AcpEngine};
use crate::bridge::engines::acp_admin::holding;

impl AcpEngine {
    /// 讀兩份名冊（開新夥伴名冊、接手名冊）。讀不到的那份回錯，由呼叫端決定記不記 log
    pub(super) fn read_rosters(&self) -> (Result<Vec<RosterRow>, String>, Result<Vec<RosterRow>, String>) {
        let wd = &self.ctx.work_dir;
        (crate::bridge::engines::partner_queue::try_read_partners(&wd.join(crate::bridge::engines::partner_queue::PARTNERS_FILE)), crate::bridge::engines::acp_admin::try_read_adopted(&wd.join(ADOPTED_FILE)))
    }

    /// 開新夥伴開出過的背景工作者：重啟後依 profile 重建（重驗授權與指令；現在不成立的留在名冊裡、記 log、不啟動）。
    /// 名冊後面的是後來開的：倒著建，兩位同名時後開的那一位拿到名字
    pub(super) fn restore_partners(&self, rows: Vec<RosterRow>) {
        let from = self.workers.lock().unwrap().len();
        for (name, profile, cwd, worker_id) in rows.into_iter().rev() {
            if worker_id.is_empty() {
                continue;
            }
            let req = crate::bridge::engines::partner_queue::Req { profile, name: name.clone(), cwd, model: None };
            let env = self.queue_env.lock().unwrap().clone();
            // 固定編號鍵沿用名冊裡記的
            if let Err(e) = crate::bridge::engines::partner_queue::build_cfg(&*env, &req, &self.ctx.work_dir).and_then(|cfg| self.add_partner(WorkerCfg { worker_id, ..cfg }, false)) {
                self.ctx.log(format!("acp: 重啟後沒能建回背景工作者「{name}」：{e}"));
            }
        }
        self.back_to_file_order(from);
    }

    /// 接手過的專屬工作者（使用者在終端機開的 grok 的對話）：重啟後建回來，對話編號已在帳本裡。同樣倒著建（後接手的拿到名字）。
    /// `base_grok`＝agents.json 裡的 Grok 設定；沒有的話，開新夥伴開出的 grok 工作者就是接手的底
    pub(super) fn restore_adopted(&self, store: &Arc<Store>, rows: Vec<RosterRow>, base_grok: Option<WorkerCfg>) {
        let base_grok = base_grok.or_else(|| self.workers.lock().unwrap().iter().map(|s| s.handle.cfg().clone()).find(|c| c.roster_engine == "grok" && c.protocol == "acp" && !c.adopted));
        let from = self.workers.lock().unwrap().len();
        for (name, sid, cwd, worker_id) in rows.into_iter().rev() {
            if worker_id.is_empty() {
                continue;
            }
            let taken = holding(&self.workers.lock().unwrap(), &name).is_some();
            if taken {
                // 名冊那筆留著、這次不建（名字已被另一位用著）
                self.ctx.log(format!("acp: 重啟後沒能建回接手的專屬工作者「{name}」：已有同名的工作者在用這個名字（名冊裡那筆留著）"));
                continue;
            }
            // 沒有現成的 Grok 工作者就用「開新夥伴」的 grok 啟動設定做底（和接手時同一條路）；建不起來就記 log 跳過，名冊留著
            let base = match &base_grok {
                Some(b) => b.clone(),
                None => {
                    let req = crate::bridge::engines::partner_queue::Req { profile: "grok".into(), name: name.clone(), cwd: cwd.clone(), model: None };
                    let env = self.queue_env.lock().unwrap().clone();
                    match crate::bridge::engines::partner_queue::build_cfg(&*env, &req, &self.ctx.work_dir) {
                        Ok(c) => c,
                        Err(e) => {
                            self.ctx.log(format!("acp: 重啟後沒能建回接手的專屬工作者「{name}」：{e}"));
                            continue;
                        }
                    }
                }
            };
            let cfg = Arc::new(WorkerCfg { worker_id, ..crate::bridge::engines::grok_adopt::adopted_cfg(&base, &name, &cwd, &sid) });
            let handed_over = cfg.key().is_some_and(|k| crate::bridge::engines::acp_admin::is_handed_over(&self.ctx.work_dir.join(ADOPTED_FILE), &k));
            if store.get(&cfg).is_empty() && !handed_over {
                store.set(&cfg, &sid);
            }
            let w = self.make_worker(cfg, store.clone());
            self.workers.lock().unwrap().extend(Slot::of(w.clone()));
            w.start();
            self.ctx.log(format!("acp: 接手的專屬工作者 {name} 啟動（載入原本的對話）"));
        }
        self.back_to_file_order(from);
    }

    /// 開機時沒讀到的名冊：這一輪再讀一次，讀到了就把裡面的工作者建回來（只補原本沒讀到的那份）。還是讀不到就安靜等下一輪
    /// （開機時已記過一行 log，不每輪重複記）。撞鍵集合要連同現在三個來源一起重算
    pub(super) fn retry_rosters(&self) {
        let (want_partners, want_adopted) = {
            let r = self.roster_retry.lock().unwrap();
            (r.partners, r.adopted)
        };
        if !want_partners && !want_adopted {
            return;
        }
        let Some(store) = self.store.lock().unwrap().clone() else { return };
        let (partners, adopted) = self.read_rosters();
        let (do_partners, do_adopted) = (want_partners && partners.is_ok(), want_adopted && adopted.is_ok());
        if !do_partners && !do_adopted {
            return;
        }
        let config = load_workers_config(&self.ctx.agents_file, &self.ctx.work_dir).workers;
        store.set_shared(shared_keys(&config, partners.as_deref().unwrap_or_default(), adopted.as_deref().unwrap_or_default()));
        {
            let mut r = self.roster_retry.lock().unwrap();
            r.partners &= !do_partners;
            r.adopted &= !do_adopted;
        }
        self.ctx.log("acp: 名冊讀得到了，補建回裡面的工作者".to_string());
        if let (true, Ok(rows)) = (do_partners, partners) {
            self.restore_partners(self.hold_archived(rows, super::archived_hold::Held::Partners));
        }
        if let (true, Ok(rows)) = (do_adopted, adopted) {
            self.restore_adopted(&store, self.hold_archived(rows, super::archived_hold::Held::Adopted), None);
        }
        let _ = self.ctx.events.send(EngineEvent::RosterChanged("acp"));
    }
}

#[cfg(test)]
mod roster_session_tests {
    use super::super::roster_session_ok;

    #[test]
    fn 名單的對話編號_只帶後台收得下的格式() {
        for ok in ["15deff0c-d2a6-4a8f-b6b9-6cb4fb9007df", "01a16c71-c809-7650-898d-fde24188667f", "sess_0001", "abcdefgh", &"a".repeat(80)] {
            assert!(roster_session_ok(ok), "{ok}");
        }
        for bad in ["", "short", "有中文的編號12345", "has space 123", "a/b/c/d/e/f/g", "../../etc/pwd1", &"a".repeat(81)] {
            assert!(!roster_session_ok(bad), "{bad}");
        }
    }
}
