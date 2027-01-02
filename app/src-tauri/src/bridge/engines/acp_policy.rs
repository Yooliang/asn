//! ACP 工作者的權限政策與錯誤分類（純函式，不碰檔案、不碰行程）。對應 engines/acp-policy.mjs、acp-errors.mjs。
//! 政策＝每個「類別」一個決定 allow／deny／ask，外加「白名單資料夾」（有路徑的寫入請求，路徑在白名單外一律拒絕）。
//!   read 讀檔搜尋思考、write 寫刪搬、execute 執行指令、network 上網（預設都是 allow）；other 分不出類別（預設 deny）。
//!   寫入以白名單資料夾（預設只有工作者自己的工作資料夾）為界；讀取不限資料夾，只擋敏感位置（登入資料、金鑰、各工具的設定，見 acp_sensitive.rs）。
//!   執行指令沒有路徑可查，敏感位置清單不是邊界：邊界只靠 agents.json 的明寫設定（要完全封閉就把 execute 與 network 都設 deny）。
use super::acp_sensitive::{extract_read_paths, extract_write_paths, param_keys, path_like_key, path_unresolvable, win_clean, file_url_has_backslash, file_url_has_mark, write_forms, write_input_hint, read_verdict, ReadCtx, ReadTool, ReadVerdict, SensitiveRoots, SENSITIVE_HOME_DIRS};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

#[path = "../../vendors/gemini/agy_steps.rs"] mod agy_steps;
#[path = "../../vendors/grok/grok_tools.rs"]
mod grok_tools;
use grok_tools::grok_helper;
pub use agy_steps::{agy_internal_read, agy_internal_write, agy_own_step_output};

pub const CATEGORIES: [&str; 5] = ["read", "write", "execute", "network", "other"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Deny,
    Ask,
}
impl Verdict {
    pub fn parse(s: &str) -> Option<Verdict> {
        match s {
            "allow" => Some(Verdict::Allow),
            "deny" => Some(Verdict::Deny),
            "ask" => Some(Verdict::Ask),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Verdict::Allow => "allow",
            Verdict::Deny => "deny",
            Verdict::Ask => "ask",
        }
    }
}

fn default_rule(c: &str) -> Verdict {
    match c {
        "read" | "write" | "execute" | "network" => Verdict::Allow,
        _ => Verdict::Deny,
    }
}

pub fn category_label(c: &str) -> &str {
    match c {
        "read" => "讀取",
        "write" => "寫入",
        "execute" => "執行指令",
        "network" => "上網",
        "other" => "其他動作",
        x => x,
    }
}

/// ACP toolCall.kind → 類別（協定的 kind：read, edit, delete, move, search, execute, think, fetch, switch_mode, other）
pub fn category_of_acp_kind(kind: &str) -> &'static str {
    match kind.to_lowercase().as_str() {
        "read" | "search" | "think" => "read",
        "edit" | "delete" | "move" => "write",
        "execute" => "execute",
        "fetch" => "network",
        _ => "other",
    }
}

// 實機看到的工具名（agy 1.5.18）：read_file（參數 Path）、run_command（CommandLine）、update_steps；列目錄與搜尋都走 run_command。
// 舊版名字（view_file、write_to_file…）一併保留
pub(super) const AGY_READ: [&str; 7] = ["read_file", "view_file", "list_dir", "find_by_name", "grep_search", "read_resource", "list_resources"];
pub(super) const AGY_WRITE: [&str; 8] = ["write_file", "edit_file", "delete_knowledge", "write_to_file", "replace_file_content", "multi_replace_file_content", "sed_file", "notebook_edit"];
// 會啟動指令、子代理、工作流程、外部工具，或把訊息、排程送出去的，都照執行類的政策
pub(super) const AGY_EXEC: [&str; 13] = [
    "run_command", "send_command_input", "command_status", "notebook_execution", "execute_browser_javascript", "run_workflow", "swarm", "invoke_subagent", "define_subagent", "manage_subagents", "send_message", "schedule", "call_mcp_tool",
];
pub(super) const AGY_NET: [&str; 9] = ["generate_image", "read_url_content", "search_web", "open_browser_url", "read_browser_page", "capture_browser_console_logs", "capture_browser_screenshot", "list_browser_pages", "get_browser_dom"];
pub(super) const AGY_INTERNAL: &[&str] = &[
    "finish", "wait", "wait_5_seconds", "ask_question", "ask_permission", "ask_custom_permission", "list_permissions", "manage_task", "update_steps", "manage_inbox", "search_marketplace", "list_plugin_accounts",
];

/// 這個工具名登記過嗎（五張表裡有）。沒登記的會用關鍵字推測類別、推不出來照執行類處理，呼叫端要記一行 log，不能默默放行
pub fn is_registered_agy_tool(name: &str) -> bool {
    let n = name.to_lowercase();
    [&AGY_READ[..], &AGY_WRITE[..], &AGY_EXEC[..], &AGY_NET[..], AGY_INTERNAL].iter().any(|t| t.contains(&n.as_str()))
}

