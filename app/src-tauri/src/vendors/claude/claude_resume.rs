//! Claude 對話檔的位置與標題（開新夥伴不經這裡接續舊對話）。
//! 開新夥伴填的名字一律算新夥伴（擁有者 2026-11-30 裁定）：不因為同名去接上一段對話，所以這裡不再有「依名字找最近一段對話」的查找；
//! 要接續舊對話只有兩條路，都是用對話編號：本人從名單喚醒（`resume_name` 問出口），或「指定接班」（接替宣告）。
//! 這裡留下的是共用的讀檔工具：Claude 放在 `<設定資料夾>/projects/<資料夾編碼>/*.jsonl` 的對話檔，
//! 每個檔裡「最後一筆」標題記錄（`custom-title`／`agent-name`，/rename 與 `-n` 都會寫）就是這段對話現在的名字。
//! 只讀標題那幾行，不解析、不外傳對話內容。這個檔案格式是 Claude Code 的內部格式：認不得就當沒有，不會擋啟動。
use serde_json::Value;
use std::io::BufRead;
use std::path::{Path, PathBuf};

/// Claude 把資料夾路徑編成 projects 底下的資料夾名：非英數字元一律換成 `-`
pub(crate) fn project_dir_name(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

pub(super) fn find_project_dir(projects_root: &Path, cwd: &str) -> Option<PathBuf> {
    let want = project_dir_name(super::local::strip_verbatim_prefix(cwd).trim_end_matches(['\\', '/']));
    let exact = projects_root.join(&want);
    if exact.is_dir() {
        return Some(exact);
    }
    // Windows 磁碟機代號大小寫可能不同
    std::fs::read_dir(projects_root)
        .ok()?
        .flatten()
        .find(|e| e.file_name().to_string_lossy().eq_ignore_ascii_case(&want) && e.path().is_dir())
        .map(|e| e.path())
}

/// 用對話編號找對話檔的唯一寫法（asn#2712）：給出 `<projects>/<資料夾>/<sid>.jsonl` 裡實際存在的檔，要哪一個由呼叫端挑。
/// 編號不合格式（`valid_sid`）一個都不給，也不拿去組路徑。`cwd`＝知道這段對話的工作資料夾時，推出來的那個資料夾排第一個，
/// 之後照各個 `projects` 底下的資料夾清單掃（排第一的那個會再出現一次）。`projects` 讀不到就是沒有，不丟錯
pub(crate) fn transcript_files(projects: impl Into<crate::claude_dirs::Dirs>, sid: &str, cwd: Option<&str>) -> impl Iterator<Item = PathBuf> {
    let projects: crate::claude_dirs::Dirs = projects.into();
    let file = crate::bridge::roster::valid_sid(sid).then(|| format!("{sid}.jsonl"));
    let hinted: Vec<PathBuf> = cwd.filter(|c| !c.trim().is_empty()).map(|c| projects.iter().filter_map(|p| find_project_dir(p, c)).collect()).unwrap_or_default();
    let scanned = projects.iter().cloned().collect::<Vec<_>>().into_iter().flat_map(|p| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()));
    hinted.into_iter().chain(scanned).filter_map(move |dir| file.as_ref().map(|f| dir.join(f)).filter(|p| p.is_file()))
}

pub(crate) fn has_transcript(projects: impl Into<crate::claude_dirs::Dirs>, sid: &str, cwd: Option<&str>) -> bool {
    transcript_files(projects, sid, cwd).any(|p| std::fs::metadata(&p).is_ok_and(|m| m.len() > 0))
}

pub(crate) fn move_aside_empty_transcripts(projects: impl Into<crate::claude_dirs::Dirs>, sid: &str, cwd: Option<&str>) -> Result<usize, String> {
    let mut moved = 0;
    for p in transcript_files(projects, sid, cwd) {
        let empty = std::fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_file() && m.len() == 0);
        if !empty {
            continue;
        }
        let aside = p.with_file_name(format!("{}.empty-{}", p.file_name().unwrap_or_default().to_string_lossy(), crate::heartbeat::now_ms()));
        std::fs::rename(&p, &aside).map_err(|e| {
            elog!("[接回] 空的對話檔移不開：對話 {sid}、{e}");
            "這位夥伴還沒有對話紀錄，但留下一個空的對話檔移不開，沒辦法重新開；請到那台電腦把它改名或刪掉再試".to_string()
        })?;
        elog!("[接回] 空的對話檔已改名移開：對話 {sid}");
        moved += 1;
    }
    Ok(moved)
}

