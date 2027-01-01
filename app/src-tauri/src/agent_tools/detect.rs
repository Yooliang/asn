//! 僅偵測 PATH 上是否有 CLI 指令；不讀取 ~/.claude、auth.json 等任何憑證檔。

use crate::nowin::NoWindow;
use std::path::PathBuf;

pub fn binary_on_path(name: &str) -> bool {
    resolve_binary(name).is_some()
}

/// npm 的無副檔名殼（給 sh 用，Windows 不能直接執行）常排在 `.cmd` 前面；
/// 優先挑 `.exe`／`.com`／`.cmd`／`.bat`，都沒有才退回第一個。
#[cfg_attr(not(windows), allow(dead_code))]
fn pick_windows_candidate(cands: &[PathBuf]) -> Option<PathBuf> {
    let runnable = |p: &&PathBuf| {
        let low = p.to_string_lossy().to_ascii_lowercase();
        [".exe", ".com", ".cmd", ".bat"].iter().any(|e| low.ends_with(e))
    };
    cands.iter().find(runnable).or_else(|| cands.first()).cloned()
}

/// PATH 每個資料夾依序找 `name` 本身與 `name`＋PATHEXT 各副檔名（同 `where` 的順序），只留真的存在的檔案。
/// 不呼叫 `where`：它的輸出是主控台字碼頁（繁中 Windows 是 Big5），當 UTF-8 解會把中文使用者資料夾解壞，
/// 拿到不存在的路徑（新家用機的使用者資料夾是中文，claude 一開就以 code 1 結束）。
/// 跟 `where` 不同：不找目前資料夾，PATH 裡的相對項目也略過（不從工作資料夾撿執行檔）。
#[cfg_attr(not(windows), allow(dead_code))]
fn path_candidates(path: &std::ffi::OsStr, pathext: &str, name: &str) -> Vec<PathBuf> {
    let exts: Vec<String> = pathext.split(';').map(str::trim).filter(|e| !e.is_empty()).map(str::to_ascii_lowercase).collect();
    std::env::split_paths(path)
        .filter(|d| d.is_absolute())
        .flat_map(|d| std::iter::once(d.join(name)).chain(exts.iter().map(|e| d.join(format!("{name}{e}"))).collect::<Vec<_>>()))
        .filter(|p| p.is_file())
        .collect()
}

pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    resolve_on_path(name)
        .or_else(|| known_home_binary_real(name))
        .or_else(|| desktop_codex_binary_real(name))
        .or_else(|| asn_installed_binary_real(name))
        .or_else(|| package_manager_binary(name))
}

fn asn_installed_binary_real(tool: &str) -> Option<PathBuf> {
    if crate::flags::test_var("ASN_MOCK_BIN_DIR").is_some() {
        return None;
    }
    let local = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(PathBuf::from)?;
    asn_installed_binary(&local, tool)
}

fn asn_installed_binary(local: &std::path::Path, tool: &str) -> Option<PathBuf> {
    use crate::agent_setup::agy_install;
    use crate::codex_install;
    match tool {
        "codex" => codex_install::installed_in(&codex_install::tools_in(local)),
        "agy" => agy_install::installed_in(local),
        _ => None,
    }
}

const DESKTOP_CODEX_BIN: [&str; 3] = ["OpenAI", "Codex", "bin"];

fn desktop_codex_binary_real(name: &str) -> Option<PathBuf> {
    if name != "codex" || !cfg!(windows) || crate::flags::test_var("ASN_MOCK_BIN_DIR").is_some() {
        return None;
    }
    let local = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(PathBuf::from)?;
    desktop_codex_in(&DESKTOP_CODEX_BIN.iter().fold(local, |p, s| p.join(s)))
}

