//! 名字問題的通知（#2498 PR-3a）。判斷一律問出口 [`name_gate`]，這裡只做接線與通知：
//! 1. 開著時被改成不合 ASN 命名規則的名字：當下講一次白話（這張還不改搬名字的行為，各表照舊）；
//! 2. 改名後終端清單沒跟上（`Relabel::Rejected`）：把原因講一次。
//!
//! 3. 「名字太長又沒有舊名」（#2544，#2509 當初拿掉的那一種）：要先知道後台收下過這一位沒有（夥伴目錄記著，#2479）
//!    才判斷得出後台是不是從沒認得他；不傳一個後台認得的夥伴會讓它被當成離開。所以只有「後台從沒認得」的那一筆在上傳前扣下
//!    （判斷在 `name_gate::withhold_from_roster`），其餘照傳；後台認得過的超長名字照傳，由後台丟掉並回 `dropped`，走 `roster_notice` 的通知。
//!    存檔讀不到或壞檔時不猜，一律照傳。
//!
//! 通知出口與 `roster_notice` 同一支（bridge.log 一行＋桌面版 ui.log＋視窗提醒），畫面只顯示名字前 20 字，log 不寫名字原文。
use super::roster_notice::show_name;
use super::*;
use crate::bridge::name_gate;
use crate::launch::term::Relabel;
use crate::names::PARTNER_NAME_MAX;

impl Core {
    /// 這個視窗（程序編號＋建立時間）最後一個合規的名字：先看上一輪記的（同一個視窗），沒有再查認得的夥伴存檔（同對話最新一列）
    pub(super) fn prior_good(&self, pid: u32, created: Option<u64>, session: Option<&str>) -> Option<String> {
        let same_window = self.rename_prev.iter().find(|p| p.pid == pid && p.created.is_some() && p.created == created);
        if let Some(g) = same_window.and_then(|p| p.good.clone()) {
            return Some(g);
        }
        session.and_then(|s| self.known.last_good_for(s))
    }

    /// 名單上傳前：算出這一輪要扣下不傳的 Claude 視窗名（#2544，判斷問 `name_gate::withhold_from_roster`），新出現的講一次白話
    /// （畫面一則、那個視窗一則）；不再符合（改好了、視窗不在了）的忘掉，之後再壞可再講。log 只寫名字前 20 字與字數
    pub(super) fn roster_withheld_names(&mut self) -> HashSet<String> {
        let created = self.created.clone();
        let mut out: HashSet<String> = HashSet::new();
        // 判斷看視窗現名（名字太長是現名的事、舊名才是退路）；回傳的集合用名單上的名字（ASN 用的名字，關著時就是現名），
        // 和 `refresh_roster` 的上傳過濾比的是同一種名字（#2498 H1／B8）
        for w in self.claude_roster.iter().filter(|w| w.engine == "claude") {
            let Some(sid) = w.session_id.as_deref() else { continue };
            let good = self.prior_good(w.pid, created(w.pid), Some(sid));
            let id = self.roster.iter().find(|r| r.session_id.as_deref() == Some(sid)).and_then(|r| r.partner_id.as_deref());
            if name_gate::withhold_from_roster(&w.name, good.as_deref(), self.identity.backend_knew(id)) {
                out.insert(self.effective_of_raw(&w.name));
            }
        }
        self.roster_withheld_told.retain(|n| out.contains(n));
        let mut fresh: Vec<String> = out.iter().filter(|n| self.roster_withheld_told.insert((*n).clone())).cloned().collect();
        fresh.sort();
        let max = roster::ROSTER_NAME_MAX;
        for name in fresh {
            self.log.line(&format!("roster entry withheld before upload: len={} shown={:?} (over backend limit, no usable old name, backend never knew this session)", name.chars().count(), show_name(&name)));
            self.tell_user(&format!("[ASN] 夥伴「{}」的名字太長（超過 {max} 字），改名之前其他設備看不到它；請在那個視窗用 /rename 改短。", show_name(&name)));
            // 集合裡已經是名單上的名字（ASN 用的名字），直接寄給它
            let to = name.clone();
            self.tell_window(&to, &format!("（收發室）你這個視窗的名字太長（超過 {max} 字），改名之前其他設備看不到你；請在這個視窗用 /rename 改短。（這是系統通知，不用回覆。）"));
        }
        out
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
        self.tell_user(&format!("[ASN] 夥伴的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 {PARTNER_NAME_MAX} 字，第一個字不能是連字號），請在那個視窗用 /rename 改名。", show_name(new)));
        // 視窗在名單上叫什麼（ASN 用的名字）才找得到它；對照表沒有就是現名
        let to = self.effective_of_raw(new);
        self.tell_window(&to, &format!("（收發室）你的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 {PARTNER_NAME_MAX} 字，第一個字不能是連字號），請在這個視窗用 /rename 改名。（這是系統通知，不用回覆。）", show_name(new)));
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
        let to = self.effective_of_raw(new);
        self.tell_window(&to, &format!("（收發室）你的名字改了，但終端清單沒有跟著改：{why}。請在這個視窗用 /rename 改成別的名字。（這是系統通知，不用回覆。）"));
    }
}
