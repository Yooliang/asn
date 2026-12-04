//! 「正在開」登記：同一位夥伴的視窗剛被某一條路開起來、還沒上線（session 檔還沒寫出來）的這段空檔，
//! 其他路不能再開第二個。重開機後的自動接回、終端服務中斷的接回、本人手動喚醒或開新夥伴，
//! 開視窗前都要先來登記，登記不成（有人剛登記過）就不開。
//!
//! 鍵（名字根治 S3）：有對話編號用「對話編號」；再加「這是誰」（見 [`Opener`]）——認得的夥伴用夥伴代號，
//! 使用者開新夥伴時手填的名字（還沒有代號、也沒有對話編號）只好用名字。兩個鍵只要有一個已登記就算有人在開。
//! 同名的兩位夥伴（不同代號、不同對話編號）彼此不擋：同名撞名由開窗前的撞名檢查負責，不是這裡。
//! 時限：登記後 120 秒內有效，過了自動失效（視窗開不起來、也沒人解除時不會永遠擋著）。
//! 解除：開視窗失敗、或開了卻一直沒上線（接回判定「沒看到上線」）時要馬上解除，不然本人之後手動喚醒會被擋。
//! 登記的鎖只在登記與解除的瞬間持有，不跨任何等待，也不在持有時呼叫別的會拿同一把鎖的函式。
use crate::partner::id::PartnerId;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// 登記有效多久（毫秒）
pub(crate) const HOLD_MS: u64 = 120_000;
/// 登記不成時的說明（接回流程看到這句就當成「別條路已經在開」，不算失敗）
pub(crate) const BUSY: &str = "這位夥伴的視窗正在開啟中";

/// 登記的對象：誰要被開。
/// 能拿到夥伴代號的路一律用 [`Opener::Partner`]；只有手填名字的路（開新夥伴、尚未改成傳代號的呼叫端）傳 `&str`，
/// 會被當成 [`Opener::Typed`]（只比名字，是這條路僅剩的鍵）
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Opener {
    /// 認得的夥伴：照夥伴代號
    Partner(PartnerId),
    /// 使用者開新夥伴時手填的名字：這時還沒有代號、也沒有對話編號，沒有別的東西可比
    Typed(String),
    /// 沒有代號可用（舊存檔的列）：只靠對話編號擋，不再多登記一個鍵
    SessionOnly,
}

impl Opener {
    /// 有代號就用代號，沒有就只靠對話編號
    pub(crate) fn of(id: Option<&PartnerId>) -> Opener {
        id.map_or(Opener::SessionOnly, |p| Opener::Partner(p.clone()))
    }
}

impl From<&str> for Opener {
    fn from(typed: &str) -> Opener {
        Opener::Typed(typed.to_string())
    }
}

impl From<&String> for Opener {
    fn from(typed: &String) -> Opener {
        Opener::Typed(typed.clone())
    }
}

impl From<&PartnerId> for Opener {
    fn from(id: &PartnerId) -> Opener {
        Opener::Partner(id.clone())
    }
}

/// 登記表裡的鍵（對話編號、夥伴代號、手填名字三種各自獨立，不會互相撞到）
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Key {
    Session(String),
    Partner(PartnerId),
    Typed(String),
}

#[derive(Debug, Default)]
pub(crate) struct Opening {
    held: HashMap<Key, u64>,
}

fn keys(session: &str, who: &Opener) -> Vec<Key> {
    let mut v = Vec::new();
    if !session.is_empty() {
        v.push(Key::Session(session.to_string()));
    }
    match who {
        Opener::Partner(id) => v.push(Key::Partner(id.clone())),
        Opener::Typed(typed) if !typed.is_empty() => v.push(Key::Typed(typed.clone())),
        Opener::Typed(_) | Opener::SessionOnly => {}
    }
    v
}

impl Opening {
    /// 登記要開這一位。有人剛登記過（120 秒內、對話編號或「這是誰」任一相同）回 false，什麼都不記；成功回 true。
    /// 對話編號與對象都是空的：沒有東西可以登記，不擋
    pub(crate) fn claim(&mut self, session: &str, who: impl Into<Opener>, now: u64) -> bool {
        self.held.retain(|_, at| now.saturating_sub(*at) < HOLD_MS);
        let ks = keys(session, &who.into());
        if ks.iter().any(|k| self.held.contains_key(k)) {
            return false;
        }
        for k in ks {
            self.held.insert(k, now);
        }
        true
    }

    /// 解除登記（開失敗、沒看到上線）
    pub(crate) fn release(&mut self, session: &str, who: impl Into<Opener>) {
        for k in keys(session, &who.into()) {
            self.held.remove(&k);
        }
    }
}

fn global() -> &'static Mutex<Opening> {
    static G: OnceLock<Mutex<Opening>> = OnceLock::new();
    G.get_or_init(|| Mutex::new(Opening::default()))
}

use crate::heartbeat::now_ms;

/// 全程序共用的登記（現在時間取系統時鐘）
pub(crate) fn claim(session: &str, who: impl Into<Opener>) -> bool {
    global().lock().unwrap_or_else(|e| e.into_inner()).claim(session, who, now_ms())
}

