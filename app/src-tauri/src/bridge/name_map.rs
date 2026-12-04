//! ASN 用的名字（effective）↔ 視窗現名（raw）的對照表（#2498 PR-3b-1）。
//!
//! 它是「名字的一個存放處」（副本）：正本是 Claude 的 sessions 檔，這份只由橋每輪重掃之後經
//! `Core::replace_name_map` 整份換掉，別處不寫。查不到一律原樣回傳，不猜。
//! 名單顯示開關（[`super::name_gate::display_effective`]）關著時，表一定是空的，所有查詢原樣回傳（行為與以前相同）。
//! 只存兩個名字不同的視窗；名字相同的不用存。
use super::name_gate::{effective, is_compliant, same_name};
use super::roster::Window;

/// 對照表只有一份：`Core`、`PartnerOps`、`Manager`（本機視窗清單）拿同一個把手讀；寫入只在 `core/names.rs` 的 `replace_name_map`，
/// 由型別保證（對外只有 `read`，`write` 只開放給 `bridge::core`，見 `core/shared_names.rs`）（#2498 H4a）
pub use super::core::SharedNames;

/// 本機視窗清單的快照超過這麼久沒換新，`local_windows` 就退回直接讀 sessions 檔（#2498 H4c）。
/// 橋的監看每秒換一次，5 秒是留給主迴圈偶爾被網路呼叫占住的餘裕
pub const SNAPSHOT_FRESH_MS: u64 = 5_000;

/// 橋這一輪算好的本機視窗清單（視窗現名，沒換成 ASN 用的名字）和算好的時間。
/// 和對照表出自同一次讀檔，放在同一把鎖、同一個世代號底下一次換上，所以兩者一定是同一輪（#2498 H4c）
#[derive(Clone, Debug, PartialEq)]
struct Snapshot {
    windows: Vec<Window>,
    at_ms: u64,
}
impl Eq for Snapshot {}

/// 讀快照的結果：沒有（開關關著、橋沒在跑、剛換橋、這輪讀不到）／過期／新鮮（已換成 ASN 用的名字的畫面內容）
#[derive(Clone, Debug, PartialEq)]
pub enum SnapshotState {
    Absent,
    Stale,
    Fresh(serde_json::Value),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NameMap {
    /// (ASN 用的名字, 視窗現名)；兩者一定不同
    pairs: Vec<(String, String)>,
    /// 橋這一輪的本機視窗清單快照；名單顯示開關關著時永遠是 None
    snapshot: Option<Snapshot>,
}

impl NameMap {
    /// 整份換成這一輪算出的對照與快照（唯一的寫入口，只給 `Core::replace_name_map` 用）。`snapshot`＝(視窗清單, 算好的時間)
    pub(super) fn replace_with(&mut self, pairs: Vec<(String, String)>, snapshot: Option<(Vec<Window>, u64)>) {
        self.pairs = pairs;
        self.snapshot = snapshot.map(|(windows, at_ms)| Snapshot { windows, at_ms });
    }

    /// 只換對照、不帶快照（快照清成 None）：清空（`SharedNames::invalidate`）與測試用
    pub(super) fn replace(&mut self, pairs: Vec<(String, String)>) {
        self.replace_with(pairs, None);
    }

    /// 目前的對照內容（換橋時要原樣留著、只清快照用）
    pub(super) fn pairs(&self) -> Vec<(String, String)> {
        self.pairs.clone()
    }

    /// 現在的快照狀態；新鮮就直接用同一把鎖裡的對照表換成畫面內容，不會讀到跟快照不同輪的對照
    pub fn snapshot_view(&self, now_ms: u64) -> SnapshotState {
        match &self.snapshot {
            None => SnapshotState::Absent,
            Some(s) if now_ms.saturating_sub(s.at_ms) > SNAPSHOT_FRESH_MS => SnapshotState::Stale,
            Some(s) => SnapshotState::Fresh(local_view(&s.windows, self)),
        }
    }

    /// 送進視窗用的名字：`name` 是某個視窗在 ASN 裡的名字就回它的現名，否則原樣
    pub fn raw_of(&self, name: &str) -> String {
        self.pairs.iter().find(|(e, _)| same_name(e, name)).map_or_else(|| name.to_string(), |(_, r)| r.clone())
    }

    /// worker／CLI 回報的視窗現名換回 ASN 用的名字，否則原樣
    pub fn effective_of_raw(&self, raw: &str) -> String {
        self.pairs.iter().find(|(_, r)| same_name(r, raw)).map_or_else(|| raw.to_string(), |(e, _)| e.clone())
    }

