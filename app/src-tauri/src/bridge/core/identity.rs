//! 夥伴代號接到橋上（#2479）：每輪名單讀完交給夥伴目錄認人，名單上的視窗帶代號；後台對代號的答覆在這裡套回目錄。
//! 寫目錄只有這裡（權杖只有 `bridge::core` 建得出來）。
use super::*;
use crate::launch::awaiting::Awaiting;
use crate::partner::bind::Inherited;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::{PartnerId, SourceName};
use crate::partner::record::{Engine, Observation, Presence, ProcRef};
use crate::partner::resolve::Resolve;
use crate::partner::store::LoadNote;

mod changed;
mod claim;
mod hold;
mod inbox_self;
mod rekey_files;
mod rekey_notices;
mod stall;
pub(super) mod unmoved;
mod vet;
mod withheld;
pub use inbox_self::{InboxSelf, Renamed, INBOX_WORKER_ID};
pub(super) use vet::sent_codes;
#[cfg(test)]
mod probe;
#[cfg(test)]
mod probe_forwards;

/// 橋手上的夥伴目錄
pub(super) struct Identity {
    directory: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
    /// 存檔讀不成的累計與畫面旗標（見 `identity/stall.rs`）
    stall: stall::Stall,
    health: Arc<crate::bridge::roster_health::DirectoryHealth>,
    /// ASN 自己的視窗的代號（它不在名單裡，另外記）
    asn: Option<PartnerId>,
    /// 這次啟動以來夥伴同步成功過：在這之前「後台沒收下過」不算數（#2544）
    synced: bool,
    /// 讀存檔時有壞檔、版本不認得或略過的筆：收下過的紀錄可能不完整，同樣不下結論
    doubtful: bool,
    /// 這一輪沒有任何可認鍵的視窗拿到的代號（下一輪就換）：整列不放進夥伴同步（#2727），等有鍵、代號穩定那一輪才帶代號上報，免得後台替它另發一個
    fleeting: HashSet<PartnerId>,
    /// 這一輪暫不上報的視窗與連續輪數（只給 log 用，見 `identity/withheld.rs`）
    withheld: withheld::WithheldLog,
    /// 上一輪每個視窗拿到的編號（只給「同一個視窗編號被換」的 log 用，見 `identity/changed.rs`）
    changed: changed::ChangedLog,
    /// 上一輪因為代號核對不過而略過的答覆內容（同一句不重複記，見 `identity/vet.rs`）
    skipped_told: String,
    /// 上一份「後台給了目錄不認得的代號」的 log 內容（同一份不重複記，見 `identity/withheld.rs`）
    unknown_told: String,
    /// 向後台要正式編號的旗標與 log 記錄（見 `identity/claim.rs`）
    claim: claim::ClaimState,
}

impl Identity {
    /// 建目錄、領世代（存檔由第一次 [`Core::load_directory`] 讀）
    pub(super) fn new() -> Identity {
        let token = DirectoryToken(());
        let directory = PartnerDirectory::new(&token);
        let gen = directory.claim_generation(&token);
        Identity { directory, token, gen, stall: Default::default(), health: Arc::default(), asn: None, synced: false, doubtful: false, fleeting: HashSet::new(), withheld: Default::default(), changed: Default::default(), skipped_told: String::new(), unknown_told: String::new(), claim: Default::default() }
    }

    /// 後台是不是收下過這一位：還沒同步成功過、存檔不完整、或沒有代號時回 None（不猜）
    pub(super) fn backend_knew(&self, id: Option<&PartnerId>) -> Option<bool> {
        let id = id?;
        (self.synced && !self.doubtful).then(|| self.directory.confirmed(id))
    }

    /// 這一輪發的代號下一輪就換（沒有任何可認鍵的視窗），不能拿來記跨輪的事
    pub(super) fn is_fleeting(&self, id: &PartnerId) -> bool {
        self.fleeting.contains(id)
    }