/// `bin_dir` 底下有好幾個雜湊資料夾時的選法：只看裡面真的有 `codex.exe`（或 `codex`）的資料夾；
/// 其中執行檔修改時間最新的那個；時間相同（或讀不到時間）就取資料夾名稱字母序最後的，結果固定、不隨目錄列舉順序變。
/// 不寫死任何雜湊；資料夾不存在、沒有任何執行檔回 None
fn desktop_codex_in(bin_dir: &std::path::Path) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, std::ffi::OsString, PathBuf)> = None;
    for entry in std::fs::read_dir(bin_dir).ok()?.flatten() {
        let dir = entry.path();
        let Some(exe) = ["codex.exe", "codex"].iter().map(|f| dir.join(f)).find(|p| p.is_file()) else { continue };
        let at = std::fs::metadata(&exe).and_then(|m| m.modified()).unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let key = (at, entry.file_name());
        if best.as_ref().map_or(true, |(t, n, _)| key > (*t, n.clone())) {
            best = Some((key.0, key.1, exe));
        }
    }
    best.map(|(_, _, p)| p)
}

const PACKAGE_MANAGED: &[&str] = &["pi", "mcode"];

fn package_manager_binary(name: &str) -> Option<PathBuf> {
    if crate::flags::test_var("ASN_MOCK_BIN_DIR").is_some() {
        return None;
    }
    let env_dir = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    find_in_dirs(&package_manager_dirs(&crate::identity::home_dir(), env_dir("APPDATA").as_deref(), env_dir("LOCALAPPDATA").as_deref()), name)
}

/// npm、pnpm、scoop 預設的全域執行檔資料夾（找不到 pi 時的說明也列這幾處）
fn package_manager_dirs(home: &std::path::Path, appdata: Option<&std::path::Path>, local: Option<&std::path::Path>) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Some(a) = appdata {
        v.push(a.join("npm"));
    }
    if let Some(l) = local {
        v.push(l.join("pnpm"));
    }
    v.push(home.join("scoop").join("shims"));
    v.push(home.join(".npm-global").join("bin"));
    v.push(home.join(".local").join("share").join("pnpm"));
    v.push(home.join(".local").join("bin"));
    v
}

fn find_in_dirs(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    if !PACKAGE_MANAGED.contains(&name) {
        return None;
    }
    let files: Vec<String> = if cfg!(windows) { [".cmd", ".exe", ".bat"].iter().map(|e| format!("{name}{e}")).collect() } else { vec![name.to_string()] };
    dirs.iter().flat_map(|d| files.iter().map(move |f| d.join(f))).find(|p| p.is_file())
}

/// 測試用假的執行檔資料夾時不看真實家目錄（不然這台剛好裝了 claude／grok，測試就分不出「沒有」；同 package_manager_binary）
fn known_home_binary_real(name: &str) -> Option<PathBuf> {
    if crate::flags::test_var("ASN_MOCK_BIN_DIR").is_some() {
        return None;
    }
    known_home_binary(&crate::identity::home_dir(), name)
}

