//! 開 Codex 夥伴前，只在「這一次啟動」把工作資料夾當成已信任（#3113），比照 Claude 的 pretrust、pi 的 `--approve`。
//! 不這樣做的話，沒信任過的資料夾一開就停在「信不信任」的詢問畫面，夥伴一直連不上。
//! 用 `-c` 啟動參數，不寫進使用者的 config.toml（Codex 0.153.4 實測）。

use super::{is_string_form, shell_quote};
use std::path::{Path, PathBuf};

/// 比對用的寫法：去掉 `\\?\` 前綴與結尾分隔符號；Windows 不分大小寫與斜線方向
fn norm(p: &str, windows: bool) -> String {
    let p = crate::launch::local::strip_verbatim_prefix(p);
    let p = if windows { p.replace('/', "\\").to_lowercase() } else { p };
    p.trim_end_matches(['/', '\\']).to_string()
}

/// 工作資料夾所在的 git 專案根目錄。git worktree 另外算上主專案（`.git` 是指向它的檔案）
fn git_roots(cwd: &Path) -> Vec<PathBuf> {
    let Some(root) = cwd.ancestors().find(|a| a.join(".git").exists()) else { return Vec::new() };
    let mut out = vec![root.to_path_buf()];
    if let Ok(text) = std::fs::read_to_string(root.join(".git")) {
        if let Some(gitdir) = text.trim().strip_prefix("gitdir:") {
            let gitdir = root.join(gitdir.trim());
            let main = gitdir.ancestors().find(|a| a.file_name().is_some_and(|n| n == ".git"));
            out.extend(main.and_then(Path::parent).map(Path::to_path_buf));
        }
    }
    out
}

/// 要拿去比對的資料夾：原路徑與解析後的實際路徑，各自再加上 git 專案根目錄。解析不了就只比原路徑
fn candidates(cwd: &str, log: &dyn Fn(String)) -> Vec<PathBuf> {
    let mut paths = vec![PathBuf::from(cwd)];
    match std::fs::canonicalize(cwd) {
        // 先去掉 `\\?\` 前綴再找 git 根目錄：帶前綴的路徑接相對路徑時不認 `..` 與斜線
        Ok(real) => paths.push(PathBuf::from(crate::launch::local::strip_verbatim_prefix(&real.to_string_lossy()))),
        Err(e) => log(format!("[Codex 開窗] 解析不了工作資料夾的實際路徑（{}），只用原路徑比對：{cwd}", e.kind())),
    }
    let roots: Vec<PathBuf> = paths.iter().flat_map(|p| git_roots(p)).collect();
    paths.extend(roots);
    paths
}

/// 使用者的 config.toml 裡有沒有這個資料夾（或專案根目錄）的紀錄。沒有設定檔＝沒有紀錄。
/// 錯誤訊息不帶設定檔內容（裡面可能有金鑰）
fn has_record(codex_home: &Path, cwd: &str, windows: bool, log: &dyn Fn(String)) -> Result<bool, String> {
    let text = match std::fs::read_to_string(codex_home.join("config.toml")) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("讀不開 Codex 的設定檔（{}）", e.kind())),
    };
    let table: toml::Table = toml::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "Codex 的設定檔解析不了".to_string())?;
    let Some(projects) = table.get("projects").and_then(|v| v.as_table()) else { return Ok(false) };
    let dirs: Vec<String> = candidates(cwd, log).iter().map(|d| norm(&d.to_string_lossy(), windows)).collect();
    Ok(projects.keys().any(|k| dirs.contains(&norm(k, windows))))
}

/// 放不進 TOML 單引號字串、或經 `cmd /c` 會被當成指令符號的字元
const UNSAFE: [char; 8] = ['\'', '"', '&', '<', '>', '|', '^', '%'];

/// 把信任這個資料夾的 `-c` 插在 `resume` 之前（沒有就放最後）。放不進命令列的路徑不加：Codex 照舊自己問
pub(super) fn add_trust(args: &mut Vec<String>, command: &str, cwd: &str, windows: bool, codex_home: &Path, log: &dyn Fn(String)) {
    // 使用者在啟動設定自己寫了 projects 的覆寫（含 --config= 與字串形裡帶引號的寫法）：照他的
    let own = |w: &str| {
        let w = w.trim_matches(['\'', '"']).trim_start_matches("--config=").trim_matches(['\'', '"']);
        w.starts_with("projects=") || w.starts_with("projects.")
    };
    if args.iter().any(|a| a.split_whitespace().any(own)) {
        return;
    }
    let mut dir = crate::launch::local::strip_verbatim_prefix(cwd);
    if windows {
        dir = dir.replace('/', "\\"); // Codex 用反斜線的路徑比對，斜線寫法認不得
    }
    if dir.is_empty() || dir.chars().any(|c| c.is_control() || UNSAFE.contains(&c)) {
        log(format!("[Codex 開窗] 工作資料夾的路徑有放不進啟動參數的字元，沒有先設成信任：{dir}"));
        return;
    }
    let value = format!("projects={{'{dir}'={{trust_level='trusted'}}}}");
    // `cmd /c` 的執行檔路徑和這個參數都含空白時會出現兩組引號，cmd 剝掉最外層那兩個，整個開不起來：不加
    let blank = |a: &str| a.contains([' ', '\t']);
    if matches!(args.as_slice(), [c, exe, ..] if c.eq_ignore_ascii_case("/c") && blank(exe)) && blank(&value) {
        log(format!("[Codex 開窗] 執行檔與工作資料夾的路徑都含空白，沒有先設成信任：{dir}"));
        return;
    }
    // 設定檔裡這個資料夾或它的 git 專案根目錄已經有紀錄：照使用者的設定
    match has_record(codex_home, &dir, windows, log) {
        Ok(false) => {}
        Ok(true) => return,
        Err(why) => {
            log(format!("[Codex 開窗] {why}，沒有先設成信任"));
            return;
        }
    }
    if is_string_form(command, args) {
        let at = args[1].rfind(" resume ").unwrap_or(args[1].len());
        args[1].insert_str(at, &format!(" -c {}", shell_quote(&value)));
    } else {
        let at = args.iter().position(|a| a == "resume").unwrap_or(args.len());
        args.splice(at..at, ["-c".to_string(), value]);
    }
}
