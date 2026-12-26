use super::*;

const HELD_MATCH_WINDOW_MS: u64 = 300_000;
const RECENT_FORWARDS_MAX: usize = 50;
const HELD_OPEN_MAX: usize = 500;
const HELD_OPEN_TTL_MS: u64 = 86_400_000;
const HELD_TOGETHER_MS: u64 = 60_000;

#[derive(Clone)]
pub(super) struct Forwarded {
    target: String,
    /// 收件夥伴代號（群組通知的冷卻照它算）
    to: Option<PartnerId>,
    /// 轉交那一刻送進視窗用的名字（視窗現名）；CLI 回報的收件人是它，不是 `target`（#2498 3b-1）
    raw_target: String,
    origin: Origin,
    /// 群組訊息：通知貼回群組
    room: Option<RoomRef>,
    /// 這封本身是收發室通知：出問題也不再發通知
    is_notice: bool,
    at: u64,
}

impl Forwarded {
    /// `recipient` 是 CLI 回報的收件人原文（視窗現名）。跟寄件人指定的名字或轉交那一刻送進去的現名任一對上就算
    /// （轉交之後視窗改名、對照表換了，也還對得回去）
    fn is_for(&self, recipient: &str) -> bool {
        let t = self.target.trim_start_matches('@');
        t.eq_ignore_ascii_case(recipient) || same_name(t, recipient) || self.raw_target.eq_ignore_ascii_case(recipient) || same_name(&self.raw_target, recipient)
    }
}

impl Core {
    pub(super) fn note_forwarded(&mut self, p: &Pending) {
        if self.recent_forwards.len() >= RECENT_FORWARDS_MAX {
            self.recent_forwards.remove(0);
        }
        let is_notice = self.bounce_notices.contains(&p.id);
        // 取登記轉交那一次實際送進視窗的現名（parser 記的）：登記與這裡之間視窗若改了名，CLI 回報的收件人才對得回來。
        // parser 沒有這個編號（重開之後、不經 worker 的引擎）才用信上記的收件名
        let raw_target = self.parser.sent_to(&p.id).map(|r| r.trim_start_matches('@').to_string()).unwrap_or_else(|| p.target.trim_start_matches('@').to_string());
        self.recent_forwards.push(Forwarded { target: p.target.clone(), to: p.target_id.clone(), raw_target, origin: Origin::of(p), room: p.room.clone(), is_notice, at: self.now });
    }

    /// 時間窗內最新一封還沒通知過的
    fn take_recent(&mut self, fits: impl Fn(&Forwarded) -> bool) -> Option<Forwarded> {
        let now = self.now;
        let i = self.recent_forwards.iter().rposition(|f| fits(f) && now.saturating_sub(f.at) <= HELD_MATCH_WINDOW_MS)?;
        Some(self.recent_forwards.remove(i))
    }

    /// 最早一封卡住中的（不看時間窗）
    fn take_held(&mut self, fits: impl Fn(&Forwarded) -> bool) -> Option<Forwarded> {
        let i = self.held_open.iter().enumerate().filter(|(_, f)| fits(f)).min_by_key(|(_, f)| f.at).map(|(i, _)| i)?;
        Some(self.held_open.remove(i))
    }

    fn take_problem(&mut self, kind: &str, recipient: &str) -> Option<Forwarded> {
        match kind {
            "released" | "expired" => self.take_held(|f| f.is_for(recipient)),
            "denied" => match self.take_held(|f| f.is_for(recipient)) {
                Some(f) => Some(f),
                None => self.take_recent(|f| f.is_for(recipient)),
            },
            _ => self.take_recent(|f| f.is_for(recipient)),
        }
    }

    pub(super) async fn on_delivery_problem(&mut self, kind: &str, recipient: &str) {
        self.drop_stale_held();
        let Some(f) = self.take_problem(kind, recipient) else {
            self.log.line(&format!("delivery {kind}: no matching mail"));
            return;
        };
        self.tell_delivery_problem(kind, f).await;
    }

