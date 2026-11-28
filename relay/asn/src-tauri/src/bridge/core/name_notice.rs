//! 名字問題的通知（#2498 PR-3a）。判斷一律問出口 [`name_gate`]，這裡只做接線與通知：
//! 1. 開著時被改成不合 ASN 命名規則的名字：當下講一次白話（這張還不改搬名字的行為，各表照舊）；
//! 2. 改名後終端清單沒跟上（`Relabel::Rejected`）：把原因講一次。
//!
//! 「名字太長又沒有舊名就不上傳」這次不做：要先有持久保存的「對話編號 → 夥伴編號」對照，才判斷得出後台是不是從沒認得這段對話
//! （`partners` 只在記憶體、以名字為鍵，重開就沒了）；不傳一個後台認得的夥伴會讓它被當成離開。超長的名字照傳，由後台丟掉並回
//! `dropped`，走 `roster_notice` 的通知。
//!
//! 通知出口與 `roster_notice` 同一支（bridge.log 一行＋桌面版 ui.log＋視窗提醒），畫面只顯示名字前 20 字，log 不寫名字原文。
use super::roster_notice::show_name;
use super::*;
use crate::bridge::name_gate;
use crate::launch::term::Relabel;

impl Core {
    /// 這個視窗（程序編號＋建立時間）最後一個合規的名字：先看上一輪記的（同一個視窗），沒有再查認得的夥伴存檔（同對話最新一列）
    pub(super) fn prior_good(&self, pid: u32, created: Option<u64>, session: Option<&str>) -> Option<String> {
        let same_window = self.rename_prev.iter().find(|p| p.pid == pid && p.created.is_some() && p.created == created);
        if let Some(g) = same_window.and_then(|p| p.good.clone()) {
            return Some(g);
        }
        session.and_then(|s| self.known.last_good_for(s))
    }

    /// 開著時名字被改成 `new`：不合 ASN 命名規則就當下講一次（同一個名字只講一次）
    pub(super) fn note_bad_rename(&mut self, new: &str) {
        if name_gate::is_compliant(new) {
            return;
        }
        if !self.name_rule_told.insert(new.to_string()) {
            return;
        }
        self.log.line(&format!("window renamed to a name outside the ASN rule: len={} shown={:?}", new.chars().count(), show_name(new)));
        self.tell_user(&format!("[ASN] 夥伴的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 40 字，第一個字不能是連字號），請在那個視窗用 /rename 改名。", show_name(new)));
        // 視窗在名單上叫什麼（ASN 用的名字）才找得到它；對照表沒有就是現名
        let to = self.effective_of_raw(new);
        self.tell_window(&to, &format!("（收發室）你的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 40 字，第一個字不能是連字號），請在這個視窗用 /rename 改名。（這是系統通知，不用回覆。）", show_name(new)));
    }

    /// 名字改好（或視窗不在了）的就忘掉，之後再被改壞可再講
    pub(super) fn forget_fixed_names(&mut self) {
        let present: HashSet<&str> = self.claude_roster.iter().map(|w| w.name.as_str()).collect();
        self.name_rule_told.retain(|n| present.contains(n.as_str()));
    }

    /// 改名時終端清單沒跟上（新名字被終端標題規則拒絕）：原因進 log，同一組（舊名, 新名）對使用者與那個視窗講一次
    pub(super) fn note_relabel_result(&mut self, old: &str, new: &str, result: &Relabel) {
        let Relabel::Rejected(why) = result else { return };
        self.log.line(&format!("relabel rejected: {} -> {}: {why}", show_name(old), show_name(new)));
        // 同一件事只講一次：新名不合 ASN 命名規則時，「不合命名規則」那則（note_bad_rename）已經叫人改名，改好之後終端也會跟上，
        // 不再另發這則。合規名一定過終端標題規則（見 launch/term.rs 的 _2498_合規名一定過終端標題規則），所以這則只剩理論上的情況
        if !name_gate::is_compliant(new) {
            return;
        }
        if !self.relabel_told.insert((old.to_string(), new.to_string())) {
            return;
        }
        self.tell_user(&format!("[ASN] 夥伴「{}」改名之後，終端清單沒有跟著改：{why}。", show_name(new)));
        self.tell_window(new, &format!("（收發室）你的名字改了，但終端清單沒有跟著改：{why}。請在這個視窗用 /rename 改成別的名字。（這是系統通知，不用回覆。）"));
    }
}
