//! 開視窗用的腳本與命令列：PowerShell 腳本、Windows 命令列引號、終端服務（mux）的包裝命令、視窗啟動參數。
use super::*;

/// PowerShell 單引號字串（內部單引號加倍），整串都是字面值，不會展開 $ 或反引號。
#[cfg_attr(not(windows), allow(dead_code))]
pub(in crate::launch) fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        out.push(c);
        // PowerShell 把彎單引號 U+2018、U+2019、U+201A、U+201B 也當單引號：路徑或訊息裡有它們也要加倍，否則字串會提前結束
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// 去掉 Windows 的長路徑前綴（canonicalize 會加）；不少 CLI 對它處理不一致，工作資料夾也會被當成不同的專案路徑。
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn strip_verbatim_prefix(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    p.strip_prefix(r"\\?\").unwrap_or(p).to_string()
}

/// 視窗裡實際執行的腳本：設標題、跑指令、指令結束後印出結束碼並停住，讓錯誤訊息看得到而不是視窗一閃就沒。
/// 啟動失敗（找不到檔案等）也會把錯誤原文印在視窗裡。
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn build_window_script(title: &str, command: &str, args: &[String]) -> String {
    build_window_script_env(title, command, args, &[])
}

/// 環境變數名只收大寫英數與底線（不合的丟掉，避免被塞進腳本）
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn env_lines(env: &[(String, String)]) -> String {
    env.iter()
        .filter(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'))
        .map(|(k, v)| format!("$env:{k} = {}\n", ps_quote(v)))
        .collect()
}

/// 程式結束後把終端機的特殊模式關掉：滑鼠追蹤（1000／1002／1003）、滑鼠座標格式（1005／1006／1015）、焦點事件（1004）、
/// 貼上括號（2004），再把游標顯示回來。pi 這類全螢幕程式被「關閉」直接結束時來不及自己還原，
/// 不關的話之後移動滑鼠，PowerShell 會一直印出「[555;102;30M」這種字。
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) const TERMINAL_RESET_PS: &str = "$esc = [char]27; [Console]::Write((@('?1000l', '?1002l', '?1003l', '?1005l', '?1006l', '?1015l', '?1004l', '?2004l', '?25h') | ForEach-Object { $esc + '[' + $_ }) -join '')";

#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn build_window_script_env(title: &str, command: &str, args: &[String], env: &[(String, String)]) -> String {
    build_window_script_marked(title, command, args, env, None)
}

/// 退路主控台程式結束時留給 ASN 看的結束標記：`marker`（檔案路徑）與 `nonce` 都給了，腳本在程式結束後（印「程式已結束」之前）
/// 把 `[asn-exit <暗號> <結束碼>]` 寫進那個檔案（格式與 mux 窗格的 [`exit_marker`] 相同，ASN 用同一個解析讀）。
/// 原生主控台沒有重導向，拿不到程式的輸出原文，只有結束碼；寫不進去（路徑不能寫）就算了，不影響視窗
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn build_window_script_marked(title: &str, command: &str, args: &[String], env: &[(String, String)], marker: Option<(&Path, &str)>) -> String {
    let marker_line = match marker {
        Some((path, nonce)) => {
            let nonce: String = nonce.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            format!("try {{ [IO.File]::WriteAllText({}, ('[asn-exit {nonce} ' + $code + ']')) }} catch {{}}\n", ps_quote(&path.to_string_lossy()))
        }
        None => String::new(),
    };
    let env_set = env_lines(env);
    let argv: Vec<String> = std::iter::once(command.to_string()).chain(args.iter().cloned()).collect();
    let path = env.iter().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).map(|(_, v)| v.clone()).or_else(|| std::env::var("PATH").ok());
    let run = match ps_run(&argv, path.as_deref(), &|p| p.is_file(), true) {
        PsRun::Process(lines) => format!("{}\n$psi.WorkingDirectory = (Get-Location).ProviderPath\n$p = [Diagnostics.Process]::Start($psi)\n$p.WaitForExit()\n$code = $p.ExitCode", lines.join("\n")),
        PsRun::Call(call) => format!("{call}\n$code = $LASTEXITCODE"),
    };
    format!(
        "try {{ $Host.UI.RawUI.WindowTitle = {title} }} catch {{}}\n\
         {env_set}\
         $code = -1073741510\n\
         $p = $null\n\
         try {{\n\
         {run}\n\
         }} catch {{\n\
         Write-Host ('[ASN] 無法啟動：' + $_.Exception.Message) -ForegroundColor Red\n\
         $code = -1\n\
         }} finally {{\n\
         try {{ if ($null -ne $p -and $p.HasExited) {{ $code = $p.ExitCode }} }} catch {{}}\n\
         {marker_line}\
         {reset}\n\
         Write-Host ''\n\
         Write-Host ('[ASN] 程式已結束（結束碼 ' + $code + '）。上面如果有錯誤訊息請截圖回報；關閉這個視窗即可。') -ForegroundColor Yellow\n\
         }}\n",
        title = ps_quote(title),
        env_set = env_set,
        run = run,
        marker_line = marker_line,
        reset = TERMINAL_RESET_PS
    )
}