pub(crate) fn release(session: &str, who: impl Into<Opener>) {
    global().lock().unwrap_or_else(|e| e.into_inner()).release(session, who);
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: u64 = 1_000_000;

    fn pid(tag: &str) -> PartnerId {
        crate::bridge::known::test_id(tag)
    }
    const P_A: &str = "代號甲";
    const P_B: &str = "代號乙";

    #[test]
    fn guard_1352_同一段對話或同一個名字_一百二十秒內不能再登記() {
        let mut o = Opening::default();
        assert!(o.claim("sid-1", "甲", T0));
        assert!(!o.claim("sid-1", "別名", T0 + 1_000), "同一段對話");
        assert!(!o.claim("", "甲", T0 + 1_000), "沒有對話編號的路，用名字擋");
        assert!(!o.claim("sid-2", "甲", T0 + 1_000), "同名");
        assert!(o.claim("sid-3", "乙", T0 + 1_000), "不相干的夥伴不受影響");
    }

    #[test]
    fn guard_1352_超過時限自動失效_剛好到時限就算過期() {
        let mut o = Opening::default();
        assert!(o.claim("sid-1", "甲", T0));
        assert!(!o.claim("sid-1", "甲", T0 + HOLD_MS - 1));
        assert!(o.claim("sid-1", "甲", T0 + HOLD_MS), "滿 120 秒就不擋");
    }

    #[test]
    fn guard_1352_解除後馬上能再登記_只解除自己那兩個鍵() {
        let mut o = Opening::default();
        assert!(o.claim("sid-1", "甲", T0));
        assert!(o.claim("sid-2", "乙", T0));
        o.release("sid-1", "甲");
        assert!(o.claim("sid-1", "甲", T0 + 1), "開失敗解除之後，本人手動喚醒不會被擋");
        assert!(!o.claim("sid-2", "乙", T0 + 1), "別人的登記還在");
    }

    #[test]
    fn 登記不成不會留下半套鍵() {
        let mut o = Opening::default();
        assert!(o.claim("", "甲", T0));
        assert!(!o.claim("sid-9", "甲", T0 + 1), "名字撞了");
        assert!(o.claim("sid-9", "丙", T0 + 2), "剛剛失敗的那次沒有把 sid-9 記下來");
    }

    #[test]
    fn 兩個都是空的_不登記也不擋() {
        let mut o = Opening::default();
        assert!(o.claim("", "", T0));
        assert!(o.claim("", "", T0));
        assert!(o.claim("", Opener::SessionOnly, T0), "沒有對話編號也沒有對象：不擋");
        assert!(o.claim("", Opener::SessionOnly, T0));
    }

    #[test]
    fn 全程序共用的登記_登記與解除() {
        // 用只有這個測試會碰的名字，不干擾別的測試
        assert!(claim("opening-test-sid", "opening-test-名字"));
        assert!(!claim("opening-test-sid", "opening-test-名字"));
        release("opening-test-sid", "opening-test-名字");
        assert!(claim("opening-test-sid", "opening-test-名字"));
        release("opening-test-sid", "opening-test-名字");
    }

    /// 名字根治 S3：認得的夥伴照代號擋，同名但不同代號的兩位互不影響（舊寫法用名字當鍵，後一位會被誤擋）
    #[test]
    fn 同名的兩位夥伴各自登記_互不擋() {
        let mut o = Opening::default();
        assert!(o.claim("sid-1", &pid(P_A), T0));
        assert!(o.claim("sid-2", &pid(P_B), T0 + 1), "代號不同、對話編號不同：就算顯示的名字一樣也各自登記");
        assert!(!o.claim("sid-1", &pid(P_A), T0 + 2), "同一位再登記要擋");
        assert!(!o.claim("sid-9", &pid(P_A), T0 + 2), "同一位換了對話編號也要擋（同一位只能有一個視窗在開）");
        assert!(!o.claim("sid-1", &pid(P_B), T0 + 2), "同一段對話被別的代號登記也要擋");
    }

    #[test]
    fn 代號與手填名字是不同的鍵_字面一樣也不互撞() {
        let mut o = Opening::default();
        assert!(o.claim("", "甲", T0), "手填名字");
        assert!(o.claim("", &pid(P_A), T0 + 1), "認得的夥伴不因為手填了同一串字被擋");
        o.release("", &pid(P_A));
        assert!(!o.claim("", "甲", T0 + 2), "解除代號那一把不動手填名字那一把");
    }

    #[test]
    fn 沒有代號的舊列只靠對話編號擋() {
        let mut o = Opening::default();
        assert!(o.claim("sid-1", Opener::SessionOnly, T0));
        assert!(!o.claim("sid-1", Opener::SessionOnly, T0 + 1));
        assert!(o.claim("sid-2", Opener::SessionOnly, T0 + 1));
        o.release("sid-1", Opener::SessionOnly);
        assert!(o.claim("sid-1", Opener::SessionOnly, T0 + 2));
        assert_eq!(Opener::of(None), Opener::SessionOnly);
        assert_eq!(Opener::of(Some(&pid(P_A))), Opener::Partner(pid(P_A)));
    }
}
