//! 對話檔與模型的小工具：找對話檔、挑換班接手用的模型、組接回的參數。
use super::*;

/// 對話紀錄最後一則助理回覆用的模型（只讀檔尾 512 KB）：換班接手要讓新視窗和前任用同一個模型。
/// 跳過子代理的回覆（isSidechain）與 `<synthetic>` 這類不是真模型的名字，名字格式不合就不採用；讀不到、沒有回覆都回 None
pub(crate) fn last_assistant_model(transcript: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(transcript).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(512 * 1024);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.take(512 * 1024).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    text.lines().rev().find_map(|l| {
        let v: Value = serde_json::from_str(l.trim()).ok()?;
        // 子代理（isSidechain）的回覆不算：它們常用較小的模型，拿來當前任的模型會讓新視窗被降級
        if v.get("type").and_then(Value::as_str) != Some("assistant") || v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            return None;
        }
        let m = v.pointer("/message/model").and_then(Value::as_str)?.trim();
        (!m.starts_with('<') && switch::valid_model(m)).then(|| m.to_string())
    })
}

/// 模型屬於哪一系列：名字（小寫，去掉 `[1m]` 之類後綴）裡含的 opus／sonnet／haiku／fable；認不出來是 None
pub(super) fn model_series(m: &str) -> Option<&'static str> {
    let base = m.split('[').next().unwrap_or(m).to_lowercase();
    ["opus", "sonnet", "haiku", "fable"].into_iter().find(|s| base.contains(s))
}

/// 去掉 `[1m]` 之類的後綴
pub(super) fn strip_suffix(m: &str) -> &str {
    m.split('[').next().unwrap_or(m)
}

/// 不帶版本的別名（opus、opus[1m]）：去掉後綴後沒有數字
pub(super) fn is_alias(m: &str) -> bool {
    !strip_suffix(m).bytes().any(|b| b.is_ascii_digit())
}

/// 換班接手給新視窗的模型：回 (模型, 依據)。依據：record＝取對話紀錄裡前任實際用的；launch_same＝啟動參數和紀錄同一系列，
/// 沿用啟動參數原樣（保住 `[1m]` 長脈絡這類紀錄看不出來的後綴）；launch＝紀錄讀不到，退回啟動參數（不保證和前任現在用的一樣）；none＝都沒有
pub(super) fn pick_handover_model(recorded: Option<String>, launched: Option<String>) -> (Option<String>, &'static str) {
    match (recorded, launched) {
        (Some(r), Some(l)) if model_series(&r).is_some() && model_series(&r) == model_series(&l) && (is_alias(&l) || strip_suffix(&l) == strip_suffix(&r)) => (Some(l), "launch_same"),
        (Some(r), _) => (Some(r), "record"),
        (None, Some(l)) => (Some(l), "launch"),
        (None, None) => (None, "none"),
    }
}

/// 喚醒用的啟動參數（含程式本身）：第一個 Claude 視窗型 profile（claude 優先），固定參數照啟動設定，
/// 名字與 `--resume <sessionId>` 由這裡補（舊的 -n／--resume／--model 之外的旗標原樣保留，模型沿用設定裡的）。
/// 名字（#2493）：`name` 是手機名單的副本、可能是舊名，不直接拿來組 -n；問 `resume_name` 出口，
/// 對話有名字就不帶 -n、`--remote-control` 用現名。回 (參數, 名字結果)：等上線、登記都要用名字結果的 `name`。
/// `projects`＝Claude 的 projects 資料夾；`cwd`＝對話檔記的資料夾
pub(crate) fn resume_argv(cfg: &LaunchConfig, projects: impl Into<crate::claude_dirs::Dirs>, cwd: Option<&str>, name: &str, sid: &str) -> Result<(Vec<String>, crate::launch::resume_name::ResumeName), String> {
    let id = crate::launch::auto_resume::claude_profile(cfg).ok_or_else(|| "這台電腦沒有可用的 Claude 啟動設定".to_string())?;
    let projects: crate::claude_dirs::Dirs = projects.into();
    let talked = crate::launch::resume::has_transcript(projects.clone(), sid, cwd);
    let rn = crate::launch::resume_name::resume_name(projects, sid, cwd, name);
    if !is_compliant(&rn.name) {
        return Err(crate::launch::resume_name::CLOSED_NAME_RULE_TEXT.to_string());
    }
    let req = crate::launch::config::LaunchReq { profile: &id, name: &rn.name, cwd: cwd.unwrap_or_default().to_string() };
    let (command, args, _) = crate::launch::config::build_spawn_spec(cfg, &req)?;
    let mut full = vec![command];
    full.extend(args);
    let model = switch::current_model(&full);
    let argv = if talked {
        switch::rewrite_args_named(&full, Some(sid), &rn.name, rn.pass_n, model.as_deref(), None)
    } else {
        switch::rewrite_args_fresh_session(&full, sid, &rn.name, model.as_deref(), None)
    };
    Ok((argv, rn))
}

/// 在 `<projects>/*/<sessionId>.jsonl` 找對話紀錄（只比對檔名＝sessionId，sessionId 先過格式），
/// 回前幾行 JSON 裡第一個 cwd 欄位。找不到、讀不了、沒有 cwd 都回 None。
pub(crate) fn find_transcript_cwd(projects: impl Into<crate::claude_dirs::Dirs>, sid: &str) -> Option<String> {
    find_transcript(projects, sid).map(|(_, c)| c)
}

/// 同上，連對話紀錄的完整路徑一起回（換班接手要告訴新視窗去讀哪個檔）。找檔走 `launch::resume::transcript_files`，
/// 這裡只挑第一個「檔頭讀得到工作資料夾」的（讀不到的略過、繼續找下一個）
pub(crate) fn find_transcript(projects: impl Into<crate::claude_dirs::Dirs>, sid: &str) -> Option<(PathBuf, String)> {
    crate::launch::resume::transcript_files(projects, sid, None).find_map(|path| first_cwd(&path).map(|c| (path, c)))
}

pub(super) fn first_cwd(path: &Path) -> Option<String> {
    use std::io::Read;
    let f = std::fs::File::open(path).ok()?;
    let rd = std::io::BufReader::new(f.take(512 * 1024));
    for line in rd.lines().take(40) {
        let Ok(line) = line else { return None };
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        if let Some(c) = v.get("cwd").and_then(Value::as_str) {
            let c = c.trim();
            if !c.is_empty() && !c.chars().any(|ch| ch.is_control()) {
                return Some(c.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::find_transcript;

    /// asn#2712：同一編號在兩個資料夾，要拿「檔頭讀得到工作資料夾」的那個，不能只看列到的第一個（兩個方向都驗）
    #[test]
    fn _2712_兩個資料夾只有一個讀得到工作資料夾_拿讀得到的那個() {
        for (good, bad) in [("a", "b"), ("b", "a")] {
            let d = tempfile::tempdir().unwrap();
            for (dir, text) in [(good, "{\"cwd\":\"/w/p\"}\n"), (bad, "{\"type\":\"summary\"}\n")] {
                std::fs::create_dir_all(d.path().join(dir)).unwrap();
                std::fs::write(d.path().join(dir).join("sid-1.jsonl"), text).unwrap();
            }
            let want = (d.path().join(good).join("sid-1.jsonl"), "/w/p".to_string());
            assert_eq!(find_transcript(d.path(), "sid-1"), Some(want), "{good}");
        }
    }
}
