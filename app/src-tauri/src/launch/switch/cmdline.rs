//! 命令列的純邏輯：依 Windows 規則切開、判斷是不是 Claude、取出與改寫 --model／--resume／-n 等參數。
use super::*;

// ---------------------------------------------------------------- 純邏輯：命令列

/// 依 Windows 的 CommandLineToArgvW 規則切開命令列（引號、反斜線連續字元、`""` 規則）。
pub(crate) fn parse_cmdline(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let n = chars.len();
    let mut out = Vec::new();
    let mut i = 0;
    // 第一個參數（程式路徑）規則較單純：有引號就取到下一個引號，否則取到空白，反斜線不當跳脫
    while i < n && (chars[i] == ' ' || chars[i] == '\t') {
        i += 1;
    }
    if i >= n {
        return out;
    }
    let mut first = String::new();
    if chars[i] == '"' {
        i += 1;
        while i < n && chars[i] != '"' {
            first.push(chars[i]);
            i += 1;
        }
        if i < n {
            i += 1;
        }
    } else {
        while i < n && chars[i] != ' ' && chars[i] != '\t' {
            first.push(chars[i]);
            i += 1;
        }
    }
    out.push(first);
    loop {
        while i < n && (chars[i] == ' ' || chars[i] == '\t') {
            i += 1;
        }
        if i >= n {
            break;
        }
        let mut arg = String::new();
        let mut in_quote = false;
        while i < n {
            let c = chars[i];
            if c == '\\' {
                let mut bs = 0;
                while i < n && chars[i] == '\\' {
                    bs += 1;
                    i += 1;
                }
                if i < n && chars[i] == '"' {
                    arg.extend(std::iter::repeat('\\').take(bs / 2));
                    if bs % 2 == 1 {
                        arg.push('"');
                        i += 1;
                    }
                    // 偶數個反斜線：引號本身留給下一輪當作開關
                } else {
                    arg.extend(std::iter::repeat('\\').take(bs));
                }
                continue;
            }
            if c == '"' {
                if in_quote && i + 1 < n && chars[i + 1] == '"' {
                    arg.push('"');
                    i += 2;
                    continue;
                }
                in_quote = !in_quote;
                i += 1;
                continue;
            }
            if !in_quote && (c == ' ' || c == '\t') {
                break;
            }
            arg.push(c);
            i += 1;
        }
        out.push(arg);
    }
    out
}

