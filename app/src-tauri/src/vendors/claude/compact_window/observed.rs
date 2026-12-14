//! 觀測校準（#2835 B）：這個視窗實際壓縮的點，比 ASN 算的壓縮窗小時，分母改用它自己的窗。
//!
//! 什麼時候會小：使用者在視窗裡用 `/autocompact` 縮小了、或使用者自己開的視窗環境變數有設而 ASN 在 Windows 讀不到別的程序的環境。
//! 這時 ASN 的百分比永遠到不了叫點，又回到「永遠不叫」的老毛病。
//!
//! 做法：視窗每自動壓縮一次，對話檔的壓縮標記就有 `compactMetadata.preTokens`＝當時的實際壓縮點（巡檢本來就在掃那些標記，
//! 見 `bridge::compact::Progress`）。這個視窗的壓縮窗取 `min(ASN 的窗, 最近一次自動壓縮的 preTokens ＋ 緩衝)`。
//! 百分比、紅色橫幅、叫點仍是同一套常數（÷ 窗、80%），只是分母換成這個視窗自己的窗，所以「橫幅變紅＝ASN 會叫」不破。
//!
//! 取最近一次自動、不取最大也不收手動：手動 `/compact` 常在用量很低時下，收進來會把窗拉低、之後一直誤叫；
//! 視窗被縮小後，舊的大值會讓分母卡在高處、永遠校不回來。
//! 沒有取樣（沒壓縮過、只有手動、舊版 Claude 的標記沒有這兩欄）就原樣用 ASN 的窗，行為與沒有校準時一樣。
//! `preTokens` ＋ 緩衝比 ASN 的窗大時不放大：舊視窗還在用大窗時，ASN 照自己的窗叫它交接，新視窗開出來就吃到設定檔。
use super::{window_for, MIN_WINDOW};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Claude 自動壓縮點比「壓縮窗」小的那一段（官方兩個例子：40 萬→約 36.7 萬、100 萬→約 96.7 萬，差約 3.3 萬）。
/// 這是由例子推的估計，不是官方公式；實測 109 次自動壓縮，壓縮前 token 數在 40 萬窗的 89.8%～95.8%
pub const AUTO_COMPACT_BUFFER: u64 = 33_000;

/// 一個視窗的取樣超過這麼久沒被巡檢更新（視窗已經關了）就丟掉。活著的視窗每一輪巡檢（30 秒）都會更新，用不到這個
pub(super) const KEEP: Duration = Duration::from_secs(10 * 60);

/// 這個視窗的壓縮窗：ASN 的窗與「最近一次自動壓縮的壓縮前 token 數 ＋ 緩衝」取小的；沒有取樣就是 ASN 的窗（純函式）。
/// 不低於官方下限（和 `parse_env` 同一個下限，免得壞資料把窗壓得很小）
pub fn calibrate(window: u64, observed: Option<u64>) -> u64 {
    match observed {
        Some(pre) => window.min(pre.saturating_add(AUTO_COMPACT_BUFFER).max(MIN_WINDOW)),
        None => window,
    }
}

pub(super) type Seen = HashMap<String, (u64, Instant)>;

/// 記下（或清掉）一個視窗最近一次自動壓縮的壓縮前 token 數；順便丟掉太久沒更新的別的視窗（純函式，時間由呼叫端給）
pub(super) fn record(map: &mut Seen, sid: &str, pre_auto: Option<u64>, now: Instant) {
    map.retain(|_, (_, at)| now.saturating_duration_since(*at) < KEEP);
    match pre_auto {
        Some(n) => {
            map.insert(sid.to_string(), (n, now));
        }
        None => {
            map.remove(sid);
        }
    }
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

/// 巡檢每一輪對每個視窗呼叫一次：`pre_auto` 是 `Progress` 讀到的最近一次自動壓縮的壓縮前 token 數，沒有就清掉舊的
pub fn observe(sid: &str, pre_auto: Option<u64>) {
    let mut g = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    record(g.get_or_insert_with(HashMap::new), sid, pre_auto, Instant::now());
}

fn observed(sid: &str) -> Option<u64> {
    SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(sid)).map(|(n, _)| *n)
}

/// 全程式問「這個視窗的壓縮窗」的唯一出口（名單與橫幅、巡檢叫交接、詳情都問這一個，不各算各的）。
/// `sid`＝對話編號；`model`＝這個視窗的模型（狀態檔的 model 欄），見 `window_for`
pub fn window_of(sid: &str, model: Option<&str>) -> u64 {
    calibrate(window_for(model), observed(sid))
}