    /// 手機（或任何入口）給的名字 `name`，指的是不是現名為 `raw` 的這個視窗：現名對上，或它在 ASN 裡的名字對上都算。
    /// 遠端操作找目標、撞名檢查都問這一個（3b-3），不要各處自己比
    pub fn window_is(&self, raw: &str, name: &str) -> bool {
        same_name(raw, name) || same_name(&self.effective_of_raw(raw), name)
    }

    /// 每個視窗的名字換成 ASN 用的名字（視窗現名 → 名單上的名字），其餘欄位不動；對照表是空的就原樣。
    /// 「清單裡每個視窗套一次 effective_of_raw」這條規則只有這一份：名單顯示、本機視窗清單、讀畫面監看、工作管理員都走它（#2498 H4a）
    pub fn effective_windows(&self, list: Vec<Window>) -> Vec<Window> {
        list.into_iter()
            .map(|mut w| {
                w.name = self.effective_of_raw(&w.name);
                w
            })
            .collect()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.pairs.is_empty()
    }

    /// 測試用：直接給（ASN 用的名字, 視窗現名）的對照
    #[cfg(test)]
    pub fn for_test(pairs: &[(&str, &str)]) -> NameMap {
        NameMap { pairs: pairs.iter().map(|(e, r)| (e.to_string(), r.to_string())).collect(), snapshot: None }
    }
}

/// 「本機視窗清單」（`local_windows` 命令）回給畫面的內容：每一筆的名字換成 ASN 用的名字（名單上的名字，前端拿它去比對）。
/// 畫面只認一個鍵；對照表是空的（名單顯示開關關著）時名字原樣，行為與以前相同（#2498 H4a）
pub fn local_view(list: &[Window], map: &NameMap) -> serde_json::Value {
    serde_json::Value::Array(map.effective_windows(list.to_vec()).iter().map(|w| serde_json::json!({ "name": w.name, "status": w.status, "detail": w.detail, "context_pct": w.context_pct, "elevated": w.elevated })).collect())
}

/// 本機視窗清單這次的來源剛換了（只在換的那一刻回報一次，呼叫端記一行 log）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FallbackNote {
    /// 快照超過 [`SNAPSHOT_FRESH_MS`] 沒換新，開始改回直接讀
    Started,
    /// 快照恢復新鮮，改回讀快照
    Recovered,
}

/// `local_windows` 命令的本體（#2498 H4c）：有新鮮快照就回快照；沒有或過期就 `direct` 直接讀 sessions 檔再查共用對照表。
/// 直接讀橋的監看之前，改名那一瞬間會讀到新現名、查到舊對照表，名單上的那位會被前端當成剛關掉。
/// 第一個回傳值 None＝直接讀也讀不到
pub fn local_windows_with(names: &SharedNames, now_ms: u64, direct: impl FnOnce() -> Option<Vec<Window>>) -> (Option<serde_json::Value>, Option<FallbackNote>) {
    // 讀鎖只在這一行裡持有：直接讀檔不能占著鎖
    let state = read_names(names).snapshot_view(now_ms);
    let note = match state {
        SnapshotState::Fresh(view) => return (Some(view), names.mark_fallback(false).then_some(FallbackNote::Recovered)),
        SnapshotState::Stale => names.mark_fallback(true).then_some(FallbackNote::Started),
        // 沒有快照不是過期（開關關著、橋沒在跑）：不記
        SnapshotState::Absent => None,
    };
    let view = direct().map(|list| local_view(&list, &read_names(names)));
    (view, note)
}

/// 前端命令入口的名字換算（#2498 H4b）：畫面傳來的是 ASN 用的名字，要拿去比 sessions 檔的現名之前，
/// 在入口經這一支換成現名（對照表沒有它、或開關關著時對照表是空的，原樣回傳）。**只在入口換一次**，下游不再換、不另寫。
/// 下游比的是終端標題（記的是 ASN 用的名字）或後台名單名字的命令不要呼叫它
pub fn raw_name(n: &SharedNames, name: &str) -> String {
    read_names(n).raw_of(name)
}

/// 讀共用對照表（鎖壞了照樣讀：對照表只是名字的副本，寧可讀到舊的也不要讓畫面讀不到）
pub fn read_names(n: &SharedNames) -> std::sync::RwLockReadGuard<'_, NameMap> {
    n.read()
}

