//! 接回一位 Claude 夥伴時要用的名字與帶不帶 `-n`（#2493，唯一出口）。
//! 名字的正本是對話檔裡最後一筆標題（`custom-title`／`agent-name`）；認得夥伴的存檔、終端對照表、手機名單裡的名字都是副本，
//! 可能還是舊名。接回時帶 `-n <舊名>` 會把對話名字改回舊的，所以：對話有名字就**不帶 -n**（Claude 接續時保留原名），
//! 之後 ASN 這邊用到名字的地方（視窗標題、登記、`--remote-control`）一律用這裡回的 `name`。
//! 只有對話本身沒有名字、或讀不到對話檔時，才維持舊做法（帶 `-n <存檔名>`）。
use crate::names::partner_name_max;
#[cfg(test)]
use std::path::Path;

/// 名字從哪來（只給記錄用）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    /// 對話檔裡的現名
    Current,
    /// 對話檔讀得到，但對話本身沒有名字：用存檔名
    Stored,
    /// 找不到對話檔：用存檔名
    Unreadable,
    /// 現名不合規則：不用它，名字用存檔名並帶 -n，接回時把對話的名字改回存檔名
    Rejected,
}

thread_local! {
    static RESET: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub(crate) fn clear_reset() {
    RESET.with(|c| c.set(false));
}

pub(super) fn mark_reset() {
    RESET.with(|c| c.set(true));
}

pub(crate) fn take_reset() -> bool {
    RESET.with(|c| c.take())
}

/// 視窗現在的名字不合規則、因此不能重開時給使用者看的白話（不放名字原文）
pub(crate) const NAME_RULE_TEXT: &str = concat!("這個視窗的名字不合 ASN 的命名規則，請先把它改成只用中文字、英文字母、數字和連字號（-）、最多 ", partner_name_max!(), " 字、第一個字不能是連字號，再試一次");

/// 夥伴的視窗已經關了、名字（現名與存檔名）又都不合規則時給使用者看的白話（#2498 Q1，不放名字原文）。
/// 接回維持拒絕：視窗不在了，ASN 沒辦法替它改名，也不自動換一個名字（會改到使用者對話的名字，另案）。
/// 所以要講使用者能做的事：到那台電腦用 Claude 自己接回這段對話、改名，之後就能從名單喚醒。
/// 手機喚醒與重開機後的自動接回共用這一句
pub(crate) const CLOSED_NAME_RULE_TEXT: &str = concat!("這位夥伴的名字不合 ASN 的命名規則，視窗又已經關了，ASN 沒辦法替它改名。請到那台電腦用 Claude 自己接回這段對話，在視窗裡用 /rename 改成只用中文字、英文字母、數字和連字號（-）、最多 ", partner_name_max!(), " 字、第一個字不能是連字號的名字，改好之後就能從名單喚醒");

/// 要用的名字被別的活視窗佔著（同名、但不是同一段對話）。`live`＝目前活著的視窗（名字，對話編號）
pub(crate) fn name_held_by_other(live: &[(String, Option<String>)], name: &str, session: &str) -> bool {
    live.iter().any(|(n, sid)| n == name && sid.as_deref() != Some(session))
}

/// 真實環境：活著的視窗（名字，對話編號）。讀不到 session 資料夾當沒有
#[cfg(desktop)]
pub(crate) fn live_windows_real() -> Vec<(String, Option<String>)> {
    crate::bridge::roster::read_sessions_with(crate::claude_dirs::session_dirs(), crate::heartbeat::session_alive, 0, "")
        .unwrap_or_default()
        .into_iter()
        .map(|w| (w.name, w.session_id))
        .collect()
}

#[cfg(not(desktop))]
pub(crate) fn live_windows_real() -> Vec<(String, Option<String>)> {
    Vec::new()
}

/// 開窗前的撞名檢查用：把活視窗的名字「看成」要用的名字 `name`（#2498 前置條件 4）。
/// 開關（`show_effective`，正式值 `name_gate::display_effective()`）關著：原樣回傳，只比視窗現名，不讀存檔（`last_good_for` 不會被呼叫）。
/// 開著：視窗的現名，或它在 ASN 裡用的名字（`name_gate::effective_assigned(現名, 這段對話最後一個合規名, 轉好的名字)`）有任何一個與 `name`
/// 是同一個名字（`same_name`），這個視窗就算佔著它，名字換成 `name` 讓後面的 `ensure_name_free` 認得；對話編號不動，
/// 同一段對話自己的視窗照樣不算別人。現名合規時不查存檔。純函式
pub(crate) fn live_seen_as(live: Vec<(String, Option<String>)>, name: &str, show_effective: bool, last_good_for: impl Fn(&str) -> Option<String>, alias_for: impl Fn(&str) -> Option<String>) -> Vec<(String, Option<String>)> {
    use crate::bridge::name_gate::{effective_assigned, is_compliant, same_name};
    if !show_effective {
        return live;
    }
    live.into_iter()
        .map(|(n, sid)| {
            let good = if is_compliant(&n) { None } else { sid.as_deref().and_then(&last_good_for) };
            let alias = if is_compliant(&n) { None } else { sid.as_deref().and_then(&alias_for) };
            let asn = effective_assigned(&n, good.as_deref(), alias.as_deref()).name;
            if same_name(&n, name) || same_name(&asn, name) {
                (name.to_string(), sid)
            } else {
                (n, sid)
            }
        })
        .collect()
}

pub(crate) fn live_seen_via(show: bool, live: Vec<(String, Option<String>)>, used: &str, known: impl FnOnce() -> Option<crate::bridge::known::Known>) -> Vec<(String, Option<String>)> {
    if !show {
        return live;
    }
    let k = known();
    live_seen_as(live, used, true, |sid| k.as_ref().and_then(|k| k.last_good_for(sid)), |sid| k.as_ref().and_then(|k| k.alias_for_session(sid)))
}

pub(crate) const SAME_FIX_WAKE: &str = "請先替其中一個改名，或先關掉那扇視窗，再喚醒";
pub(crate) const SAME_FIX_OPEN: &str = "請換一個名字";

pub(crate) fn ensure_not_claude_same(live: &[(String, Option<String>)], window_title: &str, session: &str, fix: &str) -> Result<(), String> {
    let hit = live.iter().find(|(n, sid)| sid.as_deref() != Some(session) && crate::bridge::name_gate::claude_only_same(n, window_title));
    match hit {
        Some((n, _)) => {
            elog!("[撞名] 另一個視窗的名字會被 Claude 當成同名，擋下：對話 {session}、要用的名字 {window_title}、現有視窗 {n}");
            Err(format!("另一個視窗現在叫「{n}」，Claude 會把它和「{window_title}」當成同一個名字，{fix}"))
        }
        None => Ok(()),
    }
}

pub(crate) fn ensure_open_not_claude_same(engine: &str, window_title: &str) -> Result<(), String> {
    if !engine.is_empty() && engine != "claude" {
        return Ok(());
    }
    ensure_not_claude_same(&live_windows_real(), window_title, "", SAME_FIX_OPEN)
}

pub(crate) fn ensure_name_free(live: &[(String, Option<String>)], name: &str, session: &str) -> Result<(), String> {
    if name_held_by_other(live, name, session) {
        elog!("[接回] 名字已被另一段對話的活視窗使用，不接回：對話 {session}、名字 {name}");
        return Err(format!("已經有另一個視窗叫「{name}」，請先關掉它或換一個名字"));
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResumeName {
    /// 之後 ASN 這邊要用的名字（視窗標題、登記、`--remote-control` 的值、回報名單）
    pub name: String,
    /// 要不要帶 `-n <name>`：只有對話本身沒有名字（或讀不到）才帶；對話有名字一律不帶，蓋不到正本
    pub pass_n: bool,
    pub source: Source,
}

/// 接回一位 Claude 夥伴時用的名字（唯一出口）。`stored`＝ASN 存的名字（副本）。
/// 現名與存檔名不同、或讀不到現名時各記一行 log，不靜默
pub(crate) fn resume_name(projects_root: impl Into<crate::claude_dirs::Dirs>, session: &str, cwd: Option<&str>, stored: &str) -> ResumeName {
    let fallback = |source: Source| ResumeName { name: stored.to_string(), pass_n: true, source };
    if !crate::bridge::roster::valid_sid(session) {
        elog!("[接回] 對話編號格式不對，名字照存檔用：{stored}");
        return fallback(Source::Unreadable);
    }
    let Some(path) = super::resume::transcript_files(projects_root, session, cwd).next() else {
        elog!("[接回] 找不到對話檔，名字照存檔用（帶 -n）：對話 {session}、存檔名 {stored}");
        return fallback(Source::Unreadable);
    };
    match super::resume::last_title(&path).map(|(n, _)| n).filter(|n| !n.trim().is_empty()) {
        // 現名合不合規、不合時用哪個名字，一律問名字出口 `effective`（#2498 3c-2；結果與以前逐項相同）：
        // 名字待改（現名不合規則）→ 不用現名，名字用存檔名並帶 -n，接回時把對話的名字改回存檔名（#2497 的例外）。
        // 存檔名也不合規則時名字仍是存檔名：後面組參數、開窗前的保險層都會再驗一次並擋下，不會進命令列
        Some(current) if crate::bridge::name_gate::effective(&current, Some(stored)).pending != crate::bridge::name_gate::Pending::None => {
            // 不寫現名原文。刻意帶 -n <存檔名>：把不合規則的名字改回 ASN 認得的名字
            elog!("[接回] 現名不合規則，接回時改回存檔名：對話 {session}");
            ResumeName { name: stored.to_string(), pass_n: true, source: Source::Rejected }
        }
        Some(current) => {
            if current != stored {
                elog!("[接回] 存檔名與對話現名不同，用現名且不帶 -n：對話 {session}、存檔名 {stored}、現名 {current}");
            }
            ResumeName { name: current, pass_n: false, source: Source::Current }
        }
        None => fallback(Source::Stored),
    }
}

/// 真實環境：各個 Claude 設定資料夾的 projects
pub(crate) fn resume_name_real(session: &str, cwd: Option<&str>, stored: &str) -> ResumeName {
    resume_name(projects_root_real(), session, cwd, stored)
}

pub(crate) fn projects_root_real() -> crate::claude_dirs::Dirs {
    crate::claude_dirs::project_dirs()
}

/// 把啟動參數裡的名字換成接回該用的：`-n`／`--name` 只在 `pass_n` 時留（值換成 name），否則整組拿掉；
/// `--remote-control <值>` 的值一律換成 name。其餘參數原樣。只有接回路徑用（開新夥伴不經這裡）
/// 組參數這一步再驗一次：名字不合規則就不放進 `-n`（整組拿掉）、`--remote-control` 保留原值，並記一行 log（不寫名字原文）
pub(crate) fn apply_to_args(args: &[String], rn: &ResumeName) -> Vec<String> {
    let ok = crate::bridge::name_gate::is_compliant(&rn.name);
    if !ok {
        elog!("[接回] 名字不合規則，不放進啟動參數");
    }
    let rn = &ResumeName { name: rn.name.clone(), pass_n: rn.pass_n && ok, source: rn.source };
    let mut out = Vec::with_capacity(args.len());
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let has_value = args.get(i + 1).is_some_and(|v| !v.starts_with('-'));
        match a {
            "-n" | "--name" => {
                if rn.pass_n {
                    out.extend(["-n".to_string(), rn.name.clone()]);
                }
                i += if has_value { 2 } else { 1 };
            }
            "--remote-control" => {
                out.push(args[i].clone());
                if has_value {
                    out.push(if ok { rn.name.clone() } else { args[i + 1].clone() });
                    i += 2;
                } else {
                    i += 1;
                }
            }
            _ if a.starts_with("--name=") => {
                if rn.pass_n {
                    out.extend(["-n".to_string(), rn.name.clone()]);
                }
                i += 1;
            }
            _ if a.starts_with("--remote-control=") => {
                out.push(if ok { format!("--remote-control={}", rn.name) } else { args[i].clone() });
                i += 1;
            }
            _ => {
                out.push(args[i].clone());
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// 假的 projects 資料夾：放一個對話檔，titles 依序寫入
    pub(crate) fn mk_transcript(root: &Path, cwd: &str, sid: &str, titles: &[&str]) {
        let d = root.join(super::super::resume::project_dir_name(cwd));
        std::fs::create_dir_all(&d).unwrap();
        let mut text = String::from("{\"type\":\"user\",\"message\":\"hi\"}\n");
        for t in titles {
            text.push_str(&format!("{{\"type\":\"custom-title\",\"customTitle\":\"{t}\",\"sessionId\":\"{sid}\"}}\n"));
        }
        std::fs::write(d.join(format!("{sid}.jsonl")), text).unwrap();
    }

    const SID: &str = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

    #[test]
    fn 對話有現名_用現名_不帶n() {
        let d = tempfile::tempdir().unwrap();
        mk_transcript(d.path(), "/w/p", SID, &["舊名", "新名"]);
        for cwd in [Some("/w/p"), None, Some("/別的/資料夾")] {
            let r = resume_name(d.path(), SID, cwd, "舊名");
            assert_eq!(r, ResumeName { name: "新名".into(), pass_n: false, source: Source::Current }, "cwd={cwd:?}");
        }
    }

    /// asn#2712：同一編號在兩個資料夾，`cwd` 指哪個就讀哪個的名字（兩個方向都驗，不看資料夾列舉順序）
    #[test]
    fn _2712_同一編號兩個資料夾_cwd_指哪個就用哪個的名字() {
        let d = tempfile::tempdir().unwrap();
        mk_transcript(d.path(), "/w/a", SID, &["甲名"]);
        mk_transcript(d.path(), "/w/b", SID, &["乙名"]);
        for (cwd, want) in [("/w/a", "甲名"), ("/w/b", "乙名")] {
            assert_eq!(resume_name(d.path(), SID, Some(cwd), "存檔名").name, want, "{cwd}");
        }
    }

    #[test]
    fn 對話沒有名字_帶n用存檔名() {
        let d = tempfile::tempdir().unwrap();
        mk_transcript(d.path(), "/w/p", SID, &[]);
        let r = resume_name(d.path(), SID, Some("/w/p"), "存檔名");
        assert_eq!(r, ResumeName { name: "存檔名".into(), pass_n: true, source: Source::Stored });
    }

    #[test]
    fn 讀不到對話檔_照舊用存檔名_帶n() {
        let d = tempfile::tempdir().unwrap();
        let r = resume_name(d.path(), SID, Some("/w/p"), "存檔名");
        assert_eq!(r, ResumeName { name: "存檔名".into(), pass_n: true, source: Source::Unreadable });
        // 編號格式不對：不當檔名用
        assert_eq!(resume_name(d.path(), "../x", None, "存檔名").source, Source::Unreadable);
    }

    /// 名字不合規則就不用：現名不通過就改用存檔名並帶 -n（把對話的名字改回存檔名）
    #[test]
    fn 名字不合規則就不用_現名不通過_改用存檔名_帶n() {
        let long = "長".repeat(61);
        for bad in ["-開頭", "含 空格", "帶;分號", long.as_str()] {
            let d = tempfile::tempdir().unwrap();
            mk_transcript(d.path(), "/w/p", SID, &[bad]);
            let r = resume_name(d.path(), SID, Some("/w/p"), "存檔名");
            assert_eq!(r, ResumeName { name: "存檔名".into(), pass_n: true, source: Source::Rejected }, "{bad}");
        }
    }

    /// 3c-2：現名與存檔名都不合規則（名字待改又沒有舊名可退）：名字仍是存檔名、帶 -n、來源是 Rejected（與改問 `effective` 之前逐項相同），
    /// 之後組參數與開窗前的保險層會擋下，不會進命令列
    #[test]
    fn 名字不合規則就不用_現名與存檔名都不合規_名字仍是存檔名_保險層擋下() {
        for (bad_cur, bad_stored) in [("含 空格", "也 不行"), ("-開頭", "底_線"), ("含 空格", "")] {
            let d = tempfile::tempdir().unwrap();
            mk_transcript(d.path(), "/w/p", SID, &[bad_cur]);
            let r = resume_name(d.path(), SID, Some("/w/p"), bad_stored);
            assert_eq!(r, ResumeName { name: bad_stored.into(), pass_n: true, source: Source::Rejected }, "{bad_cur}／{bad_stored}");
            // 保險層：不合規的名字不進參數，--remote-control 保留舊值
            let out = apply_to_args(&s(&["-n", "原名", "--remote-control", "原名"]), &r);
            assert!(!out.iter().any(|x| x == "-n" || x == bad_stored && !bad_stored.is_empty()), "{out:?}");
            assert!(out.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "原名"), "{out:?}");
        }
    }

    /// Q1：視窗已經關了、名字又不合規則時的提示要講使用者能做的事，而且不能把使用者引去做做不到的事
    #[test]
    fn 視窗已關名字不合規則_提示講到電腦前自己接回再改名() {
        for must in ["不合 ASN 的命名規則", "已經關了", "沒辦法替它改名", "那台電腦", "自己接回這段對話", "/rename", "中文字", "英文字母", "數字", "連字號", "最多 60 字", "第一個字不能是連字號", "從名單喚醒"] {
            assert!(CLOSED_NAME_RULE_TEXT.contains(must), "{must}");
        }
        // 視窗關了，不是「請先把視窗改名再試一次」；也不放名字原文可放的位置（沒有佔位符）
        assert!(!CLOSED_NAME_RULE_TEXT.contains("再試一次") && !CLOSED_NAME_RULE_TEXT.contains("{}") && !CLOSED_NAME_RULE_TEXT.contains("一般字元") && !CLOSED_NAME_RULE_TEXT.contains("底線"));
    }

    /// 提示文字不能比實際規則寬：照規則實際允許的字元與長度寫
    #[test]
    fn 名字不合規則就不用_提示文字照規則寫() {
        use crate::bridge::name_gate::is_compliant;
        assert!(is_compliant("中文abc-123") && is_compliant(&"長".repeat(60)));
        assert!(!is_compliant(&"長".repeat(61)) && !is_compliant("-開頭") && !is_compliant("底_線") && !is_compliant("含 空格"));
        for must in ["中文字", "英文字母", "數字", "連字號", "最多 60 字", "第一個字不能是連字號"] {
            assert!(NAME_RULE_TEXT.contains(must), "{must}");
        }
        assert!(!NAME_RULE_TEXT.contains("一般字元") && !NAME_RULE_TEXT.contains("底線"));
    }

    /// 組參數這一步再驗一次：直接餵不合規則的名字，參數裡不會出現它，也沒有 -n；遙控保留原值
    #[test]
    fn 名字不合規則就不用_組參數時再驗一次() {
        let a = s(&["--dangerously-skip-permissions", "-n", "原名", "--remote-control", "原名"]);
        for bad in ["-開頭", "含 空格", ""] {
            for pass_n in [true, false] {
                let rn = ResumeName { name: bad.into(), pass_n, source: Source::Current };
                let out = apply_to_args(&a, &rn);
                assert!(!out.iter().any(|x| x == bad && !bad.is_empty()) && !out.iter().any(|x| x == "-n"), "{bad:?} {out:?}");
                assert!(out.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "原名"), "{out:?}");
            }
        }
    }

    #[test]
    fn 參數換名字_有名字就拿掉n_遙控換現名() {
        let rn = ResumeName { name: "新名".into(), pass_n: false, source: Source::Current };
        let a = s(&["--dangerously-skip-permissions", "-n", "舊名", "--remote-control", "舊名", "--model", "opus"]);
        assert_eq!(apply_to_args(&a, &rn), s(&["--dangerously-skip-permissions", "--remote-control", "新名", "--model", "opus"]));
        let rn = ResumeName { name: "存檔名".into(), pass_n: true, source: Source::Stored };
        assert_eq!(apply_to_args(&a, &rn), s(&["--dangerously-skip-permissions", "-n", "存檔名", "--remote-control", "存檔名", "--model", "opus"]));
        // 沒有值的 --remote-control 不亂補
        assert_eq!(apply_to_args(&s(&["--remote-control", "--model", "x"]), &rn), s(&["--remote-control", "--model", "x"]));
    }

    const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    fn win(n: &str, sid: &str) -> Vec<(String, Option<String>)> {
        vec![(n.to_string(), Some(sid.to_string()))]
    }

    #[test]
    fn _2498_手動喚醒_現名只差空格與連字號_擋下並寫出那扇視窗實際的名字() {
        for held in ["my partner", "My Partner", "my\u{3000}partner", "my-partner "] {
            let err = ensure_not_claude_same(&win(held, SID_A), "my-partner", SID_B, SAME_FIX_WAKE).unwrap_err();
            assert!(err.contains(&format!("「{held}」")) && err.contains("當成同一個名字") && err.ends_with("再喚醒"), "{held}：{err}");
            assert!(ensure_not_claude_same(&win(held, SID_A), "my-partner", "", SAME_FIX_OPEN).unwrap_err().ends_with("請換一個名字"), "開新夥伴的字：{held}");
            assert!(ensure_not_claude_same(&win(held, SID_A), "my-partner", SID_A, SAME_FIX_WAKE).is_ok(), "同一段對話自己不算別人：{held}");
        }
        assert!(ensure_not_claude_same(&win("my-partner", SID_A), "my-partner", SID_B, SAME_FIX_WAKE).is_ok(), "字面相同交給原本的撞名檢查");
        assert!(ensure_not_claude_same(&win("my partners", SID_A), "my-partner", SID_B, SAME_FIX_WAKE).is_ok(), "差一個字不算同名");
    }

    #[test]
    fn _2498_開機自動接回_兩位只差空格與連字號_兩位都開得起來() {
        let none = |_: &str| None;
        let live = live_seen_as(win("my partner", SID_A), "my-partner", true, none, none);
        assert!(ensure_name_free(&live, "my-partner", SID_B).is_ok(), "自動接回不用 claude_same_name 擋");
        let local = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/launch/local.rs")).unwrap();
        let (b, e) = (local.find("pub fn start_resumed_window").unwrap(), local.find("pub(crate) fn plan_resumed_window").unwrap());
        assert!(!local[b..e].contains("claude_same"), "開機接回路徑不准擋 Claude 同名");
        assert!(local.contains("ensure_open_not_claude_same("), "電腦上開新夥伴要查 Claude 同名");
        let launcher = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/bridge/launcher.rs")).unwrap();
        assert!(launcher.contains("claude_same_window("), "手機遠端開新夥伴要查 Claude 同名");
        let ops = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/bridge/partner_ops/resume_ops.rs")).unwrap();
        assert!(ops.contains("ensure_not_claude_same(&live, name, sid, crate::launch::resume_name::SAME_FIX_WAKE)"), "手動喚醒要查 Claude 同名");
    }

    #[test]
    fn _2498_開窗前撞名_開關開著_活視窗的_asn_用的名字也算佔用() {
        let lg = |sid: &str| (sid == SID_A).then(|| "T-甲".to_string());
        let live = live_seen_as(win("my partner", SID_A), "T-甲", true, lg, |_| None);
        let err = ensure_name_free(&live, "T-甲", SID_B).unwrap_err();
        assert!(err.contains("已經有另一個視窗叫「T-甲」"), "{err}");
        // 同一段對話自己的視窗不算別人
        assert!(ensure_name_free(&live_seen_as(win("my partner", SID_A), "T-甲", true, lg, |_| None), "T-甲", SID_A).is_ok());
        // 舊名對不上的不算（這個視窗的舊名是 T-丙）
        assert!(ensure_name_free(&live_seen_as(win("my partner", SID_A), "T-甲", true, |_| Some("T-丙".to_string()), |_| None), "T-甲", SID_B).is_ok());
        // 現名本身同名也算（全形空格與半形空格視為同名）
        assert!(ensure_name_free(&live_seen_as(win("甲\u{3000}乙", SID_A), "甲 乙", true, |_| None, |_| None), "甲 乙", SID_B).is_err());
    }

    /// 開關關著：原樣只比現名，不讀存檔（查舊名的函式一被呼叫就 panic）；現名合規的視窗開著時也不查存檔
    #[test]
    fn _2498_開窗前撞名_開關關著只比現名_不讀存檔() {
        let boom = |_: &str| -> Option<String> { panic!("開關關著或現名合規，不該讀存檔") };
        let live = live_seen_as(win("my partner", SID_A), "T-甲", false, boom, |_| None);
        assert_eq!(live, win("my partner", SID_A), "原樣回傳");
        assert!(ensure_name_free(&live, "T-甲", SID_B).is_ok(), "關著：ASN 用的名字不算佔用");
        assert!(ensure_name_free(&live_seen_as(win("T-甲", SID_A), "T-甲", false, boom, |_| None), "T-甲", SID_B).is_err(), "關著：現名同名照舊擋");
        assert_eq!(live_seen_as(win("T-乙", SID_A), "T-甲", true, boom, |_| None), win("T-乙", SID_A), "開著但現名合規：不查存檔，不同名照舊");
    }

    #[test]
    fn _2622_撞名檢查入口_關著不讀存檔_開著轉好的名字也算佔用() {
        let known = || {
            let mut k = crate::bridge::known::Known::default();
            let id = crate::bridge::known::test_id("my partner");
            k.touch(&id, "my partner", "claude", 100);
            k.set_facts(&id, crate::bridge::known::WindowFacts { session: SID_A.into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
            k.assign_all(&[]);
            Some(k)
        };
        let off = live_seen_via(false, win("my partner", SID_A), "my-partner", || panic!("開關關著，不該讀存檔"));
        assert!(ensure_name_free(&off, "my-partner", SID_B).is_ok(), "關著：轉好的名字不算佔用");
        let on = live_seen_via(true, win("my partner", SID_A), "my-partner", known);
        assert!(ensure_name_free(&on, "my-partner", SID_B).is_err(), "開著：轉好的名字算佔用");
        assert!(ensure_name_free(&on, "my-partner", SID_A).is_ok(), "同一段對話自己不算別人");
    }

    /// 接線守門：開窗前的撞名檢查一定經 `live_seen_as`，開關問 `display_effective()`（存檔只在開著時讀）
    #[test]
    fn _2498_守門_開窗前撞名檢查經過同一個換算() {
        let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs")).replace("\r\n", "\n");
        let start = local.split("pub fn start_resumed_window(").nth(1).expect("找得到 start_resumed_window").split("\n}\n").next().unwrap().to_string();
        let (b, c) = (start.find("live_seen_via("), start.find("ensure_name_free("));
        assert!(start.contains("display_effective()") && matches!((b, c), (Some(b), Some(c)) if b < c), "要先問開關、換算，才查撞名：{start}");
        let ops = include_str!("../bridge/partner_ops/resume_ops.rs").replace("\r\n", "\n");
        let (b, c) = (ops.find("live_seen_via(crate::bridge::name_gate::display_effective()"), ops.find("ensure_name_free(&live"));
        assert!(matches!((b, c), (Some(b), Some(c)) if b < c), "手機喚醒的撞名檢查也要先經同一個換算");
    }

    #[test]
    fn _2498_旗標讀了就清_沒立過是假() {
        clear_reset();
        assert!(!take_reset());
        mark_reset();
        assert!(take_reset());
        assert!(!take_reset(), "讀一次就清掉");
    }
}
