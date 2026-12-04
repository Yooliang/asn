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
//!
//! 「這件事講過沒」的記錄鍵是夥伴代號（[`ToldKey`]），值是講過的那段內容：同一段不重講，內容變了才再講（#2479）。
use super::roster_notice::show_name;
use super::*;
use crate::bridge::name_gate;
use crate::launch::term::Relabel;
use crate::names::PARTNER_NAME_MAX;

/// 「講過沒」的記錄鍵
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum ToldKey {
    Partner(PartnerId),
    /// 認不出是哪位（名單上沒有這個程序、還沒發代號、或發的代號下一輪就換）時，退回記程序編號
    Window(u32),
}

/// 記下「對 `key` 講過 `said`」；回傳先前記的是不是同一段（是＝不用再講）。
/// 認不出代號時記在程序編號 `pid` 底下的，認出來之後搬到代號底下，不重講
pub(super) fn told_before<V: Clone + PartialEq>(told: &mut HashMap<ToldKey, V>, key: ToldKey, pid: u32, said: V) -> bool {
    let by_pid = told.remove(&ToldKey::Window(pid));
    told.insert(key, said.clone()).or(by_pid) == Some(said)
}

fn move_told<V>(told: &mut HashMap<ToldKey, V>, from: &ToldKey, to: &ToldKey) {
    if let Some(v) = told.remove(from) {
        told.insert(to.clone(), v);
    }
}

impl Core {
    /// 名單上這一列的記錄鍵
    pub(super) fn key_of(&self, w: &Window) -> ToldKey {
        match w.partner_id.as_ref().filter(|id| !self.identity.is_fleeting(id)) {
            Some(id) => ToldKey::Partner(id.clone()),
            None => ToldKey::Window(w.pid),
        }
    }

    /// 這個程序（Claude 視窗）的記錄鍵。改名偵測跑在認人之前，這時名單是上一輪的（同一個程序）
    pub(super) fn told_key(&self, pid: u32) -> ToldKey {
        self.roster.iter().find(|w| w.pid == pid && w.engine == "claude").map_or(ToldKey::Window(pid), |w| self.key_of(w))
    }

    /// 夥伴代號換號（後台併號、不收）時，講過的記錄跟著換，不重講
    pub(super) fn rekey_told(&mut self, from: &PartnerId, to: &PartnerId) {
        let (a, b) = (ToldKey::Partner(from.clone()), ToldKey::Partner(to.clone()));
        move_told(&mut self.roster_withheld_told, &a, &b);
        move_told(&mut self.name_rule_told, &a, &b);
        move_told(&mut self.rename_told, &a, &b);
        move_told(&mut self.relabel_told, &a, &b);
        let swap = |k: ToldKey| if k == a { b.clone() } else { k };
        self.roster_clip_told = std::mem::take(&mut self.roster_clip_told).into_iter().map(|(k, field)| (swap(k), field)).collect();
        self.roster_dropped_told = std::mem::take(&mut self.roster_dropped_told).into_iter().map(|(k, said)| (k.map(swap), said)).collect();
        // 對寄件人講過「先留著」「對方要自己收信」的記錄：夥伴那一半是代號，跟著換
        let to_new = |(sender, id): (SenderKey, PartnerId)| (sender, if id == *from { to.clone() } else { id });
        self.awaiting_told = std::mem::take(&mut self.awaiting_told).into_iter().map(to_new).collect();
        self.self_pull_told = std::mem::take(&mut self.self_pull_told).into_iter().map(to_new).collect();
    }

    /// 這個視窗（程序編號＋建立時間）最後一個合規的名字：先看上一輪記的（同一個視窗），沒有再查認得的夥伴存檔（同對話最新一列）
    pub(super) fn prior_good(&self, pid: u32, created: Option<u64>, session: Option<&str>) -> Option<String> {
        let same_window = self.rename_prev.iter().find(|p| p.pid == pid && p.created.is_some() && p.created == created);
        if let Some(g) = same_window.and_then(|p| p.good.clone()) {
            return Some(g);
        }
        session.and_then(|s| self.known.last_good_for(s))
    }