pub(crate) enum PsRun {
    Process(Vec<String>),
    Call(String),
}

pub(crate) fn ps_run(argv: &[String], path: Option<&str>, is_file: &dyn Fn(&Path) -> bool, avoid_batch: bool) -> PsRun {
    let first = argv.first().map(String::as_str).unwrap_or("");
    let found = if Path::new(first).extension().is_some() {
        first.to_string()
    } else {
        let bases: Vec<std::path::PathBuf> = if first.contains(['\\', '/']) {
            vec![first.into()]
        } else {
            path.unwrap_or("").split(';').filter(|d| !d.is_empty()).map(|d| Path::new(d.trim_matches('"')).join(first)).collect()
        };
        let hit = bases.iter().find_map(|b| ["ps1", "exe", "cmd", "bat"].iter().map(|e| std::path::PathBuf::from(format!("{}.{e}", b.to_string_lossy()))).find(|p| is_file(p)));
        hit.map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| first.to_string())
    };
    let low = found.to_ascii_lowercase();
    if low.ends_with(".exe") {
        let argv: Vec<String> = std::iter::once(found.clone()).chain(argv.iter().skip(1).cloned()).collect();
        return PsRun::Process(vec![format!("$psi = New-Object Diagnostics.ProcessStartInfo {}, {}", ps_quote(&found), ps_quote(&mux_cmdline(&argv))), "$psi.UseShellExecute = $false".to_string()]);
    }
    let sibling = Path::new(&found).with_extension("ps1");
    let command = if avoid_batch && (low.ends_with(".cmd") || low.ends_with(".bat")) && is_file(&sibling) { sibling.to_string_lossy().into_owned() } else { first.to_string() };
    let words: Vec<String> = std::iter::once(command.as_str()).chain(argv.iter().skip(1).map(String::as_str)).map(ps_quote).collect();
    PsRun::Call(format!("& {}", words.join(" ")))
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn encode_ps_command(script: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// mux 窗格裡的結束標記：夥伴程式結束後印這一行（`nonce` 是開窗時隨機產生、記在對照表那一列的）。
/// WezTerm 的 Hold 不會把「程式結束」寫進 mux 的畫面緩衝（實測 get-text 只有程式自己的輸出），所以由 ASN 自己留標記。
pub(crate) fn exit_marker(nonce: &str, code: i32) -> String {
    format!("[asn-exit {nonce} {code}]")
}

/// 照 Windows 的命令列規則（CommandLineToArgvW）組一個參數：空字串 → `""`；不含空白與 `"` 的原樣；
/// 其餘用雙引號包住，`"` 前面的反斜線數量乘 2 再加 1（再接 `"`），結尾的反斜線乘 2，其他反斜線照原樣。
pub(crate) fn win_cmdline_arg(a: &str) -> String {
    if a.is_empty() {
        return "\"\"".into();
    }
    if !a.chars().any(|c| matches!(c, ' ' | '\t' | '\n' | '\u{b}' | '"')) {
        return a.to_string();
    }
    let mut out = String::with_capacity(a.len() + 2);
    out.push('"');
    let mut slashes = 0usize;
    for c in a.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(slashes));
                out.push(c);
                slashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(slashes * 2));
    out.push('"');
    out
}

