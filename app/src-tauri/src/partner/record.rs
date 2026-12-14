//! 一位夥伴的紀錄，和一個來源的一筆觀察。
use super::id::{DisplayName, PartnerId, SessionId, SourceName};

/// 引擎名：值一律照抄 `bridge::roster::Window` 的 `engine`（claude、codex、acp、agy……），不另取叫法
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Engine(pub String);

/// 一個程序：（程序編號, 建立時間）。建立時間取自 `heartbeat::process_started_ms`（作業系統記的程序建立時間），
/// 單位是 Unix 毫秒（Linux 只準到秒）；查不到建立時間就沒有這一項。只當認人的佐證
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ProcRef(pub u32, pub u64);

/// ASN 終端面板編號（`wezterm-terms.json` 裡的 id）：只在本機有意義，不能當身分
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TermId(pub String);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presence {
    Online,
    /// 卡在第一次確認畫面
    AwaitingConfirm,
    /// `last_seen`：最後看到的時間（毫秒）
    Offline { last_seen: u64 },
}

/// 目錄給出去的一位夥伴（某一刻的複本）
#[derive(Clone)]
pub struct Partner {
    pub id: PartnerId,
    pub display: DisplayName,
    pub engine: Engine,
    pub presence: Presence,
    pub session: Option<SessionId>,
    pub process: Option<ProcRef>,
    pub terminal: Option<TermId>,
}

/// 一個來源讀到的一個視窗（目錄寫入口 `ingest` 的輸入，收發橋每輪從名單產生）
#[derive(Clone)]
pub struct Observation {
    /// 來源給的現名原文：只交給目錄做顯示名與現名，不拿來當鍵或比對
    pub name: SourceName,
    pub engine: Engine,
    pub presence: Presence,
    pub session: Option<SessionId>,
    pub process: Option<ProcRef>,
    pub terminal: Option<TermId>,
    /// 引擎自己的穩定鍵（代號綁定順序第 4 步）：acp 工作者設定裡的 `worker_id`；沒有就是 None
    pub worker_id: Option<String>,
}

impl Observation {
    /// 有沒有任何一把下一輪還認得出同一位的鍵；一把都沒有的，每輪都會拿到新代號。
    /// 這裡只看有沒有填；格式不合的鍵目錄當沒有，所以要判斷「下一輪會不會換號」請用 `bind::has_usable_key`
    pub fn has_key(&self) -> bool {
        self.session.is_some() || self.process.is_some() || self.terminal.is_some() || self.worker_id.is_some()
    }
}