    /// 這個代號還不能上報、也不寫進存檔：下一輪就換（`is_fleeting`），或是還在待編號（向後台要到正式編號之後整列換號，#2903）。
    /// 待編號的代號跨輪不變，記在代號上的事照記，換號時 `move_to_new_ids` 一起搬；所以「記跨輪的事」用 `is_fleeting`，只有上報與寫進存檔的才用這支
    pub(super) fn is_unreported(&self, id: &PartnerId) -> bool {
        self.is_fleeting(id) || self.directory.is_pending(id)
    }

    pub(super) fn apply_answer(&mut self, answer: roster::PartnerAnswer) -> Vec<(PartnerId, PartnerId)> {
        self.synced = true;
        let mut changed: Vec<(PartnerId, PartnerId)> = Vec::new();
        for (from, to) in answer.replaced {
            if self.directory.rekey(&self.token, self.gen, &from, &to) {
                changed.push((from, to));
            }
        }
        for from in answer.refused {
            if let Some(to) = self.directory.reissue(&self.token, self.gen, &from) {
                changed.push((from, to));
            }
        }
        self.directory.confirm(&self.token, self.gen, &answer.accepted);
        changed
    }
}

fn resolved_in(directory: &PartnerDirectory, to_id: Option<&PartnerId>, address: &str) -> Resolve {
    directory.resolve_address(to_id, address)
}

pub(in crate::bridge) fn ids_at(directory: &PartnerDirectory, to_id: Option<&PartnerId>, address: &str, by_alias: impl Fn(&str) -> Vec<PartnerId>) -> Vec<PartnerId> {
    match resolved_in(directory, to_id, address) {
        Resolve::One(id) => vec![id],
        Resolve::Ambiguous(ids) => ids,
        Resolve::NotFound if crate::bridge::name_gate::display_effective() => by_alias(address),
        Resolve::NotFound => Vec::new(),
    }
}

impl Core {
    pub(super) fn load_directory(&mut self, now: u64) {
        let identity = &mut self.identity;
        for (file, note) in identity.directory.load(&identity.token, identity.gen, &self.cfg.work_dir, now) {
            identity.doubtful |= !matches!(note, LoadNote::Unreadable(_) | LoadNote::BadClaimKeys(_));
            self.log.line(&match note {
                LoadNote::Bad => format!("{file} unreadable: not used"),
                LoadNote::BadKept(Some(kept)) => format!("{file} unreadable: not used, kept as {kept}"),
                LoadNote::BadKept(None) => format!("{file} unreadable: not used, could not keep a copy"),
                LoadNote::UnknownVersion(v) => format!("{file} has unknown version {v}: not used, not overwritten"),
                LoadNote::SkippedEntries(n) => format!("{file}: skipped {n} malformed entr(ies)"),
                LoadNote::Unreadable(e) => format!("{file} temporarily unreadable ({e}): will retry"),
                LoadNote::BadClaimKeys(n) => format!("{file}: {n} claim key(s) malformed, treated as already-numbered"),
            });
        }
        self.note_directory_load(now);
    }

    fn apply_inherits(&mut self, now: u64) {
        let identity = &self.identity;
        for (from, to) in crate::bridge::engines::codex::new_talk::take_moved(|s| !identity.directory.session_holders(s).is_empty()) {
            for partner in identity.directory.session_holders(&from) {
                identity.directory.inherit(&identity.token, identity.gen, &to, &partner, now);
            }
            self.talks_moved.push((from, to));
        }
        let Some(ops) = self.partner_ops.clone() else { return };
        for (session, partner) in ops.take_inherits() {
            if identity.directory.inherit(&identity.token, identity.gen, &session, &partner, now) == Inherited::NotReady {
                ops.put_back_inherit(session, partner);
            }
        }
    }

