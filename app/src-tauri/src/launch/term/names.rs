//! 終端層找「這一位現在活著的 Claude 程序」：問收發橋的夥伴目錄（#2479）。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 這一位現在活著的 Claude 程序編號：目錄記的程序還在、建立時間也對得上才算。
    /// 橋沒在跑（沒有目錄）、目錄不認得這一位、程序已經不在或編號換了別的程式用＝`None`，不退回拿名字去找
    #[cfg_attr(not(feature = "gui"), allow(dead_code))]
    pub(crate) fn live_session_of(&self, id: &PartnerId) -> Option<u32> {
        self.directory()?.live_pid(id, &crate::heartbeat::process_started_ms)
    }

    #[cfg_attr(not(term_host), allow(dead_code))]
    pub(super) fn session_of_partner(&self, id: &PartnerId) -> Option<String> {
        let partner = self.directory()?.get(id)?;
        matches!(partner.presence, crate::partner::record::Presence::Online).then_some(())?;
        partner.session.map(|s| s.to_string())
    }
}