    pub(super) async fn on_delivery_problems(&mut self, kind: &str, recipients: &[String], more: bool, count: usize) {
        self.drop_stale_held();
        let mut hits: Vec<Forwarded> = recipients.iter().filter_map(|r| self.take_problem(kind, r)).collect();
        let first: Vec<u64> = hits.iter().map(|f| f.at).collect();
        let new = matches!(kind, "held" | "refused");
        let near = |f: &Forwarded| first.iter().any(|at| f.at.abs_diff(*at) <= HELD_TOGETHER_MS);
        let named = |f: &Forwarded| recipients.iter().any(|r| f.is_for(r));
        let fits = |f: &Forwarded| (more || named(f)) && (near(f) || !(more || new));
        let rest = count.saturating_sub(recipients.len());
        let pool = if new { &self.recent_forwards } else { &self.held_open }.iter().filter(|f| fits(f)).count();
        if !more || pool <= rest {
            for _ in 0..rest {
                let Some(f) = (if new { self.take_recent(fits) } else { self.take_held(fits) }) else { break };
                hits.push(f);
            }
        }
        if hits.len() < count {
            self.log.line(&format!("delivery {kind}: matched {} of {count}", hits.len()));
        }
        hits.sort_by_key(|f| f.at);
        for f in hits {
            self.tell_delivery_problem(kind, f).await;
        }
    }

    fn drop_stale_held(&mut self) {
        let now = self.now;
        self.held_open.retain(|f| now.saturating_sub(f.at) <= HELD_OPEN_TTL_MS);
    }

    async fn tell_delivery_problem(&mut self, kind: &str, f: Forwarded) {
        self.log.line(&format!("delivery {kind}: matched id={}", f.origin.id));
        if kind == "held" {
            if self.held_open.len() >= HELD_OPEN_MAX {
                self.held_open.remove(0);
            }
            self.held_open.push(f.clone());
        }
        if kind == "released" || f.is_notice || Self::is_system_notice(&f.origin.from_agent) {
            return;
        }
        if let Some(room) = &f.room {
            self.room_delivery_notice(room, f.to.as_ref(), &f.target, kind).await;
            return;
        }
        let shown = f.target.trim_start_matches('@');
        let text = match kind {
            "denied" => format!("你寄給 {shown} 的這封信可能被對方視窗的使用者拒絕了，沒有送進去。收發室不會重送。"),
            "refused" => format!("你寄給 {shown} 的這封信可能沒送進去：對方視窗目前不接受其他視窗的信。收發室不會重送。"),
            "expired" => format!("你寄給 {shown} 的這封信沒有送進去：對方視窗的確認框太久沒有人按，已經收掉了。收發室不會重送，要送請再寄一次。"),
            _ => format!("你寄給 {shown} 的這封信可能卡在對方視窗的確認框，對方還沒看到。需要有人在那台電腦上按確認；收發室不會重送。"),
        };
        self.send_back(&f.origin, &text, None, Some(false)).await;
    }
}

impl Forwarded {
    /// 夥伴代號換號：群組通知的冷卻照代號算，轉交紀錄上的收件夥伴跟著換
    pub(super) fn rekey(&mut self, from: &PartnerId, to: &PartnerId) {
        if self.to.as_ref() == Some(from) {
            self.to = Some(to.clone());
        }
    }

    /// 測試用：一筆轉交紀錄，收件夥伴是 `to`
    #[cfg(test)]
    pub(super) fn probe(to: &PartnerId) -> Forwarded {
        Forwarded { target: "T-乙".into(), to: Some(to.clone()), raw_target: "T-乙".into(), origin: Origin { id: "m1".into(), from_node: "W".into(), from_agent: "W-政策".into() }, room: None, is_notice: false, at: 0 }
    }

    /// 測試用：收件夥伴是不是 `id`
    #[cfg(test)]
    pub(super) fn is_to(&self, id: &PartnerId) -> bool {
        self.to.as_ref() == Some(id)
    }
}