/// agy 原生 stream-json 的工具名 → 類別。"internal"＝代理自己的內部控制（規劃、等待、結束…），一律放行。
/// 沒登記的新工具名先用關鍵字推測（寫入、網路比預設更具體）；推測不出來照執行類處理，不再當內部控制放行（呼叫端用 is_registered_agy_tool 判斷要不要記 log）
pub fn category_of_agy_tool(name: &str) -> &'static str {
    let n = name.to_lowercase();
    let n = n.as_str();
    if AGY_READ.contains(&n) {
        return "read";
    }
    if AGY_WRITE.contains(&n) {
        return "write";
    }
    if AGY_EXEC.contains(&n) {
        return "execute";
    }
    if AGY_NET.contains(&n) {
        return "network";
    }
    if AGY_INTERNAL.contains(&n) {
        return "internal";
    }
    if n.starts_with("browser_") {
        return "network";
    }
    if ["write", "edit", "replace", "delete", "remove", "move", "create", "patch", "sed_"].iter().any(|k| n.contains(k)) {
        return "write";
    }
    if ["run", "exec", "command", "shell", "terminal", "bash"].iter().any(|k| n.contains(k)) {
        return "execute";
    }
    if ["url", "web", "http", "fetch"].iter().any(|k| n.contains(k)) {
        return "network";
    }
    "execute"
}

#[derive(Clone, Debug)]
pub struct Permissions {
    pub rules: BTreeMap<&'static str, Verdict>,
    pub allow_dirs: Vec<PathBuf>,
    /// 寫入再多一層限制（可選）：有設時，寫檔的路徑還要在這些資料夾裡（同時也必須在 allow_dirs 裡）；沒設就只看 allow_dirs（#708）
    pub write_dirs: Option<Vec<PathBuf>>,
    /// 讀取不能碰的敏感位置（#2356）：工作者建立時用兩個家目錄算好放進來；None＝不檢查讀取（只有單元測試會是 None）
    pub sensitive: Option<Arc<SensitiveRoots>>,
}
impl Permissions {
    pub fn rule(&self, c: &str) -> Verdict {
        self.rules.get(c).copied().unwrap_or_else(|| self.rules.get("other").copied().unwrap_or(Verdict::Deny))
    }
}

/// 不碰檔案系統的路徑正規化：以 base 補成絕對路徑，去掉 `.` 與 `..`（對應 Node 的 path.resolve）
pub fn resolve(base: &Path, p: &str) -> PathBuf {
    let joined = if Path::new(p).is_absolute() || p.starts_with('/') || p.starts_with('\\') { PathBuf::from(p) } else { base.join(p) };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// raw：agents.json 裡的 permissions；cwd：工作者的工作資料夾（預設白名單）。回傳（政策, 提醒）
pub fn normalize_permissions(raw: Option<&Value>, cwd: &Path) -> (Permissions, Vec<String>) {
    let mut warnings = vec![];
    let empty = serde_json::Map::new();
    let src = raw.and_then(Value::as_object).unwrap_or(&empty);
    let mut rules = BTreeMap::new();
    for c in CATEGORIES {
        let mut v = default_rule(c);
        if let Some(x) = src.get(c) {
            match x.as_str().and_then(Verdict::parse) {
                Some(p) => v = p,
                None => warnings.push(format!("permissions.{c} 必須是 allow／deny／ask，收到 {x}，改用預設 {}", default_rule(c).name())),
            }
        }
        rules.insert(c, v);
    }
    for k in src.keys() {
        if !CATEGORIES.contains(&k.as_str()) && k != "allow_dirs" && k != "write_dirs" {
            warnings.push(format!("permissions.{k} 不認得，已忽略"));
        }
    }
    let listed: Vec<&Value> = src.get("allow_dirs").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
    let mut dirs: Vec<PathBuf> = if listed.is_empty() { vec![cwd.to_path_buf()] } else { listed.iter().filter_map(|d| d.as_str()).filter(|s| !s.trim().is_empty()).map(|s| resolve(cwd, s)).collect() };
    if dirs.is_empty() {
        dirs.push(cwd.to_path_buf());
    }
    let write_dirs = match src.get("write_dirs") {
        None => None,
        Some(v) => match v.as_array() {
            Some(a) => {
                let w: Vec<PathBuf> = a.iter().filter_map(|d| d.as_str()).filter(|s| !s.trim().is_empty()).map(|s| resolve(cwd, s)).collect();
                if w.is_empty() {
                    warnings.push("permissions.write_dirs 是空的，寫入一律拒絕".into());
                }
                Some(w)
            }
            None => {
                // 設錯了不能放大權限：型別不對就當空清單，寫入一律拒絕
                warnings.push("permissions.write_dirs 必須是資料夾陣列，寫入一律拒絕".into());
                Some(Vec::new())
            }
        },
    };
    (Permissions { rules, allow_dirs: dirs, write_dirs, sensitive: None }, warnings)
}

fn norm_as(p: &Path, fold_case: bool, win: bool) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = if win { win_clean(&s) } else { s };
    if fold_case { s.to_lowercase() } else { s }
}