/// 一個對話檔現在的名字與編號：最後一筆標題記錄
pub(super) fn last_title(path: &Path) -> Option<(String, String)> {
    let f = std::fs::File::open(path).ok()?;
    let mut rd = std::io::BufReader::new(f);
    // 讀位元組：某一行不是合法 UTF-8 就只略過那一行，不停下來（停早了會讀到更舊的名字或讀成沒名字）
    let mut buf: Vec<u8> = Vec::new();
    let mut found: Option<(String, Option<String>)> = None;
    loop {
        buf.clear();
        match rd.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let Ok(line) = std::str::from_utf8(&buf) else { continue };
        if !(line.contains("custom-title") || line.contains("agent-name")) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let name = match v.get("type").and_then(Value::as_str) {
            Some("custom-title") => v.get("customTitle").and_then(Value::as_str),
            Some("agent-name") => v.get("agentName").and_then(Value::as_str),
            _ => None,
        };
        if let Some(n) = name {
            found = Some((n.to_string(), v.get("sessionId").and_then(Value::as_str).map(str::to_string)));
        }
    }
    let (name, sid) = found?;
    let sid = sid.or_else(|| path.file_stem().and_then(|s| s.to_str()).map(str::to_string))?;
    Some((name, sid))
}

/// 指令本身是不是 claude（claude／claude.exe／claude.cmd）；包在 cmd /c 或 sh -lc 裡的自訂指令不碰
pub(super) fn is_claude_command(command: &str) -> bool {
    let base = command.rsplit(['\\', '/']).next().unwrap_or(command).to_lowercase();
    let stem = base.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or(base);
    stem == "claude"
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 在暫存的設定資料夾裡造一個對話檔；titles＝依序寫入的標題記錄
    fn mk_session(cfg: &Path, cwd: &str, sid: &str, titles: &[(&str, &str)], age_secs: u64) {
        let d = cfg.join("projects").join(project_dir_name(cwd));
        std::fs::create_dir_all(&d).unwrap();
        let mut text = String::from("{\"type\":\"user\",\"message\":\"agent-name 這行是對話內容，不是標題\"}\n");
        for (kind, n) in titles {
            let line = if *kind == "custom" {
                format!("{{\"type\":\"custom-title\",\"customTitle\":\"{n}\",\"sessionId\":\"{sid}\"}}\n")
            } else {
                format!("{{\"type\":\"agent-name\",\"agentName\":\"{n}\",\"sessionId\":\"{sid}\"}}\n")
            };
            text.push_str(&line);
        }
        let p = d.join(format!("{sid}.jsonl"));
        std::fs::write(&p, text).unwrap();
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(age_secs);
        std::fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
    }

    #[test]
    fn 資料夾編碼_非英數都變橫線() {
        assert_eq!(project_dir_name(r"D:\Github\Yooliang\asn"), "D--Github-Yooliang-asn");
        assert_eq!(project_dir_name("/home/a b/擁有者"), "-home-a-b----");
    }

    #[test]
    fn 找得到資料夾_磁碟機代號大小寫不同與前綴都認() {
        let d = tempfile::tempdir().unwrap();
        let cwd = r"D:\Work\proj";
        mk_session(d.path(), cwd, "old-1", &[("custom", "擁有者")], 5000);
        let root = d.path().join("projects");
        assert!(find_project_dir(&root, cwd).is_some());
        // 磁碟機代號大小寫不同也找得到；\\?\ 前綴會被去掉
        assert!(find_project_dir(&root, r"\\?\d:\Work\proj").is_some());
        assert!(find_project_dir(&root, r"D:\Work\other").is_none());
    }

    #[test]
    fn 後來改名了_以最後一筆標題為準() {
        let d = tempfile::tempdir().unwrap();
        mk_session(d.path(), "/w/p", "aaa", &[("custom", "舊名"), ("custom", "新名")], 10);
        let p = d.path().join("projects").join(project_dir_name("/w/p")).join("aaa.jsonl");
        assert_eq!(last_title(&p), Some(("新名".to_string(), "aaa".to_string())));
    }

    /// 中間有一行不是合法 UTF-8：只略過那一行，後面的標題照樣讀到（不能停在壞行、讀成舊名或沒有名字）
    #[test]
    fn _2493_對話檔有非_utf8_的行_略過那一行繼續讀() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.jsonl");
        let mut bytes = b"{\"type\":\"custom-title\",\"customTitle\":\"\xe8\x88\x8a\xe5\x90\x8d\",\"sessionId\":\"s1\"}\n".to_vec();
        bytes.extend_from_slice(b"{\"type\":\"user\",\"message\":\"custom-title \xff\xfe\"}\n");
        bytes.extend_from_slice(b"{\"type\":\"custom-title\",\"customTitle\":\"\xe6\x96\xb0\xe5\x90\x8d\",\"sessionId\":\"s1\"}\n");
        std::fs::write(&p, bytes).unwrap();
        assert_eq!(last_title(&p), Some(("新名".to_string(), "s1".to_string())));
    }

    #[test]
    fn 內文裡提到名字不算_壞行略過() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.jsonl");
        std::fs::write(&p, "{\"type\":\"user\",\"message\":\"custom-title 擁有者\"}\nnot json custom-title\n").unwrap();
        assert_eq!(last_title(&p), None);
    }

    #[test]
    fn 只對claude指令加() {
        for c in ["claude", r"C:\Users\a\.local\bin\claude.exe", "/usr/bin/claude", r"C:\npm\claude.cmd"] {
            assert!(is_claude_command(c), "{c}");
        }
        for c in ["cmd.exe", "/bin/sh", "codex", "claude-wrapper", r"C:\claude\other.exe"] {
            assert!(!is_claude_command(c), "{c}");
        }
    }

    /// asn#2712：同一編號在兩個資料夾時，`cwd` 推出來的排第一（兩個方向都驗，不看資料夾列舉順序）；沒給 `cwd` 兩個都給得到
    #[test]
    fn _2712_找對話檔_cwd_推出來的資料夾排第一_沒給就兩個都有() {
        let d = tempfile::tempdir().unwrap();
        mk_session(d.path(), "/w/a", "sid-1", &[], 10);
        mk_session(d.path(), "/w/b", "sid-1", &[], 10);
        let root = d.path().join("projects");
        let at = |cwd: &str| root.join(project_dir_name(cwd)).join("sid-1.jsonl");
        for cwd in ["/w/a", "/w/b"] {
            assert_eq!(transcript_files(&root, "sid-1", Some(cwd)).next(), Some(at(cwd)), "{cwd}");
        }
        let all: std::collections::HashSet<PathBuf> = transcript_files(&root, "sid-1", None).collect();
        let want: std::collections::HashSet<PathBuf> = [at("/w/a"), at("/w/b")].into_iter().collect();
        assert_eq!(all, want);
        // 推不出資料夾、空白的 cwd：照清單掃
        for cwd in [Some("/w/none"), Some("  "), None] {
            assert!(transcript_files(&root, "sid-1", cwd).next().is_some(), "{cwd:?}");
        }
    }

    /// asn#2712：編號不合格式的一個都不給（對得上的檔就放在那裡）；projects 讀不到也只是沒有
    #[test]
    fn _2712_找對話檔_編號不合格式一個都不給() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("projects");
        let dir = root.join("p");
        std::fs::create_dir_all(&dir).unwrap();
        let long = "a".repeat(129);
        for name in ["a b", "x.y", long.as_str()] {
            std::fs::write(dir.join(format!("{name}.jsonl")), "{}").unwrap();
        }
        std::fs::write(root.join("escape.jsonl"), "{}").unwrap();
        for bad in ["a b", "x.y", long.as_str(), "../escape", "..\\escape", ""] {
            assert_eq!(transcript_files(&root, bad, None).count(), 0, "{bad:?}");
        }
        assert_eq!(transcript_files(&d.path().join("missing"), "ok-1", None).count(), 0);
    }

    /// 開新夥伴填的名字一律算新夥伴：開窗的兩條路（本機開新夥伴、遠端開窗）都不能再依名字去找舊對話、悄悄加 `--resume`。
    /// 舊寫法（`apply_resume_real` 依名字找最近一段同名對話）在這裡會紅
    #[test]
    fn 守門_同名開新夥伴不接舊對話_不再依名字找對話() {
        let local = crate::settings::src_scan::module_source("launch/local.rs");
        let prod = local.split("#[cfg(test)]").next().unwrap();
        for old in ["apply_resume", "find_latest_session", "resume::find_", "\"--resume\""] {
            assert!(!prod.contains(old), "local.rs 不能再有依名字接續舊對話的寫法：{old}");
        }
        let me = crate::settings::src_scan::module_source("vendors/claude/claude_resume.rs");
        let me_prod = me.split("#[cfg(test)]").next().unwrap();
        for old in ["fn find_latest_session", "fn apply_resume", "fn live_conflict"] {
            assert!(!me_prod.contains(old), "claude_resume.rs 不能再有依名字找對話的函式：{old}");
        }
    }
}