/// 官方安裝程式把執行檔放在家目錄底下、而且不一定加進 PATH 的工具（否則偵測與「開新夥伴」永遠說它沒安裝）：
/// Grok 在 ~/.grok/bin；Claude Code 在 ~/.local/bin（Windows 是 claude.exe）
fn known_home_binary(home: &std::path::Path, name: &str) -> Option<PathBuf> {
    let (dir, files): (PathBuf, [&str; 2]) = match name {
        "grok" => (home.join(".grok").join("bin"), ["grok.exe", "grok"]),
        "claude" => (home.join(".local").join("bin"), ["claude.exe", "claude"]),
        "muse" => (home.join(".local").join("bin"), ["muse.exe", "muse"]),
        _ => return None,
    };
    files.iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

fn resolve_on_path(name: &str) -> Option<PathBuf> {
    if let Some(p) = crate::flags::test_var("ASN_MOCK_BIN_DIR") {
        let base = PathBuf::from(p);
        let win = base.join(format!("{name}.exe"));
        if win.is_file() {
            return Some(win);
        }
        let nx = base.join(name);
        if nx.is_file() {
            return Some(nx);
        }
    }
    #[cfg(windows)]
    {
        let path = std::env::var_os("PATH")?;
        let pathext = std::env::var("PATHEXT").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());
        pick_windows_candidate(&path_candidates(&path, &pathext, name))
    }
    #[cfg(not(windows))]
    {
        let out = std::process::Command::new("sh").no_window()
            .arg("-c")
            .arg(format!("command -v {name}"))
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if line.is_empty() {
            None
        } else {
            Some(PathBuf::from(line))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_tools::catalog::tool;

    #[test]
    fn grok_不在_path_時看家目錄的_grok_bin_其他工具不看() {
        let home = std::env::temp_dir().join(format!("asn-detect-home-{}", std::process::id()));
        let bin = home.join(".grok").join("bin");
        assert_eq!(known_home_binary(&home, "grok"), None, "沒裝＝找不到，不能憑空造出路徑");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join(if cfg!(windows) { "grok.exe" } else { "grok" });
        std::fs::write(&exe, b"x").unwrap();
        assert_eq!(known_home_binary(&home, "grok"), Some(exe));
        assert_eq!(known_home_binary(&home, "codex"), None, "只有 grok、claude、muse 有這個固定位置");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn claude_不在_path_時看家目錄的_local_bin() {
        let home = std::env::temp_dir().join(format!("asn-detect-claude-home-{}", std::process::id()));
        let bin = home.join(".local").join("bin");
        assert_eq!(known_home_binary(&home, "claude"), None, "沒裝＝找不到，不能憑空造出路徑");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join(if cfg!(windows) { "claude.exe" } else { "claude" });
        std::fs::write(&exe, b"x").unwrap();
        assert_eq!(known_home_binary(&home, "claude"), Some(exe));
        assert_eq!(known_home_binary(&home, "grok"), None, "claude 的位置不能讓 grok 也被找到");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn _3410_muse_不在_path_時看官方安裝程式放的_local_bin() {
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".local").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        assert_eq!(known_home_binary(home.path(), "muse"), None);
        let exe = bin.join(if cfg!(windows) { "muse.exe" } else { "muse" });
        std::fs::write(&exe, b"x").unwrap();
        assert_eq!(known_home_binary(home.path(), "muse"), Some(exe));
    }

    #[test]
    fn 家目錄的固定位置在_mock_資料夾模式下不看() {
        let src = include_str!("detect.rs");
        let body = &src[src.find("fn known_home_binary_real").unwrap()..];
        let body = &body[..body.find("\n}").unwrap()];
        assert!(body.contains("ASN_MOCK_BIN_DIR"), "{body}");
    }

    #[test]
    fn pi_不在_path_時看_npm_pnpm_scoop_的安裝資料夾_其他工具不看() {
        let root = std::env::temp_dir().join(format!("asn-detect-pm-{}", std::process::id()));
        let (home, appdata, local) = (root.join("home"), root.join("roaming"), root.join("local"));
        let dirs = package_manager_dirs(&home, Some(&appdata), Some(&local));
        assert_eq!(dirs[0], appdata.join("npm"));
        assert_eq!(dirs[1], local.join("pnpm"));
        assert!(dirs.contains(&home.join("scoop").join("shims")));
        assert_eq!(find_in_dirs(&dirs, "pi"), None, "沒裝＝找不到");
        let file = if cfg!(windows) { "pi.cmd" } else { "pi" };
        let pnpm = local.join("pnpm");
        std::fs::create_dir_all(&pnpm).unwrap();
        std::fs::write(pnpm.join(file), b"x").unwrap();
        assert_eq!(find_in_dirs(&dirs, "pi"), Some(pnpm.join(file)));
        let npm = appdata.join("npm");
        std::fs::create_dir_all(&npm).unwrap();
        std::fs::write(npm.join(file), b"x").unwrap();
        assert_eq!(find_in_dirs(&dirs, "pi"), Some(npm.join(file)), "npm 排在 pnpm 前面");
        std::fs::write(npm.join(if cfg!(windows) { "claude.cmd" } else { "claude" }), b"x").unwrap();
        assert_eq!(find_in_dirs(&dirs, "mcode"), None);
        std::fs::write(npm.join(if cfg!(windows) { "mcode.cmd" } else { "mcode" }), b"x").unwrap();
        assert!(find_in_dirs(&dirs, "mcode").is_some(), "MiniMax 官方也是 npm 裝的");
        assert_eq!(find_in_dirs(&dirs, "claude"), None, "只替用 npm 裝的那兩種找；其他工具照舊只看 PATH");
        assert_eq!(package_manager_dirs(&home, None, None)[0], home.join("scoop").join("shims"), "沒有 APPDATA 就跳過");
        std::fs::remove_dir_all(&root).unwrap();
    }

    fn touch(p: &std::path::Path, secs: u64) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"x").unwrap();
        let t = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        std::fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
    }

    #[test]
    fn 桌面版_codex_沒有資料夾或沒有執行檔_找不到() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("OpenAI").join("Codex").join("bin");
        assert_eq!(desktop_codex_in(&bin), None, "資料夾不存在");
        std::fs::create_dir_all(bin.join("aaaa1111")).unwrap();
        std::fs::write(bin.join("aaaa1111").join("readme.txt"), b"x").unwrap();
        assert_eq!(desktop_codex_in(&bin), None, "雜湊資料夾裡沒有 codex 執行檔");
    }

    #[test]
    fn 桌面版_codex_多個雜湊資料夾_挑執行檔修改時間最新且真的有執行檔的() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        touch(&bin.join("old-hash").join("codex.exe"), 1_000);
        touch(&bin.join("new-hash").join("codex.exe"), 5_000);
        std::fs::create_dir_all(bin.join("newest-but-empty")).unwrap(); // 最新建立但沒有執行檔：不算
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("new-hash").join("codex.exe")));
        // 時間相同：取資料夾名稱字母序最後的（結果固定）
        touch(&bin.join("zz-hash").join("codex.exe"), 5_000);
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("zz-hash").join("codex.exe")));
        // 更新的時間贏過名稱
        touch(&bin.join("aa-hash").join("codex.exe"), 9_000);
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("aa-hash").join("codex.exe")));
    }

    #[test]
    fn 桌面版_codex_只替_codex_找_且納入_resolve_binary() {
        assert_eq!(desktop_codex_binary_real("grok"), None, "只替 codex 找");
        let src = include_str!("detect.rs");
        let body = &src[src.find("pub fn resolve_binary").unwrap()..];
        let body = &body[..body.find("\n}").unwrap()];
        assert!(body.contains("desktop_codex_binary_real"), "讀清單、開窗都經 resolve_binary，桌面版位置要在裡面：{body}");
        // 順序：PATH 上有 codex（例如 npm 版）就用 PATH 那個，原本的人行為不變；桌面版只在 PATH、家目錄固定位置都找不到時才用
        let on_path = body.find("resolve_on_path(name)").expect("resolve_binary 要先找 PATH");
        let home = body.find("known_home_binary_real(name)").expect("resolve_binary 要找家目錄固定位置");
        let desktop = body.find("desktop_codex_binary_real(name)").unwrap();
        assert!(on_path < desktop && home < desktop, "桌面版要排在 PATH 與家目錄固定位置之後：{body}");
        let real = &src[src.find("fn desktop_codex_binary_real").unwrap()..];
        let real = &real[..real.find("\n}").unwrap()];
        assert!(real.contains("ASN_MOCK_BIN_DIR"), "mock 資料夾模式下不看真實位置");
    }

    #[test]
    fn t7004_asn_裝的_codex_看_current_記的那一版_拿掉_current_就是沒裝() {
        let local = tempfile::tempdir().unwrap();
        let tools = local.path().join("ASN").join("tools").join("codex");
        let exe = |v: &str| tools.join(v).join("bin").join("codex.exe");
        touch(&exe("0.167.0"), 1_000);
        touch(&exe("0.168.0"), 5_000);
        assert_eq!(asn_installed_binary(local.path(), "codex"), None, "只有資料夾、沒有 current：不算裝好");
        std::fs::write(tools.join("current"), "0.167.0").unwrap();
        assert_eq!(asn_installed_binary(local.path(), "codex"), Some(exe("0.167.0")), "用 current 記的那一版，不是資料夾裡最新的");
        for other in ["claude", "grok", "pi"] {
            assert_eq!(asn_installed_binary(local.path(), other), None, "{other}");
        }
        std::fs::remove_file(tools.join("current")).unwrap();
        assert_eq!(asn_installed_binary(local.path(), "codex"), None);
    }

    #[test]
    fn t7004_agy_找得到官方位置與_asn_裝的_兩個都有時用官方那份() {
        let local = tempfile::tempdir().unwrap();
        assert_eq!(asn_installed_binary(local.path(), "agy"), None);
        let ours = local.path().join("ASN").join("tools").join("agy").join("agy.exe");
        touch(&ours, 1_000);
        assert_eq!(asn_installed_binary(local.path(), "agy"), Some(ours));
        let official = local.path().join("agy").join("bin").join("agy.exe");
        touch(&official, 1_000);
        assert_eq!(asn_installed_binary(local.path(), "agy"), Some(official));
    }

    #[test]
    fn t7004_asn_裝的排在_path_家目錄與桌面版之後_測試用的假資料夾模式不看() {
        let src = include_str!("detect.rs");
        let body_of = |f: &str| { let b = &src[src.find(f).unwrap()..]; &b[..b.find("\n}").unwrap()] };
        let order = body_of("pub fn resolve_binary");
        let at: Vec<usize> = ["resolve_on_path(name)", "known_home_binary_real(name)", "desktop_codex_binary_real(name)", "asn_installed_binary_real(name)"].iter().map(|f| order.find(f).expect(f)).collect();
        assert!(at.windows(2).all(|w| w[0] < w[1]), "{order}");
        assert!(body_of("fn asn_installed_binary_real").contains("ASN_MOCK_BIN_DIR"));
        assert!(include_str!("../launch/profiles.rs").contains(r#"resolve_binary("codex")"#), "開新夥伴的設定拿到的就是這一份");
    }

    #[test]
    fn agy_用_binary_名() {
        assert_eq!(tool("agy").unwrap().binary, "agy");
    }
}

#[cfg(test)]
mod pick_tests {
    use super::{path_candidates, pick_windows_candidate};
    use std::path::PathBuf;

    #[test]
    fn path_裡的相對項目不從目前資料夾撿檔案() {
        // cargo test 的目前資料夾是套件根目錄，Cargo.toml 在那裡；絕對項目找得到，相對的「.」要略過
        let path = std::env::join_paths([PathBuf::from(".")]).unwrap();
        assert!(PathBuf::from("Cargo.toml").is_file());
        assert!(path_candidates(&path, "", "Cargo.toml").is_empty(), "相對項目不找");
    }

    #[test]
    fn 無副檔名的殼排在前面時改挑可執行的() {
        let p = |v: &[&str]| v.iter().map(PathBuf::from).collect::<Vec<_>>();
        assert_eq!(pick_windows_candidate(&p(&["C:/npm/claude", "C:/npm/claude.cmd"])).unwrap(), PathBuf::from("C:/npm/claude.cmd"));
        assert_eq!(pick_windows_candidate(&p(&["C:/x/claude.exe", "C:/y/claude.cmd"])).unwrap(), PathBuf::from("C:/x/claude.exe"));
        assert_eq!(pick_windows_candidate(&p(&["C:/only/claude"])).unwrap(), PathBuf::from("C:/only/claude"));
        assert!(pick_windows_candidate(&[]).is_none());
    }

    /// 新家用機：使用者資料夾是中文，舊做法經 `where` 拿到亂碼路徑
    #[test]
    fn 中文資料夾的路徑原樣找到_不存在的不收() {
        let tmp = tempfile::tempdir().unwrap();
        let npm = tmp.path().join("牧陽").join("npm");
        let bin = tmp.path().join("牧陽").join(".local").join("bin");
        std::fs::create_dir_all(&npm).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(npm.join("claude"), b"#!/bin/sh").unwrap();
        std::fs::write(bin.join("claude.exe"), b"MZ").unwrap();
        let missing = tmp.path().join("沒有這個資料夾");
        let path = std::env::join_paths([missing, PathBuf::from("相對項目"), npm.clone(), bin.clone()]).unwrap();
        let got = path_candidates(&path, ".COM;.EXE;.BAT;.CMD", "claude");
        assert_eq!(got, vec![npm.join("claude"), bin.join("claude.exe")], "依 PATH 順序、只留存在的檔案");
        let pick = pick_windows_candidate(&got).unwrap();
        assert_eq!(pick, bin.join("claude.exe"));
        assert!(pick.is_file(), "挑到的路徑要能直接用");
    }
}