fn norm_w(p: &Path, win: bool, mac: bool) -> String {
    norm_as(p, win || mac, win)
}

fn norm(p: &Path) -> String {
    norm_w(p, cfg!(windows), cfg!(target_os = "macos"))
}

fn within(abs: &str, dir: &str) -> bool {
    let dir = dir.trim_end_matches('/');
    abs == dir || abs.starts_with(&format!("{dir}/"))
}

const MAX_LINK_HOPS: usize = 40;

fn walk_from(joined: &Path, hops: &mut usize, win: bool) -> Option<PathBuf> {
    let mut cur = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::ParentDir => {
                if !cur.pop() {
                    cur.push("..");
                }
            }
            Component::CurDir => {}
            Component::Normal(n) => {
                if win {
                    let kept = n.to_string_lossy();
                    let kept = kept.trim_end_matches(['.', ' ']);
                    if kept.is_empty() {
                        return None;
                    }
                    cur.push(kept);
                } else {
                    cur.push(n);
                }
                match std::fs::canonicalize(&cur) {
                    Ok(r) => cur = r,
                    Err(_) if std::fs::symlink_metadata(&cur).is_ok_and(|m| m.file_type().is_symlink()) => {
                        if *hops == 0 {
                            return None;
                        }
                        *hops -= 1;
                        let target = std::fs::read_link(&cur).ok()?;
                        let abs = if target.is_absolute() { target } else { cur.parent().map(|d| d.join(&target)).unwrap_or(target) };
                        cur = walk_from(&abs, hops, win)?;
                    }
                    Err(_) => {}
                }
            }
            other => cur.push(other.as_os_str()),
        }
    }
    Some(cur)
}

fn real_walk(base: &Path, p: &str, win: bool) -> Option<PathBuf> {
    let joined = if Path::new(p).is_absolute() || p.starts_with('/') || p.starts_with('\\') { PathBuf::from(p) } else { base.join(p) };
    let mut hops = MAX_LINK_HOPS;
    walk_from(&joined, &mut hops, win)
}

fn odd_win_segment(p: &str) -> bool {
    p.split(['/', '\\']).any(|seg| !seg.is_empty() && seg != "." && seg != ".." && seg.trim_end_matches(['.', ' ']).is_empty())
}

fn real_forms(base: &Path, p: &str) -> Option<Vec<PathBuf>> {
    real_forms_as(base, p, cfg!(windows))
}

fn real_forms_as(base: &Path, p: &str, win: bool) -> Option<Vec<PathBuf>> {
    if (win && odd_win_segment(p)) || path_unresolvable(p) {
        return None;
    }
    let mut hops = MAX_LINK_HOPS;
    Some(vec![real_walk(base, p, win)?, walk_from(&resolve(base, p), &mut hops, win)?])
}

fn forms_of(raw: &str, roots: Option<&SensitiveRoots>, extra_homes: &[PathBuf]) -> Vec<String> {
    let mut homes: Vec<PathBuf> = roots.map(|r| r.home_paths().to_vec()).unwrap_or_default();
    homes.extend(extra_homes.iter().cloned());
    if homes.is_empty() {
        homes.extend(["HOME", "USERPROFILE"].iter().filter_map(|k| std::env::var_os(k)).map(PathBuf::from));
    }
    write_forms(raw, &homes, roots.map(|r| r.env_pairs()).unwrap_or(&[]))
}

pub fn inside_dirs(p: &str, dirs: &[PathBuf], base: &Path, roots: Option<&SensitiveRoots>) -> bool {
    inside_dirs_as(p, dirs, base, roots, cfg!(windows))
}

fn inside_dirs_as(p: &str, dirs: &[PathBuf], base: &Path, roots: Option<&SensitiveRoots>, win: bool) -> bool {
    inside_dirs_with(p, dirs, base, roots, win, cfg!(target_os = "macos"))
}

fn inside_dirs_with(p: &str, dirs: &[PathBuf], base: &Path, roots: Option<&SensitiveRoots>, win: bool, mac: bool) -> bool {
    forms_of(p, roots, &[]).iter().all(|f| inside_dirs_one(f, dirs, base, win, mac))
}

fn inside_dirs_one(p: &str, dirs: &[PathBuf], base: &Path, win: bool, mac: bool) -> bool {
    let literal = |x: &Path| norm_as(x, win || mac, win);
    let actual = |x: &Path| norm_as(x, win, win);
    let abs = literal(&resolve(base, p));
    let Some(forms) = real_forms_as(base, p, win) else { return false };
    dirs.iter().any(|d| {
        let dir = d.to_string_lossy();
        within(&abs, &literal(d)) && real_walk(base, &dir, win).is_some_and(|rd| forms.iter().all(|f| within(&actual(f), &actual(&rd))))
    })
}

