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
}

#[derive(Clone, Copy)]
pub(super) enum Held {
    Partners,
    Adopted,
}

fn key_of(row: &RosterRow) -> Option<WorkerKey> {
    WorkerKey::new(&row.3)
}

impl AcpEngine {
    fn archived_keys(&self) -> Result<HashSet<WorkerKey>, &'static str> {
        known::archived_workers_in(&self.ctx.work_dir)
    }

    pub(super) fn hold_archived(&self, rows: Vec<RosterRow>, kind: Held) -> Vec<RosterRow> {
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

    fn release_config(&self, back: Vec<WorkerCfg>, store: &Arc<Store>) -> bool {
        let mut started = false;
        for cfg in back {
            if self.workers.lock().unwrap().iter().any(|s| names_clash(&s.name, &cfg.name)) {
                self.ctx.log(format!("acp: 工作者「{}」已取消封存，但這個名字已被另一位用著，這次不啟動（設定檔那筆留著）", cfg.name));
                continue;
            }
            self.ctx.log(format!("acp: 工作者「{}」已取消封存，啟動", cfg.name));
            started |= self.start_config_worker(cfg, store);
        }
        started
    }

    pub(super) fn release_unarchived(&self) {
        self.release_unarchived_at(now_ms());
    }

    pub(crate) fn release_unarchived_at(&self, now: u64) {
        let (partners, adopted, config) = {
            let mut hold = self.archived_hold.lock().unwrap();
            let waiting = now < hold.next_check && hold.next_check - now <= RECHECK_MS;
            if (hold.partners.is_empty() && hold.adopted.is_empty() && hold.config.is_empty()) || waiting {
                return;
            }
            hold.next_check = now.saturating_add(RECHECK_MS);
            let archived = match self.archived_keys() {
                Ok(set) => set,
                Err(note) => {
                    if !hold.unreadable_logged {
                        hold.unreadable_logged = true;
                        self.ctx.log(format!("acp: 看不出封存中的工作者取消了沒，先不建回，之後再查（{note}）"));
                    }
                    return;
                }
            };
            hold.unreadable_logged = false;
            let free = |set: &mut HashSet<WorkerKey>| -> HashSet<WorkerKey> {
                let back: HashSet<WorkerKey> = set.iter().filter(|k| !archived.contains(*k)).cloned().collect();
                set.retain(|k| archived.contains(k));
                back
            };
            let (back, still): (Vec<WorkerCfg>, Vec<WorkerCfg>) = std::mem::take(&mut hold.config).into_iter().partition(|c| WorkerKey::new(&c.worker_id).is_none_or(|k| !archived.contains(&k)));
            hold.config = still;
            (free(&mut hold.partners), free(&mut hold.adopted), back)
        };
        if partners.is_empty() && adopted.is_empty() && config.is_empty() {
            return;
        }
        let Some(store) = self.store.lock().unwrap().clone() else {
            let mut hold = self.archived_hold.lock().unwrap();
            hold.partners.extend(partners);
            hold.adopted.extend(adopted);
            hold.config.extend(config);
            return;
        };
        let started = self.release_config(config, &store);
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
        for r in partners.iter().chain(&adopted) {
            self.ctx.log(format!("acp: 工作者「{}」已取消封存，建回來", r.0));
        }
        if !partners.is_empty() {
            self.restore_partners(partners);
        }
        if !adopted.is_empty() {
            self.restore_adopted(&store, adopted, None);
        }
        self.roster_changed();
    }

    fn roster_changed(&self) {
        if self.ctx.events.send(EngineEvent::RosterChanged("acp")).is_err() {
            self.ctx.log("acp: 取消封存建回後，名單更新送不出去（收發室已停）".to_string());
        }
    }
}
