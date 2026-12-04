//! 上下文用量讀數（#2705）：這一份讀數能不能信、這一輪該不該叫夥伴交接（純邏輯，不碰檔案）。
//!
//! 讀數來自外掛狀態檔的 `context.percent`。壓縮剛發生後，狀態檔裡還是壓縮前的舊值（例如 92），要等外掛下一次真的重讀用量才會變；
//! 而且外掛的心跳只換 `at`、內容照舊（plugins/claude-mod/hooks/status.ts 的 heartbeat），所以「檔案比壓縮新」不代表「用量是新量的」。
//! 舊讀數若直接拿來比 90，新的一輪一開始就會誤觸發。所以兩層都要過：
//! 1. 時間：狀態檔的寫入時間 `at` 必須比最近一筆壓縮標記晚；
//! 2. 數值：換輪之後，讀數要先「低於 90」或「和上一輪最後看到的值不同」才算新；符合之前，這一輪先不叫（等新讀數）。
//! 重開 ASN 後沒有「上一輪最後看到的值」可比，只剩第 1 層。
use super::{round_of, Ctx, CONTEXT_CALL_PCT};

/// 這一輪的用量讀數
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gauge {
    /// 根本沒有讀數（沒有狀態檔、過期、已結束、沒有用量欄位）：退回「壓縮完才叫」
    Missing,
    /// 有讀數但還是壓縮前的舊值：這一輪先不叫，等新讀數
    Stale,
    /// 可以信的讀數（%）
    Pct(u8),
}

/// 一個視窗「這一輪看過什麼」；記在記憶體，不存硬碟
#[derive(Clone, Debug, Default)]
pub struct Seen {
    round: Option<u32>,
    /// 這一輪最後看到的讀數
    last: Option<u8>,
    /// 上一輪最後看到的讀數（換輪時從 `last` 帶過來）：壓縮前的舊值就長這樣
    carry: Option<u8>,
    /// 這一輪已經看過新的讀數了
    fresh: bool,
}

impl Seen {
    /// 看這一輪的讀數。`last_compact_ms`＝最近一筆壓縮標記的時間（沒壓縮過是 0）
    pub fn read(&mut self, round: u32, ctx: Option<Ctx>, last_compact_ms: u64) -> Gauge {
        let Some(c) = ctx else { return Gauge::Missing };
        if self.round != Some(round) {
            self.carry = self.round.and(self.last);
            self.fresh = false;
            self.round = Some(round);
        }
        self.last = Some(c.pct);
        if c.at <= last_compact_ms {
            return Gauge::Stale;
        }
        if c.pct < CONTEXT_CALL_PCT || self.carry != Some(c.pct) {
            self.fresh = true;
        }
        if self.fresh { Gauge::Pct(c.pct) } else { Gauge::Stale }
    }
}

/// 這一輪該不該叫（純判斷）。`count`＝已壓縮次數，輪數＝count＋1。
/// 有可信讀數：輪數 ≥ N 而且用量 ≥ 90 就叫（第 N 輪到 90% 就叫，在第 N 次壓縮之前，細節還在）；
/// 讀數太舊：不叫；根本沒有讀數：退回壓縮完才叫（已壓縮次數 ≥ N）
pub fn call_ready(g: Gauge, count: u32, n: u32) -> bool {
    match g {
        Gauge::Pct(p) => round_of(count) >= n && p >= CONTEXT_CALL_PCT,
        Gauge::Missing => count >= n,
        Gauge::Stale => false,
    }
}