#[derive(Clone, Debug, Default)]
pub struct Req {
    pub category: String,
    pub paths: Vec<String>,
    pub summary: String,
    /// 工具名（agy）或請求種類（ACP），只用來寫 log
    pub tool: String,
    /// 讀取類才用：單檔、列舉或遞迴搜尋
    pub read_tool: ReadTool,
    /// 不是讀取、寫入的請求：參數裡抽到的路徑（照讀取判定）
    pub scan_paths: Vec<String>,
    /// 參數的最上層欄位名（沒有值；沒抽到路徑時寫 log 用）
    pub param_keys: Vec<String>,
    pub guessed_write: bool,
}

/// 讀取沒有帶路徑時的提醒（寫進 log 的原因文字）
pub const NO_READ_PATH_NOTE: &str = "讀取請求沒有可辨識的路徑，無法檢查敏感位置";

/// 讀取請求逐一判定：回傳（擋下的原因）。沒有敏感位置清單（None）或沒有路徑時不擋
pub fn read_block_reason(roots: &SensitiveRoots, req: &Req, base: &Path) -> Option<(ReadVerdict, String)> {
    paths_block_reason(roots, &req.paths, req.read_tool, base)
}

/// 同 [`read_block_reason`]，路徑自己給（不是讀取類的工具，參數裡抽到的路徑也照讀取判定）
pub fn paths_block_reason(roots: &SensitiveRoots, paths: &[String], tool: ReadTool, base: &Path) -> Option<(ReadVerdict, String)> {
    let ctx = ReadCtx { roots, base, tool };
    paths.iter().find_map(|p| {
        let shown = redact(&clip(p, 160));
        match read_verdict(p, &ctx) {
            ReadVerdict::Allow => None,
            ReadVerdict::Sensitive => Some((ReadVerdict::Sensitive, format!("這個位置不能讀（登入資料、金鑰或設定）：{shown}"))),
            ReadVerdict::Unresolvable => Some((ReadVerdict::Unresolvable, format!("路徑無法解析，偏向不讀：{shown}"))),
        }
    })
}

/// 回傳（決定, 原因）。內部控制一律放行；寫入有路徑在白名單外就拒絕；讀取不看白名單資料夾，只擋敏感位置（#2356）。
/// 不是讀取、寫入的請求（執行、網路、分不出類別），參數裡抽得到路徑的也照讀取判定
pub fn decide(policy: &Permissions, req: &Req, base: &Path) -> (Verdict, String) {
    if req.category != "read" && req.category != "write" && !req.scan_paths.is_empty() {
        if let Some(roots) = &policy.sensitive {
            if let Some((_, why)) = paths_block_reason(roots, &req.scan_paths, req.read_tool, base) {
                return (Verdict::Deny, why);
            }
        }
    }
    if req.category == "internal" {
        return (Verdict::Allow, "內部控制".into());
    }
    let rule = policy.rule(&req.category);
    if req.category == "read" {
        if let Some(roots) = &policy.sensitive {
            if req.paths.is_empty() {
                return (rule, format!("{}的政策是 {}（{NO_READ_PATH_NOTE}；欄位：{}）", category_label(&req.category), rule.name(), req.param_keys.join("、")));
            }
            if let Some((_, why)) = read_block_reason(roots, req, base) {
                return (Verdict::Deny, why);
            }
        }
    }
    if req.category == "write" {
        if let Some(out) = req.paths.iter().find(|p| real_forms(base, p).is_none()) {
            return (Verdict::Deny, format!("路徑的位置解不開（經過的捷徑或特殊寫法），沒有放行：{}", redact(out)));
        }
        if let Some(out) = req.paths.iter().find(|p| !inside_dirs(p, &policy.allow_dirs, base, policy.sensitive.as_deref())) {
            let hint = if file_url_has_mark(out) {
                "；網址裡有 # 或 ?，請改用 %23、%3F，或直接寫路徑"
            } else if file_url_has_backslash(out) {
                "；網址裡有反斜線，請改用斜線或直接寫路徑"
            } else {
                ""
            };
            return (Verdict::Deny, format!("路徑在白名單資料夾之外：{}{hint}", redact(out)));
        }
        if req.paths.is_empty() && !req.param_keys.is_empty() && !req.tool.eq_ignore_ascii_case("delete_knowledge") && !(req.guessed_write && !write_input_hint(&req.param_keys)) && policy.write_dirs.is_none() && rule == Verdict::Allow {
            return (Verdict::Ask, "寫入沒有取到路徑，沒有放行，請本人確認".into());
        }
        if let Some(wd) = &policy.write_dirs {
            if req.paths.is_empty() {
                return (Verdict::Deny, "有設可寫入的資料夾，但這次寫入沒有帶路徑，拒絕".into());
            }
            if let Some(out) = req.paths.iter().find(|p| !inside_dirs(p, wd, base, policy.sensitive.as_deref())) {
                return (Verdict::Deny, format!("路徑不在可寫入的資料夾裡：{}", redact(out)));
            }
        }
    }
    (rule, format!("{}的政策是 {}", category_label(&req.category), rule.name()))
}