pub(crate) fn exe_stem(p: &str) -> String {
    let base = p.rsplit(['\\', '/']).next().unwrap_or(p).to_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// 程式本身佔幾個參數：`claude.exe` 是 1；`node [旗標…] cli.js` 要連腳本一起算。
pub(crate) fn program_len(args: &[String]) -> usize {
    if args.is_empty() {
        return 0;
    }
    let stem = exe_stem(&args[0]);
    if stem == "node" || stem == "bun" {
        let mut i = 1;
        while i < args.len() && args[i].starts_with('-') {
            i += 1;
        }
        return (i + 1).min(args.len());
    }
    1
}

/// 這條命令列看起來是不是 Claude Code 本體（守門：不是就不碰）。
pub(crate) fn looks_like_claude(args: &[String]) -> bool {
    let Some(first) = args.first() else { return false };
    let stem = exe_stem(first);
    if stem == "claude" {
        return true;
    }
    if stem == "node" || stem == "bun" {
        return args[1..program_len(args)].iter().any(|a| a.to_lowercase().contains("claude"));
    }
    false
}

/// 外殼包著的 Claude（#622）：`powershell`／`pwsh` 的 `-Command`（或 `-c`）、`cmd` 的 `/c`（或 `/k`）後面，第一個指令是 claude（或 claude.exe 的完整路徑）。
/// 只用來決定對照表記的種類，不改使用者的啟動設定；守門（要不要碰這個程序）仍用 [`looks_like_claude`]，不放寬。
/// `cd x; claude` 不算：第一個指令不是 claude。
pub(crate) fn wraps_claude(args: &[String]) -> bool {
    let Some(first) = args.first() else { return false };
    let flags: &[&str] = match exe_stem(first).as_str() {
        "powershell" | "pwsh" => &["-command", "-c"],
        "cmd" => &["/c", "/k"],
        _ => return false,
    };
    let Some(at) = args.iter().skip(1).position(|a| flags.contains(&a.to_lowercase().as_str())) else { return false };
    let script = args[at + 2..].join(" ");
    first_command(&script).is_some_and(|c| exe_stem(&c) == "claude")
}

/// 一段指令字串的第一個指令：略過開頭的呼叫符號 `&`，引號包住的整段算一個（路徑可含空白），沒引號的到空白或分號為止
pub(super) fn first_command(script: &str) -> Option<String> {
    let t = script.trim_start().trim_start_matches('&').trim_start();
    let mut chars = t.chars();
    let first = chars.next()?;
    if first == '"' || first == '\'' {
        let rest: String = chars.collect();
        return rest.find(first).map(|i| rest[..i].to_string()).filter(|c| !c.is_empty());
    }
    let end = t.find(|c: char| c.is_whitespace() || c == ';').unwrap_or(t.len());
    Some(t[..end].to_string()).filter(|c| !c.is_empty())
}

pub(crate) fn current_model(args: &[String]) -> Option<String> {
    value_before_dashes(args, "--model")
}

pub(crate) fn current_effort(args: &[String]) -> Option<String> {
    value_before_dashes(args, "--effort").filter(|e| valid_effort(e))
}

fn value_before_dashes(args: &[String], flag: &str) -> Option<String> {
    let rest = &args[program_len(args).min(args.len())..];
    let eq = format!("{flag}=");
    let mut found = None;
    let mut i = 0;
    while i < rest.len() {
        let a = &rest[i];
        if a == "--" {
            break;
        }
        if a == flag {
            if let Some(v) = rest.get(i + 1) {
                found = Some(v.clone());
                i += 2;
                continue;
            }
        } else if let Some(v) = a.strip_prefix(&eq) {
            found = Some(v.to_string());
        }
        i += 1;
    }
    found.filter(|v| !v.is_empty())
}

pub(crate) const EFFORT_LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

pub(crate) fn valid_effort(e: &str) -> bool {
    EFFORT_LEVELS.contains(&e)
}

pub(crate) fn with_effort(argv: Vec<String>, effort: &str) -> Vec<String> {
    let plen = program_len(&argv).min(argv.len());
    let mut out: Vec<String> = argv[..plen].to_vec();
    out.extend(["--effort".to_string(), effort.to_string()]);
    let mut i = plen;
    while i < argv.len() {
        match argv[i].as_str() {
            "--" => {
                out.extend(argv[i..].iter().cloned());
                break;
            }
            "--effort" => i += 2,
            a if a.starts_with("--effort=") => i += 1,
            _ => {
                out.push(argv[i].clone());
                i += 1;
            }
        }
    }
    out
}

pub(crate) fn last_flag_value(args: &[String], names: &[&str], eq_prefix: &str) -> Option<String> {
    let mut found = None;
    let mut i = 1;
    while i < args.len() {
        let a = &args[i];
        if names.contains(&a.as_str()) {
            if let Some(v) = args.get(i + 1) {
                found = Some(v.clone());
            }
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix(eq_prefix) {
            found = Some(v.to_string());
        }
        i += 1;
    }
    found.filter(|v| !v.is_empty())
}

/// 模型名稱可接受的字元（別名如 opus、完整名稱如 claude-opus-4-5、帶 [1m] 之類後綴）。
pub(crate) fn valid_model(m: &str) -> bool {
    !m.is_empty()
        && m.chars().count() <= 64
        && !m.starts_with('-')
        && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '[' | ']' | '-' | '/'))
}

pub(crate) const REMOTE_CONTROL_FLAG: &str = "--remote-control";

pub(crate) const REPLACED_VALUE_FLAGS: [&str; 4] = ["--model", "-n", "--name", "--session-id"];

