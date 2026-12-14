//! 手機開新夥伴、編號已由後台預留（#2903）：新視窗出現的頭一輪可能只認得到程序或終端，帶著預留編號的對話編號晚一輪才讀得到。
//! 這段空檔目錄會當它是新夥伴、發暫時編號並登記待編號；要是這時就向後台要號，後台會多一位、預留的編號變空殼。
//! 做法：遠端開窗登記過、還沒在名單上出現的對話編號（`armed`）還在時，這一輪不向後台要號（待編號照舊登記、不上報）；
//! 對話編號一出現，認人第 1 步就把視窗認回預留的編號，暫時編號的列沒了、登記跟著清掉。不比名字，只看對話編號有沒有出現。
//! 等太久（[`HOLD_MS`]）還沒出現就放手（開窗失敗、視窗不帶對話編號），待編號的視窗照常要號。
use super::*;
use crate::partner::id::SessionId;

/// 最久暫緩多久（毫秒）：比遠端開窗等視窗出現的最長時間（3 分鐘）短一點
pub(super) const HOLD_MS: u64 = 120_000;
/// 同時最多記幾段
const ARMED_MAX: usize = 20;

impl Core {
    /// 取走遠端開窗新登記的對話編號，記下登記時間
    pub(super) fn arm_launches(&mut self, now: u64) {
        let Some(ops) = self.partner_ops.clone() else { return };
        let armed = &mut self.identity.claim.armed;
        armed.extend(ops.take_launch_armed().into_iter().map(|s| (s, now)));
        while armed.len() > ARMED_MAX {
            armed.remove(0);
        }
    }

    /// 這一輪的觀察讀完之後：對話編號出現了的、等太久的拿掉
    pub(super) fn update_hold(&mut self, seen: &[Observation], now: u64) {
        let shown: HashSet<&SessionId> = seen.iter().filter_map(|o| o.session.as_ref()).collect();
        self.identity.claim.armed.retain(|(s, at)| !shown.contains(s) && now.saturating_sub(*at) < HOLD_MS);
    }

    /// 還有開窗登記的對話編號在等視窗出現：這一輪不向後台要號
    pub(super) fn holding_claims(&self) -> bool {
        !self.identity.claim.armed.is_empty()
    }
}