/// 多個參數接成一條命令列（不含程式本身）
pub(crate) fn win_cmdline(args: &[String]) -> String {
    args.iter().map(|a| win_cmdline_arg(a)).collect::<Vec<_>>().join(" ")
}

/// 命令列第 0 個是不是 cmd（只看檔名）、第 1 個是不是 /c 或 /k
pub(super) fn is_cmd_switch(argv: &[String]) -> bool {
    let stem = argv.first().map(|p| p.rsplit(['\\', '/']).next().unwrap_or(p).to_ascii_lowercase());
    matches!(stem.as_deref(), Some("cmd") | Some("cmd.exe")) && argv.get(1).is_some_and(|a| a.eq_ignore_ascii_case("/c") || a.eq_ignore_ascii_case("/k"))
}

/// 要交給 ProcessStartInfo 的命令列（不含程式本身）。
/// 一般程式照 [`win_cmdline`]。`cmd /c <程式> <參數…>` 要特別處理：cmd 對 /c 後面的字串有自己的去引號規則
/// （第一個字元是引號時，除非「剛好兩個引號、中間沒有 &<>()@^| 特殊字元、有空白、而且是個存在的執行檔」，
/// 否則會把第一個和最後一個引號拿掉），路徑含空白或括號（Program Files (x86)）又帶別的引號參數就會被拆錯。
/// 所以整串外面再包一層引號，cmd 拿掉的就是這一層，裡面原樣。
pub(crate) fn mux_cmdline(argv: &[String]) -> String {
    if is_cmd_switch(argv) {
        let inner = win_cmdline(&argv[2..]);
        return if inner.is_empty() { argv[1].clone() } else { format!("{} \"{}\"", argv[1], inner) };
    }
    if argv.len() > 1 { win_cmdline(&argv[1..]) } else { String::new() }
}

