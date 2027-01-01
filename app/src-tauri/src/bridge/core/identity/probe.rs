//! 測試用（#2479）：讓每一張「記在夥伴代號上的表」都有某一位的紀錄，再逐張回報有沒有。
//! 後台說併號或不收時，這些表要跟著換號（`apply_partner_answer`）；回歸測試靠這裡逐張核對，拿掉任何一行搬動都會有一張表對不上。
use super::super::name_notice::ToldKey;
use super::super::upstream_retry::Memo;
use super::*;
use crate::bridge::mail_id::MailId;
use crate::bridge::pending::{LastReq, Pending, RoomRef};

impl Core {
    /// 讓記在代號上的每一張表（名單、目錄與 ASN 自己的代號除外，它們由名單流程填）都有 `id` 的紀錄；`now` 當各表記的時間
    pub(in crate::bridge) fn test_seed_tables(&mut self, id: &PartnerId, now: u64) {
        self.active.insert(id.clone(), now);
        self.last_requester.insert(id.clone(), LastReq { from_node: "W".into(), from_agent: "W-政策".into(), mail_id: "m-last".into(), t: now });
        let room = RoomRef { id: "R1".into(), seq: 2, window: "T-乙".into(), member: "W~T-乙".into() };
        let memo = Memo { room, room_name: "群".into(), from: "W".into(), target: "T-乙".into(), to: id.clone(), text: "x".into(), born: now, tries: 0, last_chance: false, told: false };
        self.up_retry.remember("m-held", memo.clone());
        self.up_retry.remember("m-strand", memo);
        self.up_retry.strand("m-strand");
        self.up_retry.mark_down(id, None);
        self.seen_run.insert(id.clone());
        self.missing.insert(id.clone(), now);
        self.awaiting.insert(id.clone(), HashSet::from([MailId::from("m-await")]));
        self.mux_pending.insert(id.clone());
        self.mux_lost.insert(id.clone());
        self.mux_exited.insert(id.clone());
        self.notice_windows.insert(id.clone(), now);
        self.known.touch(id, "T-乙", "claude", now);
        self.just_closed.mark(id, now);
        self.told_only.insert(MailId::from("m-told"), (Some(id.clone()), None, now));
        let mut p = Pending::new("m-pend", "W", "W-政策", "T-乙", now, false);
        p.target_id = Some(id.clone());
        self.pending.push(p);
        let key = ToldKey::Partner(id.clone());
        self.roster_withheld_told.insert(key.clone(), "名".into());
        self.name_rule_told.insert(key.clone(), "名".into());
        self.rename_told.insert(key.clone(), ("舊".into(), "新".into()));
        self.relabel_told.insert(key.clone(), ("舊".into(), "新".into()));
        self.roster_clip_told.insert((key.clone(), "status"));
        self.roster_dropped_told.insert((Some(key), "名".into()));
        // 對寄件人講過「先留著」「對方要自己收信」：夥伴那一半記代號
        self.awaiting_told.insert((SenderKey::new("W", "W-政策"), id.clone()));
        self.self_pull_told.insert((SenderKey::new("W", "W-政策"), id.clone()));
    }

    /// 這個代號現在出現在哪幾張表（固定順序）
    pub(in crate::bridge) fn test_tables_with(&self, id: &PartnerId) -> Vec<&'static str> {
        let key = ToldKey::Partner(id.clone());
        let [up_health, up_stranded, up_memo, up_stranded_memo] = self.up_retry.holds(id);
        let rows: [(&'static str, bool); 28] = [
            ("roster", self.roster.iter().any(|w| w.partner_id.as_ref() == Some(id))),
            ("asn", self.identity.asn.as_ref() == Some(id)),
            ("directory", self.identity.directory.get(id).is_some()),
            ("active", self.active.contains_key(id)),
            ("last_requester", self.last_requester.contains_key(id)),
            ("up_health", up_health),
            ("up_stranded", up_stranded),
            ("up_memo", up_memo),
            ("up_stranded_memo", up_stranded_memo),
            ("seen_run", self.seen_run.contains(id)),
            ("missing", self.missing.contains_key(id)),
            ("awaiting", self.awaiting.contains_key(id)),
            ("mux_pending", self.mux_pending.contains(id)),
            ("mux_lost", self.mux_lost.contains(id)),
            ("mux_exited", self.mux_exited.contains(id)),
            ("notice_windows", self.notice_windows.contains_key(id)),
            ("known", self.known.contains(id)),
            ("just_closed", self.just_closed.contains(id)),
            ("told_only", self.told_only.values().any(|(who, _, _)| who.as_ref() == Some(id))),
            ("pending", self.pending.iter().any(|p| p.target_id.as_ref() == Some(id))),
            ("told_withheld", self.roster_withheld_told.contains_key(&key)),
            ("told_name_rule", self.name_rule_told.contains_key(&key)),
            ("told_rename", self.rename_told.contains_key(&key)),
            ("told_relabel", self.relabel_told.contains_key(&key)),
            ("told_clip", self.roster_clip_told.iter().any(|(k, _)| k == &key)),
            ("told_dropped", self.roster_dropped_told.iter().any(|(k, _)| k.as_ref() == Some(&key))),
            ("told_awaiting", self.awaiting_told.iter().any(|(_, who)| who == id)),
            ("told_self_pull", self.self_pull_told.iter().any(|(_, who)| who == id)),
        ];
        rows.into_iter().filter(|(_, has)| *has).map(|(name, _)| name).collect()
    }

    /// 這一位在 `active` 表裡記的時間
    pub(in crate::bridge) fn test_active_of(&self, id: &PartnerId) -> Option<u64> {
        self.active.get(id).copied()
    }

    /// ASN 自己的視窗現在的代號
    pub(in crate::bridge) fn test_asn_id(&self) -> Option<PartnerId> {
        self.identity.asn.clone()
    }

    /// 認得的夥伴存檔裡的封存名單（代號）
    pub(in crate::bridge) fn test_known_archived(&self) -> HashSet<PartnerId> {
        self.known.archived_ids()
    }

    /// 把這幾位記成已封存
    pub(in crate::bridge) fn test_set_known_archived(&mut self, ids: &[PartnerId]) {
        self.known.set_archived(ids.iter().cloned().collect());
    }

    /// 直接套一份後台的答覆（不經過夥伴同步的網路往返）
    pub(in crate::bridge) fn test_apply_answer(&mut self, answer: roster::PartnerAnswer, now: u64) {
        self.apply_partner_answer(answer, now);
    }
}
