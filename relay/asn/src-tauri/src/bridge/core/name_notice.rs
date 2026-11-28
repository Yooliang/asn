//! 名字問題的通知與「哪些名字不上傳」（#2498 PR-3a）。判斷一律問出口 [`name_gate`]，這裡只做接線與通知：
//! 1. 名字超過後台上限（60 字）、又沒有舊名可退的視窗：電腦端不上傳這一筆，講一次白話（使用者畫面、視窗本身）；
//! 2. 開著時被改成不合 ASN 命名規則的名字：當下講一次白話（這張還不改搬名字的行為，各表照舊）；
//! 3. 改名後終端清單沒跟上（`Relabel::Rejected`）：把原因講一次。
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

    /// 名單上傳要用的視窗：扣掉「不上傳」的那幾筆（內部名單 `self.roster` 不動，信照樣收得到轉得進去）
    pub(super) fn upload_roster(&self) -> Vec<Window> {
        self.roster.iter().filter(|w| !self.name_withheld.contains(&w.name)).cloned().collect()
    }

    /// 後台回的 `dropped` 名字是不是我們已經因為太長而沒上傳、也講過的那一筆（後台回的名字最多 80 字，被截過）
    pub(super) fn is_name_withheld(&self, dropped: &str) -> bool {
        let truncated = dropped.chars().count() >= 80;
        self.name_withheld.iter().any(|n| n == dropped || (truncated && n.starts_with(dropped)))
    }

    /// 每輪名單組好之後：找出要扣下不上傳的視窗，新出現的講一次；名字改好（或視窗不在了）就忘掉，之後再壞可再講
    ///
    /// 開關 `withhold_long_names` 預設關：電腦端目前沒有持久保存「對話編號 → 夥伴編號」（`partners` 只在記憶體、以名字為鍵，
    /// 重開就沒了），判斷不出「後台從來沒認得這段對話」；不傳一個後台認得的夥伴會讓它被當成離開群組。所以正式版全部照傳，
    /// 超長的名字由後台丟掉並回 `dropped`，走 `note_roster_dropped`（行為同 #2503）。要開要等有持久保存的判斷依據（領隊裁定）
    pub(super) fn note_name_issues(&mut self) {
        if !self.withhold_long_names {
            self.name_withheld.clear();
            return;
        }
        let mut now_withheld: HashSet<String> = HashSet::new();
        for w in self.roster.iter().filter(|w| w.engine == "claude" && w.pid != 0) {
            let good = self.rename_prev.iter().find(|s| s.pid == w.pid && s.absent_since.is_none()).and_then(|s| s.good.clone());
            if name_gate::effective(&w.name, good.as_deref()).upload_withheld() {
                now_withheld.insert(w.name.clone());
            }
        }
        let mut fresh: Vec<String> = now_withheld.difference(&self.name_withheld).cloned().collect();
        fresh.sort();
        self.name_withheld = now_withheld;
        for n in fresh {
            self.tell_name_too_long(&n);
        }
    }

    fn tell_name_too_long(&mut self, name: &str) {
        let max = roster::ROSTER_NAME_MAX;
        self.log.line(&format!("roster name withheld: len={} shown={:?} (over backend limit, no earlier valid name)", name.chars().count(), show_name(name)));
        self.tell_user(&format!("[ASN] 夥伴「{}」的名字太長（超過 {max} 字），改名之前其他設備看不到它；請在那個視窗用 /rename 改短。", show_name(name)));
        self.tell_window(name, &format!("（收發室）你這個視窗的名字太長（超過 {max} 字），改名之前其他設備看不到你；請在這個視窗用 /rename 改短。（這是系統通知，不用回覆。）"));
    }

    /// 開著時名字被改成 `new`：不合 ASN 命名規則就當下講一次（同一個名字只講一次）。
    /// 超過後台上限又沒舊名的那種由 [`Core::note_name_issues`] 講，這裡不重複
    pub(super) fn note_bad_rename(&mut self, new: &str, good: Option<&str>) {
        if name_gate::is_compliant(new) || name_gate::effective(new, good).upload_withheld() {
            return;
        }
        if !self.name_rule_told.insert(new.to_string()) {
            return;
        }
        self.log.line(&format!("window renamed to a name outside the ASN rule: len={} shown={:?}", new.chars().count(), show_name(new)));
        self.tell_user(&format!("[ASN] 夥伴的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 40 字，第一個字不能是連字號），請在那個視窗用 /rename 改名。", show_name(new)));
        self.tell_window(new, &format!("（收發室）你的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 40 字，第一個字不能是連字號），請在這個視窗用 /rename 改名。（這是系統通知，不用回覆。）", show_name(new)));
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_withhold_long_names(&mut self, on: bool) {
        self.withhold_long_names = on;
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
        if !self.relabel_told.insert((old.to_string(), new.to_string())) {
            return;
        }
        self.tell_user(&format!("[ASN] 夥伴「{}」改名之後，終端清單沒有跟著改：{why}。", show_name(new)));
        self.tell_window(new, &format!("（收發室）你的名字改了，但終端清單沒有跟著改：{why}。請在這個視窗用 /rename 改成別的名字。（這是系統通知，不用回覆。）"));
    }
}