    /// 名單上傳前：算出這一輪要扣下不傳的 Claude 夥伴（#2544，判斷問 `name_gate::withhold_from_roster`），新出現的講一次白話
    /// （畫面一則、那個視窗一則）；不再符合（改好了、視窗不在了）的忘掉，之後再壞可再講。log 只寫名字前 20 字與字數
    pub(super) fn roster_withheld(&mut self) -> HashSet<PartnerId> {
        let created = self.created.clone();
        // 這一輪要扣下的：（通知裡寫的名字, 程序編號, 夥伴代號）
        let mut held: Vec<(String, u32, PartnerId)> = Vec::new();
        // 判斷看視窗現名（名字太長是現名的事、舊名才是退路）；回傳的是名單上那一列的夥伴代號，上傳過濾照代號比（#2479）
        for w in self.claude_roster.iter().filter(|w| w.engine == "claude") {
            let Some(sid) = w.session_id.as_deref() else { continue };
            // 沒有代號（目錄存檔還沒讀成、或這個視窗不在名單上）：問不出後台收下過沒有，判斷本來就是「不猜、照傳」，
            // 所以要扣的每一位一定有代號可以過濾
            let Some(id) = self.partner_of_pid(w.pid) else { continue };
            let good = self.prior_good(w.pid, created(w.pid), Some(sid));
            if name_gate::withhold_from_roster(&w.name, good.as_deref(), self.identity.backend_knew(Some(&id))) {
                held.push((w.name.clone(), w.pid, id));
            }
        }
        held.sort_by(|a, b| (&a.0, a.1).cmp(&(&b.0, b.1)));
        let max = roster::ROSTER_NAME_MAX;
        let mut still: HashSet<ToldKey> = HashSet::new();
        for (written, pid, _) in &held {
            let key = self.told_key(*pid);
            still.insert(key.clone());
            if told_before(&mut self.roster_withheld_told, key, *pid, written.clone()) {
                continue;
            }
            let shown = DisplayName::new(written);
            self.log.line(&format!("roster entry withheld before upload: len={} shown={:?} (over backend limit, no usable old name, backend never knew this session)", written.chars().count(), show_name(&shown)));
            self.tell_user(&format!("[ASN] 夥伴「{}」的名字太長（超過 {max} 字），改名之前其他設備看不到它；請在那個視窗用 /rename 改短。", show_name(&shown)));
            let to = self.partner_of_pid(*pid);
            self.tell_window(to.as_ref(), &format!("（收發室）你這個視窗的名字太長（超過 {max} 字），改名之前其他設備看不到你；請在這個視窗用 /rename 改短。（這是系統通知，不用回覆。）"));
        }
        // 不再符合的忘掉
        self.roster_withheld_told.retain(|k, _| still.contains(k));
        held.into_iter().map(|(_, _, id)| id).collect()
    }

    /// 開著時名字被改成 `new`：不合 ASN 命名規則就當下講一次（同一位夥伴同一個名字只講一次）
    pub(super) fn note_bad_rename(&mut self, pid: u32, new: &str) {
        if name_gate::is_compliant(new) {
            return;
        }
        let key = self.told_key(pid);
        if told_before(&mut self.name_rule_told, key, pid, new.to_string()) {
            return;
        }
        let shown = DisplayName::new(new);
        self.log.line(&format!("window renamed to a name outside the ASN rule: len={} shown={:?}", new.chars().count(), show_name(&shown)));
        self.tell_user(&format!("[ASN] 夥伴的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 {PARTNER_NAME_MAX} 字，第一個字不能是連字號），請在那個視窗用 /rename 改名。", show_name(&shown)));
        // 排到這一輪認完人之後送給那個程序對應的夥伴
        self.window_tells.push((pid, format!("（收發室）你的名字「{}」不合 ASN 的命名規則（只用中文字、英文字母、數字和連字號，最多 {PARTNER_NAME_MAX} 字，第一個字不能是連字號），請在這個視窗用 /rename 改名。（這是系統通知，不用回覆。）", show_name(&shown))));
    }

    /// 名字改好（或視窗不在了）的就忘掉，之後再被改壞可再講
    pub(super) fn forget_fixed_names(&mut self) {
        let current: HashMap<ToldKey, &str> = self.claude_roster.iter().map(|w| (self.told_key(w.pid), w.name.as_str())).collect();
        // 比的是講過的那段內容還在不在那個視窗上
        self.name_rule_told.retain(|k, said| current.get(k).is_some_and(|text| *text == said.as_str()));
    }

    /// 改名時終端清單沒跟上（新名字被終端標題規則拒絕）：原因進 log，同一位夥伴同一組（舊名, 新名）對使用者與那個視窗講一次
    pub(super) fn note_relabel_result(&mut self, pid: u32, old: &str, new: &str, result: &Relabel) {
        let Relabel::Rejected(why) = result else { return };
        let (old_shown, new_shown) = (DisplayName::new(old), DisplayName::new(new));
        self.log.line(&format!("relabel rejected: {} -> {}: {why}", show_name(&old_shown), show_name(&new_shown)));
        // 同一件事只講一次：新名不合 ASN 命名規則時，「不合命名規則」那則（note_bad_rename）已經叫人改名，改好之後終端也會跟上，
        // 不再另發這則。合規名一定過終端標題規則（見 launch/term.rs 的 _2498_合規名一定過終端標題規則），所以這則只剩理論上的情況
        if !name_gate::is_compliant(new) {
            return;
        }
        let key = self.told_key(pid);
        if told_before(&mut self.relabel_told, key, pid, (old.to_string(), new.to_string())) {
            return;
        }
        self.tell_user(&format!("[ASN] 夥伴「{}」改名之後，終端清單沒有跟著改：{why}。", show_name(&new_shown)));
        self.window_tells.push((pid, format!("（收發室）你的名字改了，但終端清單沒有跟著改：{why}。請在這個視窗用 /rename 改成別的名字。（這是系統通知，不用回覆。）")));
    }
}
