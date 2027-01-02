use super::{names_clash, now_ms, AcpEngine, Arc, EngineEvent, RosterRow, Slot, Store, WorkerCfg, WorkerKey};
use crate::bridge::known;
use std::collections::HashSet;

const RECHECK_MS: u64 = 30_000;

#[derive(Default)]
pub(super) struct ArchivedHold {
    partners: HashSet<WorkerKey>,
    adopted: HashSet<WorkerKey>,
    config: Vec<WorkerCfg>,
    next_check: u64,
    unreadable_logged: bool,
    checking: HashSet<WorkerKey>,
    check_until: u64,
    checked: Option<bool>,
    base_grok: Option<WorkerCfg>,
}

#[derive(Clone, Copy)]
pub(super) enum Held {
    Partners,
    Adopted,
}

fn key_of(row: &RosterRow) -> Option<WorkerKey> {
    WorkerKey::new(&row.3)
}

impl ArchivedHold {
    pub(super) fn waiting(&self) -> bool {
        self.check_until != 0
    }
}

impl AcpEngine {
    #[cfg(test)]
    pub(crate) fn set_archive_checked(&self, checked: bool) {
        self.archived_hold.lock().unwrap().checked = Some(checked);
    }

    pub(super) fn keep_base_grok(&self, base: Option<WorkerCfg>) {
        self.archived_hold.lock().unwrap().base_grok = base;
    }

    pub(crate) fn waiting_archive_check(&self) -> bool {
        self.archived_hold.lock().unwrap().waiting()
    }

    fn archive_checked(&self) -> bool {
        self.archived_hold.lock().unwrap().checked.unwrap_or_else(known::archive_checked)
    }