pub(crate) fn rewrite_args(args: &[String], session_id: &str, name: &str, model: &str) -> Vec<String> {
    rewrite_args_opts(args, Some(session_id), name, Some(model), None)
}

/// `rewrite_args` 的通用版（遠端管理夥伴視窗用）：session_id＝None 不接續（開新對話）；model＝None 不指定模型；
/// prompt＝Some 時，原本 `--` 之後的內容丟掉，換成 `-- <prompt>`（第一句話）。其餘行為與 `rewrite_args` 完全相同。
pub(crate) fn rewrite_args_opts(args: &[String], session_id: Option<&str>, name: &str, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    rewrite_args_named(args, session_id, name, true, model, prompt)
}

/// `rewrite_args_opts` 加一個開關：`pass_n`＝false 時不帶 `-n`（接回一位對話本來就有名字的夥伴，見 launch/resume_name.rs，#2493）。
/// 舊命令列的 `--remote-control <值>` 也一併換成目前的名字（值是開窗當時的名字，改名後就是舊名）；名字是空的就原樣不動。
/// 這是唯一拼 `-n` 的地方（接回路徑另有 resume_name::apply_to_args 只做「換值或拿掉」，不從存檔名新增）
pub(crate) fn rewrite_args_named(args: &[String], session_id: Option<&str>, name: &str, pass_n: bool, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    rewrite_args_with(args, session_id.map(|sid| ("--resume", sid)), name, pass_n, model, prompt)
}

/// 換班開新視窗用（#2898）：開一段全新的對話，並事先指定它的對話編號（`--session-id <new_session_id>`），這樣開窗前就能登記「這段對話是哪一位」。
/// 舊命令列的 --resume／-r／--continue／-c／--fork-session／--session-id（含等號寫法）全部清掉，結果恰好一個 `--session-id`，位置就是 `--resume` 原本插的地方；
/// 其餘行為（-n、--model、prompt、--remote-control）與 `rewrite_args_opts` 相同
pub(crate) fn rewrite_args_fresh_session(args: &[String], new_session_id: &str, label: &str, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    rewrite_args_with(args, Some(("--session-id", new_session_id)), label, true, model, prompt)
}

/// `rewrite_args_named` 與 `rewrite_args_fresh_session` 共用的本體：`session`＝要插在 `-n` 後面的（旗標, 對話編號）
fn rewrite_args_with(args: &[String], session: Option<(&str, &str)>, label: &str, pass_n: bool, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    let name = label;
    let plen = program_len(args).min(args.len());
    let rest = &args[plen..];
    // 保險層：名字不合規則就不帶 -n（入口另有檢查，這裡擋住漏網的呼叫）
    let name_ok = name.is_empty() || crate::bridge::name_gate::is_compliant(name);
    if !name_ok {
        elog!("[重組參數] 名字不合規則，不帶 -n，--remote-control 保留舊值");
    }
    let pass_n = pass_n && name_ok;
    let mut kept: Vec<String> = Vec::new();
    let mut i = 0;
    while i < rest.len() {
        let a = rest[i].as_str();
        if a == "--" {
            kept.extend(rest[i..].iter().cloned());
            break;
        }
        if !name.is_empty() && crate::bridge::name_gate::is_compliant(name) {
            if a == "--remote-control" {
                kept.extend([REMOTE_CONTROL_FLAG.to_string(), name.to_string()]);
                i += if rest.get(i + 1).is_some_and(|v| !v.starts_with('-')) { 2 } else { 1 };
                continue;
            }
            if a.starts_with("--remote-control=") {
                kept.extend([REMOTE_CONTROL_FLAG.to_string(), name.to_string()]);
                i += 1;
                continue;
            }
        }
        match a {
            a if REPLACED_VALUE_FLAGS.contains(&a) => {
                i += if i + 1 < rest.len() { 2 } else { 1 };
                continue;
            }
            "--resume" | "-r" => {
                i += 1;
                if i < rest.len() && !rest[i].starts_with('-') {
                    i += 1;
                }
                continue;
            }
            "--continue" | "-c" | "--fork-session" => {
                i += 1;
                continue;
            }
            _ => {}
        }
        if a.starts_with("--model=") || a.starts_with("--name=") || a.starts_with("--resume=") || a.starts_with("--session-id=") {
            i += 1;
            continue;
        }
        kept.push(rest[i].clone());
        i += 1;
    }
    let mut out: Vec<String> = args[..plen].to_vec();
    if !name.is_empty() && pass_n {
        out.push("-n".into());
        out.push(name.into());
    }
    if let Some((flag, sid)) = session {
        out.push(flag.into());
        out.push(sid.into());
    }
    if let Some(m) = model {
        out.push("--model".into());
        out.push(m.into());
    }
    if let Some(p) = prompt {
        if let Some(i) = kept.iter().position(|a| a == "--") {
            kept.truncate(i);
        }
        kept.push("--".into());
        kept.push(p.into());
    }
    out.extend(kept);
    out
}