/// 這一輪的 Claude 視窗 → 對照表內容。`last_good` 問「這個視窗最後一個合規名」。
/// - 開關關著：回空表
/// - 現名＝ASN 用的名字：不放
/// - 兩個以上視窗算出同一個名字（含別的視窗現名剛好等於它）：這些視窗都不對映，維持照現名（撞名由既有的重名守門處理）
pub fn pairs_for(windows: &[Window], last_good: impl Fn(&Window) -> Option<String>, display_effective: bool) -> Vec<(String, String)> {
    if !display_effective {
        return Vec::new();
    }
    let names: Vec<String> = windows
        .iter()
        .map(|w| {
            let good = if is_compliant(&w.name) { None } else { last_good(w) };
            effective(&w.name, good.as_deref()).name
        })
        .collect();
    let mut out = Vec::new();
    for (i, w) in windows.iter().enumerate() {
        if same_name(&names[i], &w.name) {
            continue;
        }
        let clash = names.iter().enumerate().any(|(j, n)| j != i && same_name(n, &names[i]));
        if !clash {
            out.push((names[i].clone(), w.name.clone()));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(name: &str, pid: u32) -> Window {
        Window::claude(name, None, "", pid, 0, None)
    }

    #[test]
    fn 開關關著_表是空的_查詢原樣回傳() {
        let ws = [win("my partner", 1)];
        let pairs = pairs_for(&ws, |_| Some("T-甲".into()), false);
        assert!(pairs.is_empty());
        let mut m = NameMap::default();
        m.replace(pairs);
        assert_eq!(m.raw_of("T-甲"), "T-甲");
        assert_eq!(m.effective_of_raw("my partner"), "my partner");
    }

    #[test]
    fn 開關開著_不合規沿用舊名_來回對得上() {
        let ws = [win("my partner", 1), win("T-乙", 2)];
        let mut m = NameMap::default();
        m.replace(pairs_for(&ws, |w| (w.pid == 1).then(|| "T-甲".to_string()), true));
        assert_eq!(m.raw_of("T-甲"), "my partner");
        assert_eq!(m.effective_of_raw("my partner"), "T-甲");
        assert_eq!(m.raw_of("T-乙"), "T-乙", "合規的不對映");
        assert_eq!(m.raw_of("不認得"), "不認得");
    }

    #[test]
    fn h4c_快照過期門檻_剛好5秒仍算新鮮_多1毫秒就過期() {
        let mut m = NameMap::default();
        m.replace_with(Vec::new(), Some((vec![win("T-甲", 1)], 1_000)));
        assert_eq!(SNAPSHOT_FRESH_MS, 5_000);
        assert!(matches!(m.snapshot_view(6_000), SnapshotState::Fresh(_)), "剛好 5 秒");
        assert_eq!(m.snapshot_view(6_001), SnapshotState::Stale, "5 秒多 1 毫秒");
    }

    #[test]
    fn 沒有舊名可沿用_照現名_不放進表() {
        let ws = [win("my partner", 1)];
        assert!(pairs_for(&ws, |_| None, true).is_empty());
    }

    #[test]
    fn 兩個視窗對到同一個名字_都不對映() {
        let ws = [win("my partner", 1), win("other one", 2)];
        assert!(pairs_for(&ws, |_| Some("T-甲".into()), true).is_empty());
        // 一個視窗的舊名剛好是另一個視窗的現名
        let ws = [win("my partner", 1), win("T-甲", 2)];
        assert!(pairs_for(&ws, |w| (w.pid == 1).then(|| "T-甲".to_string()), true).is_empty());
    }

    #[test]
    fn 遠端操作問的是哪個視窗_現名或_asn_用的名字任一對上_空表只比現名() {
        let mut m = NameMap::default();
        assert!(m.window_is("my partner", "my partner") && !m.window_is("my partner", "T-甲"));
        m.replace(vec![("T-甲".into(), "my partner".into())]);
        assert!(m.window_is("my partner", "T-甲") && m.window_is("my partner", "my partner"));
        assert!(m.window_is("my partner", "my\u{3000}partner"), "同名判斷與別處一致");
        assert!(!m.window_is("T-乙", "T-甲") && !m.window_is("other", "T-甲"));
    }

    #[test]
    fn 全形空格與半形空格視為同一個名字() {
        let mut m = NameMap::default();
        m.replace(vec![("T-甲".into(), "my partner".into())]);
        assert_eq!(m.effective_of_raw("my\u{3000}partner"), "T-甲");
        let mut m2 = NameMap::default();
        m2.replace(vec![("T-甲".into(), "my\u{3000}partner".into())]);
        assert_eq!(m2.effective_of_raw("my partner"), "T-甲");
    }
}