    /// 這一輪的名單交給目錄認人，代號填回每個視窗。目錄存檔還沒讀成時視窗沒有代號（下一輪再試）。
    /// `asn`＝要回報的 ASN 自己視窗名；`awaiting`＝開著、在等本人按確認的視窗。
    /// 回這些等確認視窗認到的代號，順序同 `awaiting`；目錄存檔還沒讀成時是空的
    pub(super) fn bind_partners(&mut self, list: &mut [Window], asn: Option<&str>, awaiting: &[Awaiting], now: u64) -> Vec<PartnerId> {
        self.load_directory(now);
        self.apply_inherits(now);
        self.arm_launches(now);
        let created = self.created.clone();
        let process = |pid: u32| (pid != 0).then(|| created(pid).map(|at| ProcRef(pid, at))).flatten();
        let mut seen: Vec<Observation> = list.iter().map(|w| partner_round::observe(w, process(w.pid))).collect();
        // ASN 自己的視窗不在名單裡，自己算一筆（固定的穩定鍵）；回報時要不要送由 `roster::partner_body` 決定
        if let Some(name) = asn {
            seen.push(Observation {
                name: SourceName::from(name.to_string()),
                engine: Engine("asn".into()),
                presence: Presence::Online,
                session: None,
                process: None,
                terminal: None,
                worker_id: Some(partner_round::OWN_WINDOW_WORKER_ID.into()),
            });
        }
        seen.extend(awaiting.iter().map(|a| partner_round::observe_awaiting(a, process(a.root_pid))));
        self.update_hold(&seen, now);
        // 有沒有可認的鍵，照目錄認人的標準算（格式不合的對話編號不算）
        let keyed: Vec<bool> = seen.iter().map(crate::partner::bind::has_usable_key).collect();
        // 名單上沒有可認鍵的視窗：這一輪暫不上報（記下視窗名與缺的鍵，同步前寫 log）
        let unkeyed: Vec<withheld::Withheld> =
            list.iter().zip(&seen).zip(&keyed).filter(|(_, keyed)| !**keyed).map(|((w, o), _)| withheld::Withheld { pid: w.pid, name: w.name.clone(), missing: withheld::missing_keys(o) }).collect();
        // 沒有程序編號的視窗分不出是哪一個，不算進來（它們歸同一桶，桶消失時不寫「有鍵了」）
        let keyed_now: HashSet<withheld::Mark> = list.iter().zip(&keyed).filter(|(w, keyed)| **keyed && w.pid != 0).map(|(w, _)| withheld::key_for(w.pid)).collect();
        let identity = &mut self.identity;
        identity.fleeting.clear();
        identity.withheld.now.clear();
        identity.withheld.fresh = true;
        identity.withheld.keyed_now = keyed_now;
        let Some(ids) = identity.directory.ingest(&identity.token, identity.gen, seen.clone(), now) else {
            list.iter_mut().for_each(|w| w.partner_id = None);
            identity.asn = None;
            return Vec::new();
        };
        identity.withheld.now = unkeyed;
        for (w, id) in list.iter_mut().zip(&ids) {
            w.partner_id = Some(id.clone());
        }
        identity.asn = asn.and_then(|_| ids.get(list.len()).cloned());
        identity.fleeting = ids.iter().zip(keyed).filter(|(_, keyed)| !keyed).map(|(id, _)| id.clone()).collect();
        let changed = identity.changed.track(list, &seen, &ids);
        for line in changed {
            self.log.line(&line);
        }
        self.save_directory(now);
        // 交給目錄的順序是名單、ASN 自己的視窗（有回報才有）、等確認的視窗
        ids.into_iter().skip(list.len() + usize::from(asn.is_some())).collect()
    }

    pub(super) fn partners_at(&self, to_id: Option<&PartnerId>, address: &str) -> Vec<PartnerId> {
        let hits = ids_at(&self.identity.directory, to_id, address, |a| self.known.partners_by_alias(a));
        self.roster.iter().filter_map(|w| w.partner_id.as_ref()).filter(|id| hits.contains(id)).cloned().collect()
    }

    pub(super) fn alias_only_partner(&self, address: &str) -> Option<PartnerId> {
        if !crate::bridge::name_gate::display_effective() || !matches!(self.resolved(None, address), Resolve::NotFound) {
            return None;
        }
        self.partners_at(None, address).into_iter().next()
    }