/// 閒置判斷：只有工作階段記錄的 status 明確是 idle 才算（缺欄位、busy、waiting 一律不算）。
pub(crate) fn is_idle(status: Option<&str>) -> bool {
    status.map(|s| s.trim().eq_ignore_ascii_case("idle")).unwrap_or(false)
}

/// 工作資料夾正規化：去掉 Windows 的 \\?\ 前綴與尾端斜線（磁碟根目錄 C:\ 保留）。比對用，不改大小寫
pub(crate) fn normalize_cwd(p: &str) -> String {
    let t = p.trim().trim_start_matches(r"\\?\");
    let trimmed = t.trim_end_matches(['\\', '/']);
    // 只剩磁碟機代號（C:）＝根目錄，補回一條斜線
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        return format!("{trimmed}\\");
    }
    trimmed.to_string()
}

fn manual_command_windows(cwd: &str, argv: &[String]) -> String {
    let path = std::env::var("PATH").ok();
    let dir = local::ps_quote(cwd);
    let run = match local::ps_run(argv, path.as_deref(), &|p| p.is_file(), false) {
        local::PsRun::Process(lines) => format!("{}; $psi.WorkingDirectory = {dir}; [Diagnostics.Process]::Start($psi).WaitForExit()", lines.join("; ")),
        local::PsRun::Call(call) => call,
    };
    format!("Set-Location -LiteralPath {dir}; {run}")
}

pub(crate) fn manual_command_for(os: &str, cwd: &str, argv: &[String], config_dir: Option<&Path>) -> String {
    let dir = config_dir.map(|d| d.to_string_lossy().into_owned());
    if os == "windows" {
        let env = dir.map(|d| format!("$env:CLAUDE_CONFIG_DIR = {}; ", local::ps_quote(&d))).unwrap_or_default();
        return format!("{env}{}", manual_command_windows(cwd, argv));
    }
    let quote = crate::launch::profiles::shell_quote;
    let env = dir.map(|d| format!("CLAUDE_CONFIG_DIR={} ", quote(&d))).unwrap_or_default();
    let call = argv.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ");
    format!("cd {} && {env}{call}", quote(cwd))
}

pub(crate) fn manual_command_here(cwd: &str, argv: &[String], config_dir: Option<&Path>) -> String {
    manual_command_for(std::env::consts::OS, cwd, argv, config_dir)
}

pub(crate) fn decoded_ps_command(line: &str) -> Option<String> {
    let args = parse_cmdline(line);
    let i = args.iter().position(|a| a.eq_ignore_ascii_case("-EncodedCommand"))?;
    let enc = args.get(i + 1)?;
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(enc).ok()?;
    let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&u).ok()
}

/// 這條命令列是不是 ASN 自己開視窗時用的承載 PowerShell（-NoExit -EncodedCommand，腳本裡有結束提示）。
pub(crate) fn is_asn_host_cmdline(line: &str) -> bool {
    decoded_ps_command(line).is_some_and(|s| s.contains("[ASN] 程式已結束"))
}