// ---- agy 自己各段對話的資料夾（#608、#2351）----

/// agy 用的使用者資料夾：它的環境裡的 USERPROFILE，再來 HOME，都沒有就用這台電腦的
pub fn agy_user_home(env: &[(String, String)]) -> PathBuf {
    let get = |n: &str| env.iter().find(|(k, v)| k.eq_ignore_ascii_case(n) && !v.trim().is_empty()).map(|(_, v)| PathBuf::from(v));
    get("USERPROFILE").or_else(|| get("HOME")).unwrap_or_else(crate::identity::home_dir)
}

/// agy 存各段對話資料夾的地方：`<家>/.gemini/antigravity-cli/brain`
pub fn agy_brain(user_home: &Path) -> PathBuf {
    user_home.join(".gemini").join("antigravity-cli").join("brain")
}

/// 對話編號長得像編號（英數與 -、_，最多 100 字）才算，免得拼出 `..` 之類跑到別處
pub fn valid_conv_id(sid: &str) -> bool {
    !sid.is_empty() && sid.len() <= 100 && sid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// 解析成實際位置：最深一層存在的上層用 canonicalize 解開捷徑與 junction，還不存在的部分接在後面（resolve 已去掉 `.`、`..`）
pub fn real_path(base: &Path, p: &str) -> Option<PathBuf> {
    super::acp_sensitive::real_path_std(&resolve(base, p))
}

pub fn no_path_note(req: &Req) -> Option<String> {
    (req.category == "write" && req.paths.is_empty()).then(|| {
        let keys: Vec<&str> = req.param_keys.iter().map(|k| if path_like_key(k) { "（路徑形的欄位名）" } else { k.as_str() }).collect();
        format!("寫入請求沒有取到路徑：工具 {}；欄位 {}", redact(&req.tool), keys.join("、"))
    })
}

/// 寫入的路徑解析成實際位置後，是不是都在 brain 底下「某一段對話的資料夾」裡的檔：`brain/<合法編號>/<檔>`（含 scratch）。
/// 為什麼不只限 scratch、也不只限目前這段：agy 會把分析檔寫在對話資料夾本身，換班或重開後的新一段也要能改舊段寫的文件。
/// 不算：直接寫在 `brain/` 底下的檔、對話資料夾本身、任一段的 `.system_generated/`（agy 自己的內部資料）、brain 以外的地方。
/// brain 一定要已經存在；路徑先解開捷徑與 junction 再比，所以經捷徑跳出 brain（或跳進 `.system_generated`）的一律不算
pub fn inside_agy_conv_dir(paths: &[String], brain: &Path, base: &Path) -> bool {
    let Ok(real_brain) = std::fs::canonicalize(brain) else { return false };
    let root = norm(&real_brain);
    let prefix = format!("{}/", root.trim_end_matches('/'));
    !paths.is_empty()
        && paths.iter().all(|p| {
            let Some(r) = real_path(base, p) else { return false };
            let n = norm(&r);
            let Some(rest) = n.strip_prefix(&prefix) else { return false };
            let mut parts = rest.split('/');
            let (Some(id), Some(first)) = (parts.next(), parts.next()) else { return false };
            // Windows 會吃掉名字尾巴的點與空白（`.system_generated.` 開到同一個資料夾），先去掉再比
            let first = first.trim_end_matches(['.', ' ']);
            valid_conv_id(id) && !first.is_empty() && !first.eq_ignore_ascii_case(".system_generated")
        })
}

/// 使用者資料夾底下放登入資料、金鑰、對話記錄的地方：寫到這些地方算真的越權，整輪中止，不給它換位置再試（#608）。
/// 清單（SENSITIVE_HOME_DIRS）與讀取共用，只定義在 acp_sensitive.rs；roots 帶著環境變數指定的位置（解析與讀取同一份）
pub fn sensitive_write(paths: &[String], user_home: &Path, base: &Path, roots: Option<&SensitiveRoots>) -> bool {
    sensitive_write_as(paths, user_home, base, roots, cfg!(windows))
}

fn sensitive_write_as(paths: &[String], user_home: &Path, base: &Path, roots: Option<&SensitiveRoots>, win: bool) -> bool {
    sensitive_write_with(paths, user_home, base, roots, win, cfg!(target_os = "macos"))
}

fn sensitive_write_with(paths: &[String], user_home: &Path, base: &Path, roots: Option<&SensitiveRoots>, win: bool, mac: bool) -> bool {
    let real_home = std::fs::canonicalize(user_home).unwrap_or_else(|_| user_home.to_path_buf());
    let homes = [user_home.to_path_buf(), real_home.clone()];
    paths.iter().any(|raw| forms_of(raw, roots, &homes).iter().any(|p| sensitive_one(p, user_home, &real_home, base, roots, win, mac)))
}

fn sensitive_one(p: &str, user_home: &Path, real_home: &Path, base: &Path, roots: Option<&SensitiveRoots>, win: bool, mac: bool) -> bool {
    let mut cands = vec![resolve(base, p)];
    cands.extend(real_path(base, p));
    let Some(walked) = real_forms_as(base, p, win) else { return true };
    cands.extend(walked);
    cands.iter().any(|c| {
        if roots.is_some_and(|s| s.env_write_hit(c, win || mac) || s.hardlink_hit(c)) {
            return true;
        }
        let r = norm_w(c, win, mac);
        let r = r.trim_start_matches("//?/");
        SENSITIVE_HOME_DIRS.iter().any(|d| {
            [real_home, user_home].iter().any(|h| {
                let h = norm_w(&h.join(d), win, mac);
                let h = h.trim_start_matches("//?/").trim_end_matches('/').to_string();
                r == h || r.starts_with(&format!("{h}/"))
            })
        })
    })
}

// ---- 摘要（要寄給人看的，不含機密）----

const MASK: &str = "［已遮蔽］";

fn redact_rules() -> &'static [(regex::Regex, &'static str)] {
    static RULES: std::sync::OnceLock<Vec<(regex::Regex, &'static str)>> = std::sync::OnceLock::new();
    RULES.get_or_init(|| {
        let val = r#"(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'&#,;)]+)"#;
        let list: Vec<(String, &'static str)> = vec![
            (r"(?i)(^|[^a-z0-9+.-])([a-z][a-z0-9+.-]{0,19}://)[^/\s:@]*:[^/\s@]*@".into(), "${1}${2}［已遮蔽］@"),
            (format!(r#"(?i)(authorization["']?[ \t]*[=:][ \t]*)(?:(?:bearer|basic)[ \t]+)?{val}"#), "${1}［已遮蔽］"),
            (r#"(?i)(?-u:\b)bearer[ \t]+[^\s"'`]+"#.into(), "［已遮蔽］"),
            (format!(r#"(?i)((?:(?:api[_-]?key|token|secret|password|passwd|passphrase|credential|signature)[A-Za-z0-9_-]{{0,40}}["']?[ \t]*[=:]|key["']?[ \t]*=)[ \t]*){val}"#), "${1}［已遮蔽］"),
            (r"(?i)(^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})".into(), "${1}［已遮蔽］"),
        ];
        list.into_iter().map(|(p, r)| (regex::Regex::new(&p).expect("遮蔽規則"), r)).collect()
    })
}

pub fn redact(s: &str) -> String {
    let mut t = std::borrow::Cow::Borrowed(s);
    for (re, rep) in redact_rules() {
        if let std::borrow::Cow::Owned(n) = re.replace_all(&t, *rep) {
            t = std::borrow::Cow::Owned(n);
        }
    }
    t.into_owned()
}

pub(super) fn clip(s: &str, n: usize) -> String {
    let t = redact(s);
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() > n { format!("{}…", t.chars().take(n).collect::<String>()) } else { t.to_string() }
}

fn uniq(v: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// ACP session/request_permission 的 params → 請求摘要
pub fn describe_acp_request(params: &Value) -> Req {
    let tc = params.get("toolCall").cloned().unwrap_or(Value::Null);
    let category = category_of_acp_kind(tc.get("kind").and_then(Value::as_str).unwrap_or(""));
    let mut paths: Vec<String> = tc.get("locations").and_then(Value::as_array).into_iter().flatten().filter_map(|l| l.get("path").and_then(Value::as_str)).map(String::from).collect();
    let helper = grok_helper(&tc);
    let category = if helper.is_some() { "execute" } else { category };
    for k in ["path", "file_path", "filePath"] {
        if let Some(p) = tc.pointer(&format!("/rawInput/{k}")).and_then(Value::as_str) {
            paths.push(p.to_string());
        }
    }
    // 讀取：參數裡所有像路徑的字串（含陣列、巢狀）都要逐一判定，不只認固定幾個欄位
    if category == "read" {
        if let Some(raw) = tc.get("rawInput") {
            paths.extend(extract_read_paths(raw));
        }
    }
    if category == "write" {
        if let Some(raw) = tc.get("rawInput") {
            paths.extend(extract_write_paths(raw));
        }
        if let Some(shown) = tc.get("content") {
            paths.extend(extract_write_paths(shown));
        }
    }
    paths.retain(|p| !p.is_empty());
    let cmd = match tc.pointer("/rawInput/command") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
        _ => String::new(),
    };
    let title = tc.get("title").and_then(Value::as_str).unwrap_or("");
    let paths = uniq(paths);
    let what = if let Some(h) = helper {
        h
    } else if !cmd.is_empty() {
        format!("指令：{}", clip(&cmd, 160))
    } else if let Some(p) = paths.first() {
        format!("檔案：{}", clip(p, 160))
    } else if !title.is_empty() {
        clip(title, 160)
    } else {
        "（沒有說明）".into()
    };
    let kind = tc.get("kind").and_then(Value::as_str).unwrap_or("");
    let scan_paths = if category != "read" && category != "write" { tc.get("rawInput").map(extract_read_paths).unwrap_or_default() } else { vec![] };
    let param_keys = tc.get("rawInput").map(param_keys).unwrap_or_default();
    Req { category: category.into(), paths, summary: format!("{}：{what}", category_label(category)), tool: kind.into(), read_tool: ReadTool::of_acp_kind(kind), scan_paths, param_keys, guessed_write: false }
}

/// agy tool_info.parameters → 路徑與摘要
pub fn describe_agy_tool(tool_name: &str, parameters: Option<&Value>) -> Req {
    let category = category_of_agy_tool(tool_name);
    let empty = serde_json::Map::new();
    let p = parameters.and_then(Value::as_object).unwrap_or(&empty);
    let mut paths: Vec<String> = p
        .iter()
        .filter(|(k, v)| {
            let l = k.to_lowercase();
            ["path", "file", "dir", "target"].iter().any(|w| l.contains(w)) && v.as_str().map(|s| !s.is_empty()).unwrap_or(false)
        })
        .filter_map(|(_, v)| v.as_str().map(String::from))
        .collect();
    // 讀取：所有字串值（含陣列、巢狀）裡像路徑的都要逐一判定
    if category == "read" {
        if let Some(v) = parameters {
            paths.extend(extract_read_paths(v));
        }
    }
    if category == "write" {
        if let Some(v) = parameters {
            paths.extend(extract_write_paths(v));
        }
    }
    let paths = uniq(paths);
    let cmd = p.get("CommandLine").or_else(|| p.get("command")).and_then(Value::as_str).unwrap_or("");
    let what = if !cmd.is_empty() {
        format!("指令：{}", clip(cmd, 160))
    } else if let Some(x) = paths.first() {
        format!("檔案：{}", clip(x, 160))
    } else {
        clip(tool_name, 60)
    };
    // 不是讀取、寫入的工具（含沒登記的、會呼叫外部工具的）：參數裡抽得到路徑就照讀取判定。登記過的純狀態更新不碰檔案，不掃
    let scan_paths = if category != "read" && category != "write" && !(category == "internal" && is_registered_agy_tool(tool_name)) { parameters.map(extract_read_paths).unwrap_or_default() } else { vec![] };
    let param_keys = parameters.map(param_keys).unwrap_or_default();
    let guessed_write = category == "write" && !is_registered_agy_tool(tool_name);
    Req { category: category.into(), paths, summary: format!("{}：{what}", category_label(category)), tool: tool_name.into(), read_tool: ReadTool::of_agy(&tool_name.to_lowercase()), scan_paths, param_keys, guessed_write }
}

// ---- 錯誤分類 ----

fn has_word(t: &str, w: &str) -> bool {
    let b = t.as_bytes();
    let mut from = 0;
    while let Some(i) = t[from..].find(w) {
        let s = from + i;
        let e = s + w.len();
        let before = s == 0 || !b[s - 1].is_ascii_alphanumeric();
        let after = e >= b.len() || !b[e].is_ascii_alphanumeric();
        if before && after {
            return true;
        }
        from = s + 1;
        while from < t.len() && !t.is_char_boundary(from) {
            from += 1;
        }
    }
    false
}

/// 引擎回報的錯誤字串分成「沒登入」「額度用完」兩類。先判額度：「Quota exceeded… check your plan and billing」不該被當成登入問題
pub fn classify_failure(text: &str) -> Option<&'static str> {
    let t = text.to_lowercase();
    let squeezed = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let quota = squeezed.contains("quota")
        || ["rate limit", "rate-limit", "ratelimit", "rate_limit"].iter().any(|k| squeezed.contains(k))
        || squeezed.contains("resource_exhausted")
        || squeezed.contains("resource exhausted")
        || squeezed.contains("too many requests")
        || has_word(&squeezed, "429")
        || squeezed.contains("usage limit")
        || squeezed.contains("limit exceeded")
        || squeezed.contains("exceeded your")
        || squeezed.contains("out of credits")
        || squeezed.contains("extra usage")
        || (squeezed.contains("allowance") && squeezed.contains("reached"))
        || (squeezed.contains("reached today's") && squeezed.contains("limit"))
        || out_of_balance(text)
        || squeezed.contains("額度");
    if quota {
        return Some("quota");
    }
    let auth = ["not logged in", "not loggedin", "not signed in", "not signedin", "authenticat", "unauthori", "oauth", "invalid_grant", "invalid grant", "invalid api key", "invalid_api_key", "請登入", "尚未登入", "登入失效"].iter().any(|k| squeezed.contains(k))
        || ["login", "log in", "sign in", "credential", "credentials"].iter().any(|k| {
            let mut from = 0;
            while let Some(i) = squeezed[from..].find(k) {
                let e = from + i + k.len();
                if e >= squeezed.len() || !squeezed.as_bytes()[e].is_ascii_alphanumeric() {
                    return true;
                }
                from = from + i + 1;
            }
            false
        })
        || squeezed.contains("auth required")
        || ["api key not valid", "api_key_invalid", "api key expired"].iter().any(|k| squeezed.contains(k))
        || squeezed.contains("authorization required")
        || ["token expired", "token has expired", "token invalid", "token has invalid"].iter().any(|k| squeezed.contains(k))
        || has_word(&squeezed, "401");
    if auth {
        return Some("auth");
    }
    None
}

pub fn is_network_error(text: &str) -> bool {
    classify_failure(text).is_none() && says_network(text)
}

fn only_cut_off(text: &str) -> bool {
    let t = text.to_lowercase();
    let refused = ["invalid_grant", "unauthori", "401"].iter().any(|k| t.contains(k));
    t.contains("still signed in and will recover") || !refused && t.contains("oauth") && says_network(&t)
}

pub(super) fn says_network(text: &str) -> bool {
    let t = text.to_lowercase();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    [
        "wsarecv",
        "wsasend",
        "connection reset",
        "connection refused",
        "connection aborted",
        "connection closed",
        "a connection attempt failed",
        "an existing connection was forcibly closed",
        "broken pipe",
        "econnreset",
        "econnaborted",
        "etimedout",
        "i/o timeout",
        "no such host",
        "tls handshake",
        "unexpected eof",
        "dial tcp",
        "network is unreachable",
        "temporary failure in name resolution",
    ]
    .iter()
    .any(|k| t.contains(k))
}

/// 上游回了 5xx 加一整頁 HTML 錯誤頁（#1366、#1673）：兩個特徵都要有才算，回那個狀態碼。
/// 只看 502 這個數字會誤認（例如內容剛好提到 502）。真實的前綴：`API error (attempt 1): request failed (code 502): HTML response`。
/// 這類是上游暫時出錯，值得自動再試一次（見 acp_worker）；逾時、內容過濾、驗證錯誤都不是
pub fn upstream_5xx(why: &str) -> Option<u16> {
    if !why.to_lowercase().contains("html response") {
        return None;
    }
    why.match_indices("(code ").find_map(|(i, m)| {
        let digits: String = why[i + m.len()..].chars().take(4).collect();
        let (code, rest) = digits.split_at(digits.char_indices().nth(3).map(|(j, _)| j).unwrap_or(digits.len()));
        (code.len() == 3 && code.starts_with('5') && code.bytes().all(|b| b.is_ascii_digit()) && rest.starts_with(')')).then(|| code.parse().ok()).flatten()
    })
}

/// 帶分類的錯誤。code：auth／quota／timeout／crash／violation／agent／stopped
#[derive(Clone, Debug)]
pub struct WorkerError {
    pub code: &'static str,
    pub message: String,
    pub spawn_failed: bool,
    pub summary: Option<String>,
    pub had_steps: bool,
    pub redirect: Option<String>,
    pub reread: Option<String>,
    pub service_down: bool,
}
impl WorkerError {
    pub fn new(code: &'static str, message: impl Into<String>) -> WorkerError {
        WorkerError { code, message: message.into(), spawn_failed: false, summary: None, had_steps: false, redirect: None, reread: None, service_down: false }
    }
    pub fn classify(text: &str, fallback: &'static str, message: impl Into<String>) -> WorkerError {
        let code = classify_failure(text).unwrap_or(fallback);
        WorkerError { service_down: code == "auth" && only_cut_off(text), ..WorkerError::new(code, message) }
    }
    pub fn needs_login(&self) -> bool {
        self.code == "auth" && !self.service_down
    }
    pub fn may_be_offline(&self) -> bool {
        self.service_down || is_network_error(&self.message) || upstream_5xx(&self.message).is_some()
    }
}

pub fn out_of_balance(text: &str) -> bool {
    let t = text.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    ["credit balance is too low", "insufficient balance", "insufficient_balance", "insufficient credit"].iter().any(|k| t.contains(k))
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_shapes;
#[cfg(test)]
mod tests_win;
#[cfg(test)]
mod tests_url;
#[cfg(test)]
mod tests_abs;
#[cfg(test)]
#[path = "../../vendors/grok/grok_acp_policy_tests.rs"] mod tests_grok;
#[cfg(test)]
mod tests_steps;