    pub(super) fn partner_at(&self, address: &str) -> Option<PartnerId> {
        self.partners_at(None, address).into_iter().next()
    }

    fn resolved(&self, to_id: Option<&PartnerId>, address: &str) -> Resolve {
        resolved_in(&self.identity.directory, to_id, address)
    }

    pub(super) fn partner_seen(&self, address: &str) -> Option<PartnerId> {
        match self.partners_at(None, address).as_slice() {
            [one] => Some(one.clone()),
            [] => match self.resolved(None, address) {
                Resolve::One(id) => Some(id),
                _ => None,
            },
            _ => None,
        }
    }

    pub(super) fn partners_seen(&self, address: &str) -> Vec<PartnerId> {
        let found = match self.resolved(None, address) {
            Resolve::One(id) if self.down.iter().any(|w| w.partner_id.as_ref() == Some(&id)) => match self.identity.directory.resolve_typed(address) {
                Resolve::NotFound => Resolve::One(id),
                everyone => everyone,
            },
            found => found,
        };
        match found {
            Resolve::One(id) => vec![id],
            Resolve::Ambiguous(ids) => ids,
            Resolve::NotFound => Vec::new(),
        }
    }

    pub(super) fn partners_meant(&self, m: &Mail, address: &str) -> Vec<PartnerId> {
        let seen = self.partners_seen(address);
        if !seen.is_empty() {
            return seen;
        }
        m.meant.iter().filter(|id| self.identity.directory.get(id).is_some()).cloned().collect()
    }

    pub(super) fn shown_of(&self, id: &PartnerId) -> String {
        match self.window(Some(id)) {
            Some(w) => w.name.clone(),
            None => self.identity.directory.get(id).map(|p| p.display.to_string()).unwrap_or_default(),
        }
    }

    /// 這個代號現在在名單上的那一列
    pub(super) fn window(&self, to: Option<&PartnerId>) -> Option<&Window> {
        let to = to?;
        self.roster.iter().find(|w| w.partner_id.as_ref() == Some(to))
    }

    /// 測試用：照現在的名單再跑一輪認人與暫不上報的 log（不重讀 sessions 檔）
    #[cfg(test)]
    pub(in crate::bridge) fn test_round(&mut self) {
        let mut list = std::mem::take(&mut self.roster);
        let now = self.now;
        self.bind_partners(&mut list, None, &[], now);
        self.roster = list;
        self.test_settle_claims();
        self.note_withheld();
    }

    /// 測試用：模擬後台已經替待編號的視窗都發了編號（編號取要號鍵前 20 字，和 `claim_it` 的假後台一樣），換號照正式的流程
    #[cfg(test)]
    pub(in crate::bridge) fn test_settle_claims(&mut self) {
        let done = self.identity.directory.test_settle_claims(&self.identity.token, self.identity.gen);
        self.move_to_new_ids(&done);
        let now = self.now;
        self.save_directory(now);
    }

    /// 測試用：名單多塞一個視窗，和正式的名單一樣交給目錄發代號（直接改 `roster` 的視窗沒有代號，收信路徑認不到）
    #[cfg(test)]
    pub(in crate::bridge) fn test_add_window(&mut self, w: Window) {
        let mut list = std::mem::take(&mut self.roster);
        list.push(w);
        let now = self.now;
        self.bind_partners(&mut list, None, &[], now);
        self.roster = list;
        self.roster_at = u64::MAX;
        self.test_settle_claims();
    }

    /// 測試用：讓目錄認得這個視窗、而且它現在不在名單上（升級後目錄裡有離線紀錄的情形）。目錄已經認得就不動。
    /// `w` 要帶對話編號之類的鍵，不然目錄下一輪就把這筆清掉
    #[cfg(test)]
    pub(in crate::bridge) fn test_know_offline(&mut self, w: Window) {
        if self.partners_seen(&w.name).is_empty() {
            self.test_add_window(w);
            self.roster.pop();
        }
    }

