//! 對方視窗沒收下信（#773）：寄件端工具回成功，信其實還沒進去。CLI 串流只給收件人名字，沒有信件編號，
//! 所以用「收件人＋最近轉交」對回去，通知寫「可能」。只通知與記 log：不重送、不撤回 ack。
//! 對回：held／refused 對回最新一封還沒通知過的；denied 對回最早一封卡住中的（人按拒絕可能很久以後），released 只把它拿掉。
//! 本人那邊走 #784：確認框上的視窗 session 檔是 waiting／permission prompt，wait_notice_tick 會通知。
use super::*;

/// 扣住的通知通常一秒內就到；超過這麼久的轉交不對回去
const HELD_MATCH_WINDOW_MS: u64 = 300_000;
const RECENT_FORWARDS_MAX: usize = 50;
const HELD_OPEN_MAX: usize = 50;
/// 卡住中的信放這麼久：視窗關掉就等不到結果，不能留著對到之後的信
const HELD_OPEN_TTL_MS: u64 = 86_400_000;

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
    fn take_recent(&mut self, recipient: &str) -> Option<Forwarded> {
        let now = self.now;
        let i = self.recent_forwards.iter().rposition(|f| f.is_for(recipient) && now.saturating_sub(f.at) <= HELD_MATCH_WINDOW_MS)?;
        Some(self.recent_forwards.remove(i))
    }

    /// 最早一封卡住中的（不看時間窗）
    fn take_held(&mut self, recipient: &str) -> Option<Forwarded> {
        let i = self.held_open.iter().enumerate().filter(|(_, f)| f.is_for(recipient)).min_by_key(|(_, f)| f.at).map(|(i, _)| i)?;
        Some(self.held_open.remove(i))
    }

    pub(super) async fn on_delivery_problem(&mut self, kind: &str, recipient: &str) {
        let now = self.now;
        self.held_open.retain(|f| now.saturating_sub(f.at) <= HELD_OPEN_TTL_MS);
        // CLI 回報的收件人是視窗現名：用轉交時記下的現名對回那封信（#2498 3b-1）
        let hit = match kind {
            "released" => self.take_held(recipient),
            // 收發室重開過就沒有卡住中的紀錄，退回時間窗
            "denied" => match self.take_held(recipient) {
                Some(f) => Some(f),
                None => self.take_recent(recipient),
            },
            _ => self.take_recent(recipient),
        };
        let Some(f) = hit else {
            self.log.line(&format!("delivery {kind}: no matching mail"));
            return;
        };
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
        // 通知寫寄件人當初指定的那個名字（ASN 用的名字）；CLI 回報的是視窗現名，不能照抄
        let shown = f.target.trim_start_matches('@');
        let text = match kind {
            "denied" => format!("你寄給 {shown} 的這封信可能被對方視窗的使用者拒絕了，沒有送進去。收發室不會重送。"),
            "refused" => format!("你寄給 {shown} 的這封信可能沒送進去：對方視窗目前不接受其他視窗的信。收發室不會重送。"),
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
