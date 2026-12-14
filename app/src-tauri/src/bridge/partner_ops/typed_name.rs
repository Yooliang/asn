//! PartnerOps：名字入口的撞名檢查。
//!
//! 使用者打字給的新名字（改名、接手、喚醒 pi）有沒有已經被這台電腦上的別人用掉，只能拿「打字的字」去比活著的視窗現名，
//! 所以這裡刻意用名字比，而且全部收在 `typed_name_in_use` 這一個函式：各動作要看的範圍不同，用 `NameScope` 選。
//! 其餘遠端操作一律照夥伴代號找人（`find_target`、`partner_windows`），不經這裡。
use super::*;

/// 撞名檢查要看哪些地方（各動作原本各寫一份、範圍不同，這裡照舊分開，行為不變）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum NameScope {
    /// 只看活著的 Claude 視窗（只看程序活著，不看 kind／session_live）；`except_pid` 那一扇不算（改名時目標自己不能擋住自己）
    Claude { except_pid: Option<u32> },
    /// Claude 視窗、pi 視窗、內建通道工作者；`awaiting`＝等本人按確認、還沒有 sessions 檔的夥伴視窗也占著名字（#1636）。
    /// pi 改名不算等確認的，開新的（接手、喚醒 pi）要算
    Windows { awaiting: bool },
    /// 內建通道工作者改名：不分大小寫；Claude 視窗、pi 視窗、收發室與 ASN 自己的視窗名、等確認的夥伴也算
    AcpRename,
}

impl PartnerOps {
    /// 兩邊都是 sessions 檔裡的現名（一邊是我們自己放進命令列的名字）：要的是逐字相同。
    /// 不用 `window_called`：它把全形、半形空格視為同名，拿來認「這是不是我剛開的那一扇」會誤把兩個不同的名字當成同一個
    pub(super) fn same_raw_name(shown: &str, ours: &str) -> bool {
        shown == ours
    }

    /// 打字入口：`typed` 這個名字在 `scope` 範圍內現在有沒有人用
    pub(super) fn typed_name_in_use(&self, typed: &str, scope: NameScope) -> bool {
        match scope {
            NameScope::Claude { except_pid } => self.live_claude_where(except_pid, |shown| Self::window_called(shown, typed)),
            NameScope::Windows { awaiting } => {
                let os = self.env.os();
                let pi = super::engines::pi_control::window_session_id(&self.env.pi_home(), typed, self.env.now_ms(), |p| os.alive(p)).is_some();
                self.live_claude_where(None, |shown| Self::window_called(shown, typed))
                    || pi
                    || self.acp_admin().is_some_and(|a| a.name_in_use(typed))
                    || (awaiting && crate::launch::awaiting::real_holds_name(typed, false))
            }
            NameScope::AcpRename => {
                let os = self.env.os();
                let same = |n: &str| n.eq_ignore_ascii_case(typed);
                // 不分大小寫那一路照舊，另外加上「同一個名字」的判斷
                let claude = self.live_claude_where(None, |shown| same(shown) || Self::window_called(shown, typed));
                let pi_dir = super::engines::pi::windows_dir(&self.env.pi_home());
                let pi = super::engines::pi::read_windows(&pi_dir, self.env.now_ms(), |p| os.alive(p)).iter().any(|w| same(&w.name));
                // 等本人按確認的夥伴視窗（還沒有 sessions 檔）也占著名字（#1636）
                claude || pi || (self.protect)(typed, 0) || crate::notice_name::is_reserved_name(typed) || crate::launch::awaiting::real_holds_name(typed, true)
            }
        }
    }

    /// 這扇視窗之外，還有沒有別的活著的互動式 Claude 視窗現名和它相同。
    /// 換班送交接請求（`env.tell`）目前照視窗名寄信，同名時送不準，換班入口先靠它擋下（見 `HANDOVER_SAME_NAME`）；
    /// 查子代理件數已改照程序編號（`running_agents`），不再受同名影響
    pub(super) fn shares_name_with_other(&self, t: &switch::Target) -> bool {
        !self.live_windows(|w| w.pid != t.pid && Self::window_called(&w.raw, &t.name)).is_empty()
    }

    /// sessions 檔裡現名符合 `hit`、程序還活著的 Claude 視窗有沒有（只看程序活著，與舊的撞名檢查一致）。`except_pid` 那一扇不算
    fn live_claude_where(&self, except_pid: Option<u32>, hit: impl Fn(&str) -> bool) -> bool {
        let os = self.env.os();
        console::read_sessions(&self.dirs.sessions).iter().any(|s| {
            let pid = s.get("pid").and_then(Value::as_u64);
            s.get("name").and_then(Value::as_str).is_some_and(&hit) && pid.is_some_and(|p| p != 0 && except_pid.is_none_or(|e| u64::from(e) != p) && os.alive(p as u32))
        })
    }
}