    /// 測試用：終端監看名單上的一位，代號和收發橋認的是同一位
    #[cfg(test)]
    pub(in crate::bridge) fn test_member(&self, label: &str) -> crate::launch::mux_watch::Member {
        crate::launch::mux_watch::Member { id: self.partner_seen(label).expect("目錄認得這一位"), label: label.to_string() }
    }

    /// 夥伴目錄的唯讀把手（給遠端操作與畫面命令認人；寫目錄的權杖不出這個模組）
    pub(in crate::bridge) fn directory_handle(&self) -> PartnerDirectory {
        self.identity.directory.clone()
    }

    pub(super) fn shown_windows(&self) -> impl Iterator<Item = &Window> {
        self.roster.iter().chain(&self.down)
    }

    pub(super) fn reportable_windows(&self) -> Vec<Window> {
        let mut windows: Vec<Window> = self.shown_windows().filter(|w| !w.partner_id.as_ref().is_some_and(|id| self.identity.is_unreported(id))).cloned().collect();
        self.known.display_windows(&mut windows, crate::bridge::name_gate::display_effective());
        windows
    }

    pub(super) fn asn_partner_id(&self) -> Option<PartnerId> {
        self.identity.asn.clone()
    }

    /// 夥伴同步成功之後套用後台的答覆：收下的記起來；併掉的編號換成接班後那一位；不收的換一個新的。名單上的代號跟著換
    pub(super) fn apply_partner_answer(&mut self, answer: roster::PartnerAnswer, now: u64) {
        let changed = self.identity.apply_answer(answer);
        self.move_to_new_ids(&changed);
        self.save_directory(now);
    }

    pub(super) fn move_to_new_ids(&mut self, changed: &[(PartnerId, PartnerId)]) {
        for (from, to) in changed {
            for w in self.roster.iter_mut().chain(&mut self.down).filter(|w| w.partner_id.as_ref() == Some(from)) {
                w.partner_id = Some(to.clone());
            }
            if self.identity.asn.as_ref() == Some(from) {
                self.identity.asn = Some(to.clone());
            }
            self.identity.changed.rekey(from, to);
            // 記在代號上的狀態跟著換號
            if let Some(t) = self.active.remove(from) {
                self.active.insert(to.clone(), t);
            }
            if let Some(r) = self.last_requester.remove(from) {
                self.last_requester.insert(to.clone(), r);
            }
            self.up_retry.rekey(from, to);
            if self.seen_run.remove(from) {
                self.seen_run.insert(to.clone());
            }
            if let Some(t) = self.missing.remove(from) {
                self.missing.insert(to.clone(), t);
            }
            if let Some(held) = self.awaiting.remove(from) {
                self.awaiting.insert(to.clone(), held);
            }
            if self.mux_pending.remove(from) {
                self.mux_pending.insert(to.clone());
            }
            if self.mux_lost.remove(from) {
                self.mux_lost.insert(to.clone());
            }
            if self.mux_exited.remove(from) {
                self.mux_exited.insert(to.clone());
            }
            if let Some(t) = self.notice_windows.remove(from) {
                self.notice_windows.insert(to.clone(), t);
            }
            self.known.rekey(from, to);
            self.rekey_seats(from, to);
            self.rekey_kept_files(from, to);
            self.just_closed.rekey(from, to);
            self.rekey_reminders(from, to);
            for p in self.pending.iter_mut().filter(|p| p.target_id.as_ref() == Some(from)) {
                p.target_id = Some(to.clone());
            }
        }
        self.note_seats();
        for (from, to) in changed {
            self.rekey_told(from, to);
        }
    }

    /// 橋裡的狀態表與目錄裡的事件、寫檔
    pub(super) fn save_directory(&mut self, now: u64) {
        let identity = &self.identity;
        for note in identity.directory.take_notes(&identity.token) {
            self.log.line(&note.to_string());
        }
        if let Some(e) = identity.directory.save_if_dirty(&identity.token, identity.gen, &self.cfg.work_dir, now) {
            self.log.line(&format!("partner directory save failed: {e} (kept in memory)"));
        }
    }

}
