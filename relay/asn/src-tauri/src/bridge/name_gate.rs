//! 「ASN 實際用哪個名字」的出口（#2498 PR-3a）。
//!
//! 夥伴視窗的名字（Claude 的 sessions 檔裡的 name）使用者可以隨便改：含空格、底線、超過 40 字都收。
//! ASN 自己（名單、各表、寄信、接回）只認 [`is_compliant`] 的名字；這個出口把「視窗現在的名字」（raw）
//! 換成「ASN 實際用的名字」（name），規則只留這一份：
//! - 合規 → 用 raw；
//! - 不合規、有最後一個合規的名字 → 沿用那個舊名，標成「名字待改」；
//! - 不合規、沒有舊名可沿用 → 還是照舊用 raw 對外（不讓使用者現在寄得到的視窗突然消失），標成「名字待改」。
//!
//! 3a 把規則（[`is_compliant`]）與最後合規名的來源接到「改名當下的通知」；3b-1 接上送達（`name_map.rs` 的對照表）與「同一個名字」的判斷（[`same_name`]）；
//! 名單顯示、內部各表改用 `name` 由 [`display_effective`] 決定（H4 已打開）；接回是 3c。
//! 純函式、不讀檔、不寫 log。
/// 為什麼「名字待改」
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pending {
    /// 名字合規，沒有待改
    None,
    /// 不合 ASN 的命名規則
    NotAsnRule,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Effective {
    /// ASN 實際用的名字
    pub name: String,
    /// 視窗現在真正的名字（只有「找實際視窗」與「送達」可以用）
    pub raw: String,
    pub pending: Pending,
    /// `name` 是沿用的舊名
    pub from_last_good: bool,
}

/// ASN 認得的名字規則：判斷夥伴名字合不合規，正式碼只准問這一個（本體留在 `launch/config.rs`，只有這裡呼叫它；
/// 守門：本檔測試 `守門_名字規則只有一個出口`）
pub fn is_compliant(name: &str) -> bool {
    crate::launch::config::valid_partner_name(name)
}

/// 名單顯示、各表與寄信用的名字，要不要改用 [`effective`] 給的名字（#2498 H4 打開：現在一律用 ASN 用的名字）。
/// 關著時 `name_map` 的對照表是空的：ASN 用的名字就是視窗現名；測試用 `set_show_effective(false)` 可以關回來對照
pub const fn display_effective() -> bool {
    true
}

/// 「同一個名字」只有這一份判斷：撞名判斷、送達比對、回報對回都用它，不要自己寫 `==`。
/// 目前只認已實測確認的一條：全形空格（U+3000）與半形空格視為相同；大小寫、前後空白、全形半形英數字等待實測結果再加，不要先猜
pub fn same_name(a: &str, b: &str) -> bool {
    fn canon(s: &str) -> std::borrow::Cow<'_, str> {
        if s.contains('\u{3000}') {
            std::borrow::Cow::Owned(s.replace('\u{3000}', " "))
        } else {
            std::borrow::Cow::Borrowed(s)
        }
    }
    canon(a) == canon(b)
}

/// 視窗現名 `raw` 與最後一個合規的名字 `last_good`（沒有就 None）→ ASN 實際用的名字
pub fn effective(raw: &str, last_good: Option<&str>) -> Effective {
    let make = |name: &str, pending, from_last_good| Effective { name: name.to_string(), raw: raw.to_string(), pending, from_last_good };
    if is_compliant(raw) {
        return make(raw, Pending::None, false);
    }
    match last_good.filter(|g| is_compliant(g)) {
        Some(g) => make(g, Pending::NotAsnRule, true),
        None => make(raw, Pending::NotAsnRule, false),
    }
}