/// 交給包裝殼之前先把指令解析好：ProcessStartInfo 不像 `&` 會找 PATHEXT，也不能直接跑 .ps1。
/// 裸名（沒有路徑、沒有副檔名）照 `path`（窗格的 PATH）與 .exe／.cmd／.bat／.ps1 的順序找；找不到就原樣交出去，由包裝殼明確回無法啟動。
/// .ps1 改由 PowerShell 跑。其他照舊
pub(crate) fn resolve_for_wrap(argv: &[String], path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Vec<String> {
    let Some(first) = argv.first() else { return Vec::new() };
    let bare = !first.contains(['\\', '/']) && Path::new(first).extension().is_none();
    let mut prog = first.clone();
    if bare {
        let hit = path.unwrap_or("").split(';').filter(|d| !d.is_empty()).find_map(|d| {
            ["exe", "cmd", "bat", "ps1"].iter().map(|e| Path::new(d.trim_matches('"')).join(format!("{first}.{e}"))).find(|p| is_file(p))
        });
        if let Some(p) = hit {
            prog = p.to_string_lossy().into_owned();
        }
    }
    let rest = argv[1..].iter().cloned();
    if prog.to_ascii_lowercase().ends_with(".ps1") {
        return ["powershell.exe", "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"].iter().map(|s| s.to_string()).chain(std::iter::once(prog)).chain(rest).collect();
    }
    std::iter::once(prog).chain(rest).collect()
}

/// 開在 mux 窗格裡的夥伴：外面包一層 PowerShell，跑完原指令後印 [`exit_marker`]。
/// 全部走 -EncodedCommand（UTF-16LE Base64），中文路徑與引號不必跳脫。
/// 原指令不用 `&` 呼叫：PowerShell 5.1 傳原生參數會壞（雙引號、空字串、結尾反斜線，順序也亂）。
/// 改用 ProcessStartInfo，命令列由這裡照 Windows 規則（[`mux_cmdline`]）組好；程式路徑與命令列都放成單引號字面值。
/// 沒有重導向，子程序沿用窗格的主控台。不用 -NoExit：程式結束、標記印完後承載就結束，窗格靠 exit_behavior=Hold 留著。
///
/// 印標記那段放在 `finally`：夥伴和包裝殼共用同一個主控台，按 Ctrl+C 時 PowerShell 會停掉管線，
/// `WaitForExit()` 之後的語句不會跑，catch 也接不到；`$code` 先設成 STATUS_CONTROL_C_EXIT（-1073741510，被中斷），
/// finally 裡程序已結束拿得到 ExitCode 才覆蓋。
///
/// 環境：包裝殼自己是 `powershell -ExecutionPolicy Bypass`，PowerShell 啟動時會在自己的環境裡加 PSExecutionPolicyPreference 與
/// 擴充 PSModulePath，子程序會繼承到。PSExecutionPolicyPreference 一律移除；PSModulePath 還原成窗格開窗時給的值
/// （`ps_module_path`，沒給就移除），夥伴看到的環境跟沒包裝時一樣。
pub(crate) fn mux_wrapped_argv(argv: &[String], nonce: &str, ps_module_path: Option<&str>) -> Vec<String> {
    mux_wrapped_argv_env(argv, nonce, ps_module_path, &[])
}

/// 同上，另外從夥伴的環境移除 `remove` 這些名字（WezTerm 從使用者環境變數帶進窗格、原生主控台不會給的，見 mux::wrapper_removals）。只用名字，不碰值
pub(crate) fn mux_wrapped_argv_env(argv: &[String], nonce: &str, ps_module_path: Option<&str>, remove: &[String]) -> Vec<String> {
    let prog = argv.first().map(String::as_str).unwrap_or("");
    let rest = mux_cmdline(argv);
    let module_line = match ps_module_path {
        Some(v) => format!("$psi.EnvironmentVariables['PSModulePath'] = {}", ps_quote(v)),
        None => "$psi.EnvironmentVariables.Remove('PSModulePath')".to_string(),
    };
    let remove_lines: String = remove.iter().map(|n| format!("$psi.EnvironmentVariables.Remove({})\n", ps_quote(n))).collect();
    let script = format!(
        "$code = -1073741510\n\
         $p = $null\n\
         try {{\n\
         $psi = New-Object Diagnostics.ProcessStartInfo {prog}, {rest}\n\
         $psi.UseShellExecute = $false\n\
         $psi.EnvironmentVariables.Remove('PSExecutionPolicyPreference')\n\
         {module_line}\n\
         {remove_lines}\
         $p = [Diagnostics.Process]::Start($psi)\n\
         $p.WaitForExit()\n\
         $code = $p.ExitCode\n\
         }} catch {{\n\
         Write-Host ('[ASN] 無法啟動：' + $_.Exception.Message) -ForegroundColor Red\n\
         $code = -1\n\
         }} finally {{\n\
         try {{ if ($null -ne $p -and $p.HasExited) {{ $code = $p.ExitCode }} }} catch {{}}\n\
         {reset}\n\
         Write-Host ''\n\
         Write-Host ('[ASN] 程式已結束（結束碼 ' + $code + '）') -ForegroundColor DarkGray\n\
         Write-Host ('[asn-exit {nonce} ' + $code + ']') -ForegroundColor Black -BackgroundColor Black\n\
         }}\n",
        prog = ps_quote(prog),
        rest = ps_quote(&rest),
        reset = TERMINAL_RESET_PS
    );
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    vec![format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"), "-NoLogo".into(), "-NoProfile".into(), "-ExecutionPolicy".into(), "Bypass".into(), "-EncodedCommand".into(), encode_ps_command(&script)]
}

/// Linux／macOS 的夥伴窗格包裝殼（對應上面 Windows 的 PowerShell 版）：用 `/bin/sh`，程式結束後印 [`exit_marker`] 與結束碼。
/// 原指令**不進腳本文字**，而是當 `sh -c` 的位置參數（`"$@"`）原樣傳進去，所以空白、單引號、`$`、反引號、換行都不需要跳脫，也不可能被當成 shell 語法。
/// `trap : INT`：按 Ctrl+C 時夥伴自己（預設處理）被中斷，殼不跟著死，照樣印標記（對應 Windows 版的 finally）。
/// `remove`：從夥伴環境拿掉的變數名（只收合法的 shell 變數名，其他略過）。結束碼：被信號結束是 128+信號，找不到指令是 127
pub(crate) fn mux_wrapped_argv_sh(argv: &[String], nonce: &str, remove: &[String]) -> Vec<String> {
    sh_wrapped(argv, nonce, remove, "", "")
}

/// Linux／macOS 一般終端機視窗的包裝殼（對應 Windows 原生主控台的 [`build_window_script_marked`]）：同一支 sh 殼，另外
/// 把 [`exit_marker`] 寫進 `marker` 檔（ASN 讀不到終端機視窗的畫面）；程式在 `hold_secs` 秒內就結束時停住等使用者按 Enter，
/// 錯誤原文才不會跟著視窗一閃就沒。跑久了才結束的照舊關窗。檔案路徑當位置參數傳，不進腳本文字
#[cfg_attr(windows, allow(dead_code))]
pub(super) fn terminal_wrapped_argv_sh(argv: &[String], nonce: &str, marker: &Path, hold_secs: u64) -> Vec<String> {
    let nonce: String = nonce.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let head = "marker=$1\nshift\nstart=$(date +%s)\n";
    let tail = format!(
        "printf '[asn-exit {nonce} %s]' \"$code\" > \"$marker\"\nif [ $(($(date +%s) - start)) -le {hold_secs} ]; then\nprintf '[ASN] 按 Enter 關閉這個視窗\\n'\nread -r _\nfi\n"
    );
    let argv: Vec<String> = std::iter::once(marker.to_string_lossy().into_owned()).chain(argv.iter().cloned()).collect();
    sh_wrapped(&argv, &nonce, &[], head, &tail)
}

fn sh_wrapped(argv: &[String], nonce: &str, remove: &[String], head: &str, tail: &str) -> Vec<String> {
    let nonce: String = nonce.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let valid = |n: &&String| !n.is_empty() && !n.starts_with(|c: char| c.is_ascii_digit()) && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let unset: String = remove.iter().filter(valid).map(|n| format!("unset {n}\n")).collect();
    let reset = r"printf '\033[?1000l\033[?1002l\033[?1003l\033[?1005l\033[?1006l\033[?1015l\033[?1004l\033[?2004l\033[?25h'";
    let script = format!(
        "trap : INT\n{unset}{head}\"$@\"\ncode=$?\n{reset}\nprintf '\\n[ASN] 程式已結束（結束碼 %s）\\n' \"$code\"\nprintf '[asn-exit {nonce} %s]\\n' \"$code\"\n{tail}exit \"$code\"\n"
    );
    ["/bin/sh".to_string(), "-c".to_string(), script, "asn-wrap".to_string()].into_iter().chain(argv.iter().cloned()).collect()
}

/// 外層 PowerShell（承載視窗）的參數字串：-NoExit 讓視窗留著。
#[cfg_attr(not(windows), allow(dead_code))]
pub(in crate::launch) fn window_launcher_args(title: &str, command: &str, args: &[String]) -> String {
    window_launcher_args_env(title, command, args, &[])
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(in crate::launch) fn window_launcher_args_env(title: &str, command: &str, args: &[String], env: &[(String, String)]) -> String {
    window_launcher_args_marked(title, command, args, env, None)
}

/// 同上，另外讓視窗在程式結束時寫結束標記（見 [`build_window_script_marked`]）
#[cfg_attr(not(windows), allow(dead_code))]
pub(in crate::launch) fn window_launcher_args_marked(title: &str, command: &str, args: &[String], env: &[(String, String)], marker: Option<(&Path, &str)>) -> String {
    let enc = encode_ps_command(&build_window_script_marked(title, command, args, env, marker));
    format!("-NoLogo -NoProfile -NoExit -ExecutionPolicy Bypass -EncodedCommand {enc}")
}

#[cfg(test)]
#[path = "args_tests.rs"]
mod args_tests;