    fn archived_keys(&self) -> Result<HashSet<WorkerKey>, &'static str> {
        known::archived_workers_in(&self.ctx.work_dir)
    }

    pub(super) fn hold_archived(&self, rows: Vec<RosterRow>, kind: Held) -> Vec<RosterRow> {
        self.hold_archived_at(rows, kind, now_ms(), self.archive_checked())
    }

    fn hold_archived_at(&self, rows: Vec<RosterRow>, kind: Held, now: u64, checked: bool) -> Vec<RosterRow> {
        if !checked {
            let (wait, keep): (Vec<RosterRow>, Vec<RosterRow>) = rows.into_iter().partition(|r| key_of(r).is_some());
            if wait.is_empty() {
                return keep;
            }
            let mut hold = self.archived_hold.lock().unwrap();
            if hold.check_until == 0 {
                hold.check_until = now.saturating_add(known::ARCHIVE_WAIT_MS);
            }
            hold.next_check = 0;
            let keys: Vec<WorkerKey> = wait.iter().filter_map(key_of).collect();
            hold.checking.extend(keys.iter().cloned());
            let set = match kind {
                Held::Partners => &mut hold.partners,
                Held::Adopted => &mut hold.adopted,
            };
            set.extend(keys);
            self.ctx.log(format!("acp: 先等收發室查完封存名單，再建回 {} 位工作者", wait.len()));
            return keep;
        }
        let archived = match self.archived_keys() {
            Ok(set) => set,
            Err(note) => {
                self.ctx.log(format!("acp: 看不出哪些工作者已封存，名冊照常建回（{note}）"));
                return rows;
            }
        };
        let (held, keep): (Vec<RosterRow>, Vec<RosterRow>) = rows.into_iter().partition(|r| key_of(r).is_some_and(|k| archived.contains(&k)));
        let mut hold = self.archived_hold.lock().unwrap();
        for r in &held {
            self.ctx.log(format!("acp: 工作者「{}」已封存，這次不建回；取消封存後會自動建回", r.0));
            let set = match kind {
                Held::Partners => &mut hold.partners,
                Held::Adopted => &mut hold.adopted,
            };
            set.extend(key_of(r));
        }
        keep
    }

    pub(super) fn hold_archived_config(&self, cfgs: Vec<WorkerCfg>) -> Vec<WorkerCfg> {
        self.hold_archived_config_at(cfgs, now_ms(), self.archive_checked())
    }

    fn hold_archived_config_at(&self, cfgs: Vec<WorkerCfg>, now: u64, checked: bool) -> Vec<WorkerCfg> {
        if !checked {
            let (wait, keep): (Vec<WorkerCfg>, Vec<WorkerCfg>) = cfgs.into_iter().partition(|c| WorkerKey::new(&c.worker_id).is_some());
            if wait.is_empty() {
                return keep;
            }
            let mut hold = self.archived_hold.lock().unwrap();
            if hold.check_until == 0 {
                hold.check_until = now.saturating_add(known::ARCHIVE_WAIT_MS);
            }
            hold.next_check = 0;
            hold.checking.extend(wait.iter().filter_map(|c| WorkerKey::new(&c.worker_id)));
            self.ctx.log(format!("acp: 先等收發室查完封存名單，再啟動設定檔裡的 {} 位工作者", wait.len()));
            hold.config.extend(wait);
            return keep;
        }
        let archived = match self.archived_keys() {
            Ok(set) => set,
            Err(note) => {
                self.ctx.log(format!("acp: 看不出哪些工作者已封存，設定檔裡的工作者照常啟動（{note}）"));
                return cfgs;
            }
        };
        let (held, keep): (Vec<WorkerCfg>, Vec<WorkerCfg>) = cfgs.into_iter().partition(|c| WorkerKey::new(&c.worker_id).is_some_and(|k| archived.contains(&k)));
        for c in &held {
            self.ctx.log(format!("acp: 工作者「{}」已封存，這次不啟動；取消封存後會自動啟動", c.name));
        }
        self.archived_hold.lock().unwrap().config.extend(held);
        keep
    }

    pub(super) fn start_config_worker(&self, cfg: WorkerCfg, store: &Arc<Store>) -> bool {
        if let Err(e) = std::fs::create_dir_all(&cfg.cwd) {
            self.ctx.log(format!("acp: {} 的工作資料夾建不起來（{}）：{e}", cfg.name, cfg.cwd.display()));
            return false;
        }
        let p = &cfg.permissions;
        let line = format!(
            "acp: 工作者 {} 啟動（protocol={} 權限 read={} write={} execute={} network={}）",
            cfg.name,
            cfg.protocol,
            p.rule("read").name(),
            p.rule("write").name(),
            p.rule("execute").name(),
            p.rule("network").name()
        );
        let w = self.make_worker(Arc::new(cfg), store.clone());
        self.workers.lock().unwrap().extend(Slot::of(w.clone()));
        w.start();
        self.ctx.log(line);
        true
    }

    fn release_config(&self, back: Vec<WorkerCfg>, store: &Arc<Store>, checking: &HashSet<WorkerKey>) -> bool {
        let mut started = false;
        for cfg in back {
            if self.workers.lock().unwrap().iter().any(|s| names_clash(&s.name, &cfg.name)) {
                self.ctx.log(format!("acp: 工作者「{}」已取消封存，但這個名字已被另一位用著，這次不啟動（設定檔那筆留著）", cfg.name));
                continue;
            }
            if !WorkerKey::new(&cfg.worker_id).is_some_and(|k| checking.contains(&k)) {
                self.ctx.log(format!("acp: 工作者「{}」已取消封存，啟動", cfg.name));
            }
            started |= self.start_config_worker(cfg, store);
        }
        started
    }

    pub(super) fn release_unarchived(&self) {
        self.release_unarchived_at(now_ms(), self.archive_checked());
    }

    pub(crate) fn release_unarchived_at(&self, now: u64, checked: bool) {
        let (partners, adopted, config, checking, base_grok) = {
            let mut hold = self.archived_hold.lock().unwrap();
            if hold.check_until != 0 {
                if !checked && now < hold.check_until {
                    return;
                }
                if !checked {
                    self.ctx.log("acp: 封存名單在時限內沒查到，照存檔建回工作者".to_string());
                }
                hold.check_until = 0;
                hold.next_check = 0;
            }
            let waiting = now < hold.next_check && hold.next_check - now <= RECHECK_MS;
            if (hold.partners.is_empty() && hold.adopted.is_empty() && hold.config.is_empty()) || waiting {
                return;
            }
            hold.next_check = now.saturating_add(RECHECK_MS);
            let archived = match self.archived_keys() {
                Ok(set) => {
                    hold.unreadable_logged = false;
                    set
                }
                Err(note) if !hold.checking.is_empty() => {
                    self.ctx.log(format!("acp: 看不出哪些工作者已封存，開 ASN 時等著的照常建回（{note}）"));
                    let config_keys = hold.config.iter().filter_map(|c| WorkerKey::new(&c.worker_id));
                    hold.partners.iter().chain(&hold.adopted).cloned().chain(config_keys).filter(|k| !hold.checking.contains(k)).collect()
                }
                Err(note) => {
                    if !hold.unreadable_logged {
                        hold.unreadable_logged = true;
                        self.ctx.log(format!("acp: 看不出封存中的工作者取消了沒，先不建回，之後再查（{note}）"));
                    }
                    return;
                }
            };
            for k in hold.checking.iter().filter(|k| archived.contains(*k)) {
                self.ctx.log(format!("acp: 工作者（固定編號 {}）已封存，這次不建回；取消封存後會自動建回", k.as_str()));
            }
            let checking = std::mem::take(&mut hold.checking);
            let free = |set: &mut HashSet<WorkerKey>| -> HashSet<WorkerKey> {
                let back: HashSet<WorkerKey> = set.iter().filter(|k| !archived.contains(*k)).cloned().collect();
                set.retain(|k| archived.contains(k));
                back
            };
            let (back, still): (Vec<WorkerCfg>, Vec<WorkerCfg>) = std::mem::take(&mut hold.config).into_iter().partition(|c| WorkerKey::new(&c.worker_id).is_none_or(|k| !archived.contains(&k)));
            hold.config = still;
            (free(&mut hold.partners), free(&mut hold.adopted), back, checking, hold.base_grok.clone())
        };
        if partners.is_empty() && adopted.is_empty() && config.is_empty() {
            return;
        }
        let Some(store) = self.store.lock().unwrap().clone() else {
            let mut hold = self.archived_hold.lock().unwrap();
            hold.partners.extend(partners);
            hold.adopted.extend(adopted);
            hold.config.extend(config);
            hold.checking.extend(checking);
            return;
        };
        let started = self.release_config(config, &store, &checking);
        if partners.is_empty() && adopted.is_empty() {
            if started {
                self.roster_changed();
            }
            return;
        }
        let (partner_rows, adopted_rows) = match self.read_rosters() {
            (Ok(p), Ok(a)) => (p, a),
            (p, a) => {
                let note = [p.err(), a.err()].into_iter().flatten().collect::<Vec<_>>().join("；");
                self.ctx.log(format!("acp: 取消封存的工作者要建回，但名冊讀不到，之後再試（{note}）"));
                let mut hold = self.archived_hold.lock().unwrap();
                hold.partners.extend(partners);
                hold.adopted.extend(adopted);
                hold.checking.extend(checking);
                hold.next_check = 0;
                drop(hold);
                if started {
                    self.roster_changed();
                }
                return;
            }
        };
        let pick = |rows: Vec<RosterRow>, keys: &HashSet<WorkerKey>| -> Vec<RosterRow> {
            let wanted: Vec<RosterRow> = rows.into_iter().filter(|r| key_of(r).is_some_and(|k| keys.contains(&k))).collect();
            let workers = self.workers.lock().unwrap();
            let (clash, free): (Vec<RosterRow>, Vec<RosterRow>) = wanted.into_iter().partition(|r| workers.iter().any(|s| names_clash(&s.name, &r.0)));
            for r in &clash {
                self.ctx.log(format!("acp: 工作者「{}」已取消封存，但這個名字已被另一位用著，這次不建回（名冊裡那筆留著）", r.0));
            }
            free
        };
        let (partners, adopted) = (pick(partner_rows, &partners), pick(adopted_rows, &adopted));
        if partners.is_empty() && adopted.is_empty() {
            if started {
                self.roster_changed();
            }
            return;
        }
        for r in partners.iter().chain(&adopted).filter(|r| !key_of(r).is_some_and(|k| checking.contains(&k))) {
            self.ctx.log(format!("acp: 工作者「{}」已取消封存，建回來", r.0));
        }
        if !partners.is_empty() {
            self.restore_partners(partners);
        }
        if !adopted.is_empty() {
            self.restore_adopted(&store, adopted, base_grok);
        }
        self.roster_changed();
    }

    fn roster_changed(&self) {
        if self.ctx.events.send(EngineEvent::RosterChanged("acp")).is_err() {
            self.ctx.log("acp: 取消封存建回後，名單更新送不出去（收發室已停）".to_string());
        }
    }
}