/// 名單上傳前，這個視窗這一筆要不要先扣下不傳（#2544）。三個條件同時成立才扣：
/// ①現名超過後台名字上限（`roster::ROSTER_NAME_MAX`）；②沒有合規的舊名可用（[`effective`] 判成「待改」且不是沿用舊名）；
/// ③後台從沒認得這段對話（`backend_knew == Some(false)`）。
/// `backend_knew` 是 None（存檔讀不到、壞檔、沒有對話編號）就不猜，照傳；後台認得過的照傳，交給後台只丟那一筆（#2500），免得被當成離開。
/// 純函式，判斷只有這一份，名單上傳與通知都問它
pub fn withhold_from_roster(raw: &str, last_good: Option<&str>, backend_knew: Option<bool>) -> bool {
    if backend_knew != Some(false) || raw.chars().count() <= super::roster::ROSTER_NAME_MAX {
        return false;
    }
    let e = effective(raw, last_good);
    e.pending == Pending::NotAsnRule && !e.from_last_good
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 合規的名字照用_沒有待改() {
        let e = effective("T-甲", Some("舊名"));
        assert_eq!((e.name.as_str(), e.raw.as_str(), e.pending, e.from_last_good), ("T-甲", "T-甲", Pending::None, false));
    }

    #[test]
    fn 不合規_有最後合規名_沿用舊名_標待改() {
        let e = effective("my partner", Some("T-甲"));
        assert_eq!((e.name.as_str(), e.raw.as_str(), e.pending, e.from_last_good), ("T-甲", "my partner", Pending::NotAsnRule, true));
    }

    #[test]
    fn 不合規_沒有舊名_照舊用原名對外_標待改() {
        let e = effective("my partner", None);
        assert_eq!((e.name.as_str(), e.pending, e.from_last_good), ("my partner", Pending::NotAsnRule, false));
        // 舊名本身也不合規則：當沒有
        assert_eq!(effective("my partner", Some("also bad")).name, "my partner");
        // 70 字含空格、沒有舊名：一樣照舊用原名（不隱藏）
        let long = format!("my partner {}", "長".repeat(59));
        assert_eq!(effective(&long, None).name, long);
        assert_eq!(effective(&long, Some("T-甲")).name, "T-甲");
    }

    #[test]
    fn 同一個名字_全形空格與半形空格相同() {
        assert!(same_name("甲 乙", "甲\u{3000}乙"));
        assert!(same_name("甲\u{3000}乙", "甲 乙"));
        assert!(same_name("T-甲", "T-甲"));
        assert!(!same_name("T-甲", "T-乙"));
    }

    /// 目前的規則：只有全形／半形空格。其他差異等西川實測結果出來再加，這裡寫明「現在不相同」，加規則時要連這支一起改
    #[test]
    fn 同一個名字_其他差異目前不算相同_等實測() {
        assert!(!same_name("Abc", "abc"), "大小寫：未實測");
        assert!(!same_name("甲 ", "甲"), "結尾空白：未實測");
        assert!(!same_name(" 甲", "甲"), "前導空白：未實測");
        assert!(!same_name("ＡＢ", "AB"), "全形英數字：未實測");
    }

    #[test]
    fn _2544_名單上傳扣下一筆_三個條件缺一不扣() {
        let long = "長".repeat(61);
        assert!(withhold_from_roster(&long, None, Some(false)), "超長、沒舊名、後台從沒認得：扣");
        assert!(!withhold_from_roster(&long, None, Some(true)), "後台認得過：不扣");
        assert!(!withhold_from_roster(&long, None, None), "判斷不了（存檔壞、沒有對話編號）：不猜，不扣");
        assert!(!withhold_from_roster(&long, Some("T-甲"), Some(false)), "有合規舊名：不扣");
        assert!(withhold_from_roster(&long, Some("also bad"), Some(false)), "舊名本身不合規則：當沒有");
        assert!(!withhold_from_roster(&"長".repeat(60), None, Some(false)), "剛好 60 字：不超過");
        assert!(!withhold_from_roster(&"長".repeat(45), None, Some(false)), "不合規但沒超過上限：不扣");
        assert!(!withhold_from_roster("T-甲", None, Some(false)), "合規：不扣");
    }

    #[test]
    fn 名單顯示切換預設開著() {
        assert!(display_effective(), "#2498 H4：正式值是開著的；要關回去請改這裡並連同遷移一起評估");
    }

    #[test]
    fn 出口的規則就是入口的規則() {
        for n in ["T-甲", "-甲", "a b", "a_b", "", &"長".repeat(41), &"長".repeat(40)] {
            assert_eq!(is_compliant(n), crate::launch::config::valid_partner_name(n), "{n:?}");
        }
    }

    // ---- 守門（#2498 PR-3c-1）：名字規則只有一個出口 ----
    // 全 src 正式碼掃描（`settings::src_scan::prod_files`：去掉 #[cfg(test)] 項目與外部測試檔，並檢查掃到的檔數不會假綠），
    // 再去掉註解（註解裡寫到字樣不算）。「還沒收斂」的清單只准變少：實際比清單多紅、比清單少也紅（要同步改清單）。
    use std::collections::BTreeMap;

    fn prod_sources() -> Vec<(String, String)> {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        crate::settings::src_scan::prod_files(&root).into_iter().map(|(rel, prod)| (rel, crate::settings::src_scan::strip_comments(&prod))).collect()
    }

    /// 每個檔裡 `pats` 任一字樣出現的總次數（0 次的檔不列）
    fn counts(pats: &[&str]) -> BTreeMap<String, usize> {
        let mut out = BTreeMap::new();
        for (rel, prod) in prod_sources() {
            let n: usize = pats.iter().map(|p| prod.matches(p).count()).sum();
            if n > 0 {
                out.insert(rel, n);
            }
        }
        out
    }

    fn expect(list: &[(&str, usize)]) -> BTreeMap<String, usize> {
        list.iter().map(|(f, n)| (f.to_string(), *n)).collect()
    }

    /// 函式本體（從簽名往後第一個 `{` 起，數到配對的 `}`）。找不到就 panic，不會悄悄變綠
    fn fn_body(file: &str, sig: &str) -> String {
        let (_, src) = prod_sources().into_iter().find(|(r, _)| r == file).unwrap_or_else(|| panic!("找不到檔 {file}"));
        let at = src.find(sig).unwrap_or_else(|| panic!("{file} 找不到 {sig}"));
        let rest = &src[at..];
        let open = rest.find('{').unwrap_or_else(|| panic!("{sig} 沒有本體"));
        let mut depth = 0usize;
        for (i, c) in rest[open..].char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        return rest[open..open + i + 1].to_string();
                    }
                }
                _ => {}
            }
        }
        panic!("{sig} 的大括號沒有配對");
    }

    /// G1：判斷夥伴名字合不合規，正式碼只問 `is_compliant`。本體 `valid_partner_name` 只在定義處（launch/config.rs）與這個出口各出現一次；
    /// 舊別名 `usable_name` 不准再有。
    #[test]
    fn 守門_名字規則只有一個出口() {
        assert_eq!(counts(&["valid_partner_name"]), expect(&[("launch/config.rs", 1), ("bridge/name_gate.rs", 1)]), "有人直接呼叫規則本體：請改問 name_gate::is_compliant");
        assert!(counts(&["usable_name"]).is_empty(), "舊別名 usable_name 已刪除，不准再寫：{:?}", counts(&["usable_name"]));
    }

    /// G2：規則本體的特徵（中文字範圍）不准在新的檔案再抄一份（Rust 端）。清單只准變少；
    /// 清單裡除了本體（config.rs）都是「還沒收斂的副本」，已記在 docs/唯一出口.md
    #[test]
    fn 守門_規則本體不再抄第二份() {
        let want = expect(&[
            ("launch/config.rs", 2),
            ("bridge/engines/acp_config.rs", 1),
            ("bridge/engines/grok_adopt.rs", 1),
            ("bridge/engines/pi_adopt.rs", 1),
            ("relay.rs", 1),
        ]);
        assert_eq!(counts(&["'\\u{4e00}'..='\\u{9fff}'"]), want, "名字規則本體的副本變了：只准變少，要新增請改問 is_compliant；變少請同步改這份清單與 docs/唯一出口.md");
    }

    /// G3：遠端操作找目標（`find_target`、`live_hits`、`command_target`）不准被命名規則擋住——改名是離開「名字待改」的正路（擁有者裁決二）
    #[test]
    fn 守門_找目標不受命名規則擋() {
        for sig in ["fn find_target(", "fn live_hits(", "fn command_target("] {
            let body = fn_body("bridge/partner_ops.rs", sig);
            for bad in ["is_compliant", "valid_partner_name"] {
                assert!(!body.contains(bad), "{sig} 不准問命名規則（{bad}）：改名目標不受規則擋");
            }
        }
    }

    /// G4：partner_ops 拿「手機給的名字」比對視窗的 `==`／`!=`，次數只准變少（3b-3 的限制就是 `==` 漏掉對照表）。
    /// 新的比對請走 `window_is`／`claude_name_taken`／`live_hits`。清單裡的每一處理由：
    /// pi 的登記檔（現名對現名）、reopen 收舊 pid 與等新視窗（現名對現名，逐字才對，註解已寫明）、
    /// 兩處「新名字和現在一樣」（新名字一定先過規則）。3c-2 已把喚醒的「已在線上」改問 `window_is`、
    /// 「現名與手機給的名字是否不同」改問 `same_name`，這兩條從清單拿掉
    #[test]
    fn 守門_遠端操作比對名字只准經對照表() {
        let pats = ["== t.name", "== op.name", "!= op.name", "== Some(name)", "!= Some(name)", "== new_name", "!= Some(new_name)"];
        let mut got = BTreeMap::new();
        for (rel, prod) in prod_sources().into_iter().filter(|(r, _)| r == "bridge/partner_ops.rs" || r.starts_with("bridge/partner_ops/")) {
            for p in pats {
                let n = prod.matches(p).count();
                if n > 0 {
                    got.insert(format!("{rel} {p}"), n);
                }
            }
        }
        let want = expect(&[
            ("bridge/partner_ops.rs == op.name", 1),
            ("bridge/partner_ops.rs == t.name", 1),
            ("bridge/partner_ops.rs == new_name", 1),
            ("bridge/partner_ops.rs != Some(new_name)", 1),
        ]);
        assert_eq!(got, want, "partner_ops 裡拿名字比對視窗的 ==／!= 變了：只准變少；新的比對請走 window_is／claude_name_taken");
    }

    /// G5：`-n`、`--name`、`--remote-control` 字面（組命令列參數）出現的檔與次數，只准變少。
    /// 拼 `-n` 的唯一出口是 switch.rs 的 rewrite_args_named 與 resume_name.rs；其他檔是讀參數、比對或測試用字串（見 docs/唯一出口.md）
    #[test]
    fn 守門_n字面只准減少() {
        let got = counts(&["\"-n\"", "\"--name\"", "\"--remote-control\""]);
        // 前四個檔是唯一出口列 59 登記的；後三個是這次掃出來的，各 1 處：dup_session 只是讀參數看有沒有 --remote-control；forward_selftest 與 worker 是自己啟動 headless 工作者時用固定名字，不是夥伴接回
        let want = expect(&[
            ("launch/switch.rs", 6),
            ("launch/resume_name.rs", 5),
            ("launch/profiles.rs", 2),
            ("launch/live_process.rs", 2),
            ("bridge/dup_session.rs", 1),
            ("bridge/forward_selftest.rs", 1),
            ("bridge/worker.rs", 1),
        ]);
        assert_eq!(got, want, "「-n」字面的出現處變了：只准變少，要新增請走 rewrite_args_named／resume_name；變少請同步改這份清單");
    }

    /// G6：重組參數的兩個保險層本體必須自己再驗一次名字（不能因為「出口已經判過」就拿掉）
    #[test]
    fn 守門_保險層自己再驗一次名字() {
        assert!(fn_body("launch/switch.rs", "pub(crate) fn rewrite_args_named(").contains("is_compliant("), "rewrite_args_named 要自己驗名字");
        assert!(fn_body("launch/resume_name.rs", "pub(crate) fn apply_to_args(").contains("is_compliant("), "apply_to_args 要自己驗名字");
    }

    /// G7：名字對照表只有一個寫入口：`Core::replace_name_map`（core/names.rs）整份換。
    /// 表是 Core、`PartnerOps`、`Manager` 共用的同一份（H4a），沒有副本，所以只有 core/names.rs 出現「寫鎖」；
    /// 別處（partner_ops、lib.rs 的本機視窗清單）只讀，partner_ops 只准 `share_names` 換成 Core 那一份。
    /// 這支只是第二道：第一道是型別——`SharedNames::write` 只開放給 `bridge::core`（core/shared_names.rs），別處編譯不過
    #[test]
    fn 守門_對照表只有一個寫入口() {
        // H4b：寫入要帶世代（`write_for`），橋真的停了由 `Manager::stop` 清空（`invalidate`，mod.rs 一處）
        let got = counts(&["replace_name_map(", "name_map.write(", "name_map.write_for(", "names.write(", "names_arc().write(", ".invalidate("]);
        let want = expect(&[("bridge/core/names.rs", 4), ("bridge/mod.rs", 1)]);
        assert_eq!(got, want, "對照表的寫入處變了：只准 core/names.rs 的 replace_name_map 寫；其他地方只讀共用的那一份");
        // 上面是字面比對，換個寫法（型別路徑、函式指標、中間夾空白）會漏；下面改數「呼叫名稱這個詞」，見 `shared_call_counts`
        assert_eq!(shared_call_counts("write_for", |_| true), expect(&[("bridge/core/names.rs", 1)]), "write_for（帶世代寫入）的用法變了（含 SharedNames::write_for、函式指標）：只准 Core::replace_name_map 一處");
        assert_eq!(shared_call_counts("invalidate", |_| true), expect(&[("bridge/mod.rs", 1)]), "invalidate（清空對照表）的用法變了（含 SharedNames::invalidate、函式指標）：只准 Manager::stop 一處");
        // 世代只有 Core 換上共用表時領（`claim` 在 bridge 內只准 core/names.rs 一處；別的 claim 是別的東西：搶位、開窗登記、型號查詢，只有範圍內的才算）
        let claims = shared_call_counts("claim", |f| f == "bridge/mod.rs" || f.starts_with("bridge/core"));
        assert_eq!(claims, expect(&[("bridge/core/names.rs", 1)]), "領世代（claim）的地方變了（含 SharedNames::claim、函式指標）：只准 Core::share_names 一處");
    }

    /// 算 `text` 裡「共用對照表的方法 `name`」被使用的次數（已去掉註解；定義 `fn name(` 不算）。判斷規則：詞要整個相等，再看前後（空白、換行都略過）——
    /// ① 前面是 `.`、後面接 `(` 或 `::<`：方法呼叫（`x.claim(`、`x . claim (`）；
    /// ② 前面是 `::`，且 `::` 前面是 `>`（`<SharedNames>::claim`）或以大寫開頭的型別名（`SharedNames::claim`、`Self::claim`）：路徑呼叫或函式指標（後面接不接 `(` 都算）。
    /// 小寫開頭的路徑（`opening::claim(`、`pq::claim(`）是別的模組的函式，不算
    fn token_uses(text: &str, name: &str) -> usize {
        let is_id = |c: char| c.is_alphanumeric() || c == '_';
        let mut n = 0;
        for (at, _) in text.match_indices(name) {
            let before = &text[..at];
            let after = &text[at + name.len()..];
            if before.chars().next_back().is_some_and(is_id) || after.chars().next().is_some_and(is_id) {
                continue;
            }
            let pre = before.trim_end();
            if pre.ends_with("::") {
                let head = pre[..pre.len() - 2].trim_end();
                let ty = head.rsplit(|c: char| !is_id(c)).next().unwrap_or("");
                if head.ends_with('>') || ty.chars().next().is_some_and(char::is_uppercase) {
                    n += 1;
                }
            } else if pre.ends_with('.') && !pre.ends_with("..") {
                let post = after.trim_start();
                if post.starts_with('(') || post.starts_with("::<") {
                    n += 1;
                }
            }
        }
        n
    }

    /// 全 src 正式碼裡 `name` 被使用的次數，依檔列出（只算 `in_scope` 的檔，0 次不列）
    fn shared_call_counts(name: &str, in_scope: impl Fn(&str) -> bool) -> BTreeMap<String, usize> {
        let mut out = BTreeMap::new();
        for (rel, prod) in prod_sources() {
            let n = if in_scope(&rel) { token_uses(&prod, name) } else { 0 };
            if n > 0 {
                out.insert(rel, n);
            }
        }
        out
    }

    /// G8（#2498 3c-2）：「同一個視窗一次一件」（`inflight`）與「換班等前任」（`handing`）的鍵只准經 `lock_key`，
    /// 現名與 ASN 用的名字才是同一把鎖；#1908「換班等待中按關閉」的出口靠兩邊鍵相同
    #[test]
    fn 守門_互斥鍵只經_lock_key() {
        // 鍵是「找到的視窗身分」（對話編號、程序編號），不是名字對照表的快照（#2498 第 10 項）：名字只在找不到視窗時當退路
        let ident = fn_body("bridge/partner_ops.rs", "fn window_ident(");
        assert!(ident.contains("self.live_hits(") && ident.contains("identity_key("), "window_ident 要用找到的視窗算身分鍵");
        assert!(ident.contains("self.name_key("), "找不到視窗才退回名字鍵");
        assert!(fn_body("bridge/partner_ops.rs", "fn lock_key_of(").contains("identity_key("), "已有目標視窗時也用同一種身分鍵");
        let name_key = fn_body("bridge/partner_ops.rs", "fn name_key(");
        assert!(name_key.contains("effective_of_raw("), "退路的名字鍵要經對照表換成 ASN 用的名字");
        let claim = fn_body("bridge/partner_ops.rs", "fn claim(");
        assert!(claim.contains("id.key") && claim.contains("id.name_key"), "搶位要身分鍵與名字鍵一起看、一起佔");
        assert!(fn_body("bridge/partner_ops.rs", "fn take_turn_with(").contains("self.claim("), "一般操作搶位只經 claim");
        assert!(fn_body("bridge/partner_ops.rs", "fn command_blocking(").contains("self.window_ident(") && fn_body("bridge/partner_ops.rs", "fn command_blocking(").contains("self.claim("), "斜線指令與一般操作共用同一份 inflight，一樣先算視窗身分再 claim");
        assert!(fn_body("bridge/partner_ops.rs", "fn handover(").contains("HandingGuard::new(&self.handing, &self.lock_key_of("), "換班等待的鍵要問 lock_key_of（與搶位同一種身分）");
        let begin = fn_body("bridge/partner_ops.rs", "fn begin(");
        assert!(begin.contains("window_ident(") && begin.contains("take_turn_with(") && begin.contains("release("), "begin 先算視窗身分再搶位，做完 release");
        // 寫入口只有這幾處：自己動 inflight／HandingGuard::new 都不准另外出現
        let close_dup = fn_body("bridge/partner_ops/dup.rs", "fn close_dup(");
        assert!(close_dup.contains("self.window_ident(") && close_dup.contains("self.claim(") && close_dup.contains("self.release("), "信件來的關掉重複視窗也共用同一份 inflight");
        // （bridge/launcher.rs 有它自己的 inflight，是開新視窗的另一回事，不算）
        let ops_inflight: BTreeMap<String, usize> = counts(&["self.inflight.lock("]).into_iter().filter(|(f, _)| f.starts_with("bridge/partner_ops")).collect();
        assert_eq!(ops_inflight, expect(&[("bridge/partner_ops.rs", 2)]), "PartnerOps 的 inflight 只准 claim、release 動它");
        assert_eq!(counts(&["HandingGuard::new("]), expect(&[("bridge/partner_ops.rs", 1)]));
        // 鍵不准再直接拿手機給的名字轉小寫
        for (file, sig) in [("bridge/partner_ops.rs", "fn begin("), ("bridge/partner_ops.rs", "fn command_blocking("), ("bridge/partner_ops.rs", "fn handover("), ("bridge/partner_ops/dup.rs", "fn close_dup(")] {
            let body = fn_body(file, sig);
            assert!(!body.contains("to_lowercase()"), "{sig} 不准自己 to_lowercase 當鍵：請問 window_ident");
        }
    }

    /// G9（#2498 3c-2）：喚醒的同名檢查問對照表，不自己拿 `==` 比現名（開關打開後手機給的是 ASN 用的名字）
    #[test]
    fn 守門_喚醒的同名檢查問對照表() {
        let body = fn_body("bridge/partner_ops.rs", "fn resume(&self, op: &Op)");
        assert!(body.contains("names.window_is("), "「已在線上」要問 window_is");
        assert!(body.contains("names.effective_of_raw("), "撞名清單要把 ASN 用的名字也放進去");
        assert!(body.contains("ensure_name_free("), "開窗前的撞名檢查要留著");
    }

    /// G10（#2498 前置條件第 8 項）：asn-cli 換名前要做來源與新鮮度確認、確認名字沒被別的視窗佔用；對照檔只有橋經 `name_files::sync` 這一個入口寫
    #[test]
    fn 守門_換名前的來源確認與撞名確認() {
        let decide = fn_body("cli/caller.rs", "pub(super) fn decide_name(");
        assert!(decide.contains("source_confirmed("), "換名前要先做來源與新鮮度確認");
        assert!(decide.contains("name_taken_elsewhere("), "換名前要確認名字沒被別的視窗佔用");
        let source = fn_body("cli/caller.rs", "fn source_confirmed(");
        for need in ["env.started)(", "env.alive)(", "env.is_asn)(", "started_confirm", "window_started", "bridge_started"] {
            assert!(source.contains(need), "來源確認要核對 {need}");
        }
        let taken = fn_body("cli/caller.rs", "fn name_taken_elsewhere(");
        assert!(taken.contains("name_in_use_by_live_window("), "撞名確認重用既有的出口，不另寫一份");
        assert!(taken.contains("name_files::scan("), "撞名確認要掃別的視窗的對照檔（含讀不懂的份數）");
        assert!(taken.contains("pi_windows_unreadable("), "撞名確認要看 pi 登記資料夾讀不讀得懂");
        let in_use = fn_body("cli/caller.rs", "fn name_in_use_by_live_window(");
        assert!(in_use.contains("same_name("), "「同名」只有 same_name 一份判斷");
        assert!(!in_use.contains("== name"), "不准自己拿 == 比名字");
        assert!(fn_body("cli/caller.rs", "fn mapped_name(").contains("elog!("), "撞名時要留一行 log");
        // 橋寫對照檔只有一個入口
        assert_eq!(counts(&["name_files::sync("]), expect(&[("bridge/core/names.rs", 1)]), "對照檔的寫入口只准 core/names.rs 經 name_files::sync");
        assert!(fn_body("bridge/name_files.rs", "pub fn sync(").contains("FILE_OPTS"), "對照檔要用只有本人可讀寫的寫法");
    }

    /// G11（#2498 H1）：以名字當鍵的表（known、pending、last_requester 等）換名時的鍵只准經 `Core::table_key`（由 `rename_keys` 呼叫），
    /// 搬表只准在 `apply_rename`；群組成員找視窗只准經 `Core::member_target`。直接 `rooms::member_window(` 的只剩對後台讀群組用的
    /// 成員原字串（`as_agent`／後台認的名字，刻意不換），清單只准變少
    #[test]
    fn 守門_名字當鍵的表與群組成員只經換算出口() {
        assert!(fn_body("bridge/core/rename.rs", "fn rename_keys(").contains("self.table_key("), "換名的鍵要經 table_key");
        assert!(fn_body("bridge/core/names.rs", "fn table_key(").contains("effective("), "table_key 要經 effective 算 ASN 用的名字");
        assert!(fn_body("bridge/core/names.rs", "fn member_target(").contains("effective_of_raw("), "member_target 要先換成名單上的名字");
        assert_eq!(counts(&["known.rename("]), expect(&[("bridge/core/rename.rs", 1)]), "known 的搬鍵只准在 apply_rename");
        assert_eq!(counts(&["move_name_tables("]), expect(&[("bridge/core/rename.rs", 2)]), "搬表只准在 apply_rename（呼叫一處＋定義一處）");
        let raw_member = counts(&["rooms::member_window("]);
        let want = expect(&[("bridge/core.rs", 4), ("bridge/core/names.rs", 1), ("bridge/core/quota.rs", 1)]);
        assert_eq!(raw_member, want, "直接取群組成員原字串的地方變了：找視窗請改用 member_target；只准變少（剩下的是對後台讀群組的 as_agent）");
    }

    /// 命令屬性的字面（拆開組出來，免得核心模組字面守門把測試碼裡的字串當成直接用框架）
    const CMD_ATTR: &str = concat!("#[", "tauri", "::command]");

    /// 一個前端命令：命令名、參數（名字, 型別）、本體
    struct Cmd {
        name: String,
        params: Vec<(String, String)>,
        body: String,
    }

    /// 掃出 lib.rs 正式碼裡每個命令屬性之後的第一個 fn（中間的 `#[allow]` 等屬性不影響）
    fn tauri_commands(src: &str) -> Vec<Cmd> {
        let mut out = Vec::new();
        let mut from = 0;
        while let Some(i) = src[from..].find(CMD_ATTR) {
            let start = from + i + CMD_ATTR.len();
            from = start;
            let rest = &src[start..];
            let at = rest.find("fn ").expect("命令屬性後面找不到 fn");
            let after = &rest[at + 3..];
            let name: String = after.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
            let open = after.find('(').expect("命令沒有參數括號");
            let mut depth = 0i32;
            let mut close = None;
            for (k, c) in after[open..].char_indices() {
                match c {
                    '(' => depth += 1,
                    ')' => {
                        depth -= 1;
                        if depth == 0 {
                            close = Some(open + k);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let close = close.unwrap_or_else(|| panic!("{name} 的參數括號沒有配對"));
            // 參數：最外層的逗號切開（型別裡的 <>、()、[] 不切）
            let (mut parts, mut cur, mut d) = (Vec::new(), String::new(), 0i32);
            for c in after[open + 1..close].chars() {
                match c {
                    '<' | '(' | '[' => d += 1,
                    '>' | ')' | ']' => d -= 1,
                    _ => {}
                }
                if c == ',' && d == 0 {
                    parts.push(std::mem::take(&mut cur));
                } else {
                    cur.push(c);
                }
            }
            parts.push(cur);
            let params = parts
                .iter()
                .filter(|p| !p.trim().is_empty())
                .map(|p| {
                    let (n, t) = p.split_once(':').unwrap_or_else(|| panic!("{name} 的參數看不懂：{p}"));
                    (n.trim().to_string(), t.trim().to_string())
                })
                .collect();
            let b0 = close + after[close..].find('{').unwrap_or_else(|| panic!("{name} 沒有本體"));
            let mut depth = 0usize;
            let mut end = None;
            for (k, c) in after[b0..].char_indices() {
                match c {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            end = Some(b0 + k + 1);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let end = end.unwrap_or_else(|| panic!("{name} 的大括號沒有配對"));
            out.push(Cmd { name, params, body: after[b0..end].to_string() });
        }
        out
    }

    /// 判斷規則：參數「帶夥伴名字」＝ ① 參數名是 `name`／`partner`／`agent`／`predecessor`／`window`，型別含 `String`
    /// （框架的視窗物件 `WebviewWindow`、`State<…>`、`AppHandle` 這類框架物件不算）；或 ② 型別名以 `Req` 結尾（請求結構，裡面可能有 name 欄位）。
    /// `Value` 型別的 `body`／`payload` 不掃（送去後台的原始內容，名字一律是名單上的名字）
    fn carries_partner_name(ident: &str, ty: &str) -> bool {
        let t = ty.replace(' ', "");
        if t.contains("State<") || t.contains("WebviewWindow") || t.contains("AppHandle") {
            return false;
        }
        (["name", "partner", "agent", "predecessor", "window"].contains(&ident) && t.contains("String")) || t.rsplit("::").next().is_some_and(|l| l.ends_with("Req"))
    }

    /// G12（#2498 H4b）：前端命令入口的夥伴名字都要登記——要換成現名，或不換並寫理由。
    /// 掃 lib.rs 所有前端命令，參數帶夥伴名字的（規則見 `carries_partner_name`）一定要在下面兩份表之一，
    /// 新增命令漏了登記就紅；登記的命令必須真的存在、真的帶名字（不留過期項）；
    /// 要換的本體要有指定的字樣（`raw_name(`，主控台請求再加 `.with_session_name(`），不換的本體不准呼叫 `raw_name(`
    #[test]
    fn 守門_前端命令的夥伴名字都登記了要換或不換() {
        // 要換：下游拿名字去比 sessions 檔的現名。(命令, 本體必須出現的字樣)
        const CONVERT: &[(&str, &[&str])] = &[
            ("partner_repo", &["raw_name("]),
            ("subagents_query", &["raw_name("]),
            ("tasks_query", &["raw_name("]),
            ("partner_console_query", &["raw_name(", ".with_session_name("]),
            ("partner_console_set", &["raw_name(", ".with_session_name("]),
            ("model_switch_query", &["raw_name("]),
            ("model_switch_run", &["raw_name("]),
            ("compact_handoff_request", &["raw_name("]),
        ];
        // 不換：(命令, 理由)。理由要寫「下游比的是什麼」或「根本不是夥伴視窗的名字」
        const KEEP: &[(&str, &str)] = &[
            ("partner_launch_local", "開新夥伴，名字是新名字；同名檢查在 live_partner_pid／bring_partner_to_front 內經共用對照表換算（現名、ASN 用的名字任一個相同都算）"),
            ("partner_permission_prompt", "內部找活視窗已由 live_pid_named 兩種名字都認"),
            ("partner_permission_choose", "內部找活視窗已由 live_pid_named 兩種名字都認"),
            ("term_view_open", "比的是終端對照表的標題，標題記的是 ASN 用的名字"),
            ("term_view_active", "比的是終端對照表的標題，標題記的是 ASN 用的名字"),
            ("term_view_available", "比的是終端對照表的標題，標題記的是 ASN 用的名字"),
            ("term_view_state", "比的是終端對照表的標題，標題記的是 ASN 用的名字"),
            ("term_view_remote_start", "送去別台，對方用 ASN 用的名字"),
            ("bridge_set_unaddressed_to", "存的是名單上的名字，不比 sessions"),
            ("term_stop", "awaiting_name 是還沒上線、等人按確認的視窗，沒有 sessions 檔可比，比的是視窗標題上的名字"),
            ("term_start", "請求只有啟動設定名與資料夾，沒有夥伴名字"),
            ("term_send", "用終端編號找，沒有夥伴名字"),
            ("term_read", "用終端編號找，沒有夥伴名字"),
            ("term_status", "用終端編號找，沒有夥伴名字"),
            ("term_rename", "用終端編號找，title 是分頁標題不是夥伴名字"),
            ("term_answer", "用終端編號找，沒有夥伴名字"),
            ("term_remote_offer_send", "用終端編號找，沒有夥伴名字"),
            ("term_remote_offer_answer", "用終端編號找，沒有夥伴名字"),
            ("term_adopt", "用程序編號與窗格編號找，沒有夥伴名字"),
            ("term_adopt_unlock", "用終端編號找，沒有夥伴名字"),
            ("relay_partner_avatar", "收的是夥伴編號（p_ 開頭），不是視窗名字"),
            ("relay_room_read", "agent 是後台群組讀取用的名單上的名字，不比 sessions"),
            ("device_rename", "改的是這台裝置的名字，不是夥伴視窗"),
            ("relay_attachment_save", "name 是附件存檔的檔名，不是夥伴名字"),
        ];
        // 另外三項的命令名拆開寫：別的守門（relay.rs 掃 bridge 資料夾、term.rs 掃全 src）禁止這幾個字串出現在別的檔，
        // 照那邊的慣例用 concat 拼，免得這份登記表自己命中它們
        let split = |a: &str, b: &str| [a, b].concat();
        let extra: [(String, &str); 3] = [
            (split("partner_permission_", "answer"), "內部找活視窗已由 live_pid_named 兩種名字都認"),
            (split("relay_partner_", "succeed"), "接班關係存在後台，用的是名單上的名字"),
            (split("relay_chat_", "history"), "agent 是後台聊天記錄用的名單上的名字，不比 sessions"),
        ];
        let keep: Vec<(String, &str)> = KEEP.iter().map(|(n, w)| (n.to_string(), *w)).chain(extra).collect();
        let (_, lib) = prod_sources().into_iter().find(|(r, _)| r == "lib.rs").expect("掃不到 lib.rs");
        let cmds = tauri_commands(&lib);
        assert!(cmds.len() >= 100, "命令掃得太少（{}）：掃描壞了，不能空集合恆真", cmds.len());
        let by_name = |n: &str| cmds.iter().find(|c| c.name == n);
        let bearing: Vec<&Cmd> = cmds.iter().filter(|c| c.params.iter().any(|(i, t)| carries_partner_name(i, t))).collect();
        let convert_has = |n: &str| CONVERT.iter().any(|(c, _)| *c == n);
        let keep_has = |n: &str| keep.iter().any(|(c, _)| c == n);
        // 1. 帶夥伴名字的命令一定要登記
        let missing: Vec<&str> = bearing.iter().map(|c| c.name.as_str()).filter(|n| !convert_has(n) && !keep_has(n)).collect();
        assert!(missing.is_empty(), "這些命令的參數帶夥伴名字，卻沒登記要換或不換（先問下游比的是現名還是標題：現名就在入口 raw_name，否則寫進 KEEP 並說明理由）：{missing:?}");
        // 2. 不能同時在兩份表；登記的要真的存在、真的帶名字
        for (n, _) in CONVERT {
            assert!(!keep_has(n), "{n} 同時在要換與不換兩份表");
        }
        for n in CONVERT.iter().map(|(c, _)| *c).chain(keep.iter().map(|(c, _)| c.as_str())) {
            let c = by_name(n).unwrap_or_else(|| panic!("登記的命令 {n} 在 lib.rs 找不到（改名或刪掉了？請同步改登記表）"));
            assert!(c.params.iter().any(|(i, t)| carries_partner_name(i, t)), "登記的命令 {n} 沒有帶夥伴名字的參數（過期的登記請刪掉）");
        }
        // 3. 要換的本體真的換了；不換的沒換、而且有理由
        for (n, need) in CONVERT {
            let body = &by_name(n).unwrap().body;
            for s in *need {
                assert!(body.contains(s), "{n} 入口要有 {s}（名字在入口先換成現名）");
            }
        }
        for (n, why) in &keep {
            assert!(!why.trim().is_empty(), "{n} 不換要寫理由");
            assert!(!by_name(n).unwrap().body.contains("raw_name("), "{n} 不換：{why}；本體卻呼叫了 raw_name(");
        }
    }

    /// 守門自己的前提：掃得到本體、掃得到整個 src，且 fn_body 真的切得出本體（避免空集合恆真）
    #[test]
    fn 守門_前提成立() {
        assert!(prod_sources().len() >= 300);
        assert!(fn_body("bridge/name_gate.rs", "pub fn is_compliant(").contains("valid_partner_name"));
    }
}
