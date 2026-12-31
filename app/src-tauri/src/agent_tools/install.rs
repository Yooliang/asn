use super::catalog::{tool, InstallKind, ToolDef};
use super::detect::binary_on_path;
use super::types::InstallResult;
#[cfg(windows)]
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LoginPlan {
    Open,
    SkipLoggedIn,
    Manual,
    None,
}

fn login_plan(open_login_after: bool, has_login_argv: bool, was_installed: bool, login: &str, binary_found: bool) -> LoginPlan {
    if !has_login_argv {
        return LoginPlan::None;
    }
    if was_installed && matches!(login, "in" | super::status::NOT_NEEDED) {
        return LoginPlan::SkipLoggedIn;
    }
    if open_login_after && binary_found {
        return LoginPlan::Open;
    }
    LoginPlan::Manual
}

fn login_tail(plan: LoginPlan, opened: bool) -> &'static str {
    if opened {
        "已開啟終端機供您登入。"
    } else if plan == LoginPlan::Manual || plan == LoginPlan::Open {
        "請手動開啟終端機執行登入指令。"
    } else {
        ""
    }
}

fn login_after_install(
    open_login_after: bool,
    has_login_argv: bool,
    was_installed: bool,
    binary_found: bool,
    login_of: impl FnOnce() -> &'static str,
    open: impl FnOnce() -> bool,
) -> (bool, bool, &'static str) {
    let login = if open_login_after && was_installed && has_login_argv {
        login_of()
    } else {
        "unknown"
    };
    let plan = login_plan(open_login_after, has_login_argv, was_installed, login, binary_found);
    let opened = plan == LoginPlan::Open && open();
    let login_manual = !opened && matches!(plan, LoginPlan::Manual | LoginPlan::Open);
    (opened, login_manual, login_tail(plan, opened))
}

pub fn install_tool(tool_id: &str, open_login_after: bool) -> InstallResult {
    let Some(def) = tool(tool_id) else {
        return InstallResult {
            ok: false,
            message: "不認得這個工具代號".into(),
            opened_login: false,
            login_manual: false,
        };
    };
    let was_installed = binary_on_path(&def.binary);
    let msg = match run_install(def) {
        Ok(m) => m,
        Err(e) => {
            return InstallResult {
                ok: false,
                message: e,
                opened_login: false,
                login_manual: false,
            };
        }
    };
    let binary_found = binary_on_path(&def.binary);
    let (opened, login_manual, tail) = login_after_install(
        open_login_after,
        !def.login_argv.is_empty(),
        was_installed,
        binary_found,
        || super::status::login_for(&def.id, true).0,
        || open_login_terminal(def).is_ok(),
    );
    InstallResult {
        ok: true,
        message: format!("{msg}{tail}"),
        opened_login: opened,
        login_manual,
    }
}

pub fn open_login_terminal(def: &ToolDef) -> Result<(), String> {
    if def.login_argv.is_empty() {
        return Err("此工具請在官方應用程式內登入".into());
    }
    let found = super::detect::resolve_binary(&def.binary).unwrap_or_else(|| def.binary.clone().into());
    let exe = crate::agent_setup::agy_install::launchable(&found)?;
    spawn_interactive_terminal(&exe.to_string_lossy(), login_args(def))
}

fn login_args(def: &ToolDef) -> &[String] {
    def.login_argv.get(1..).unwrap_or_default()
}

pub(super) fn manual_text(def: &ToolDef) -> String {
    format!("ASN 還不能替你安裝 {}，請到官網照說明安裝；裝好後 ASN 會自動偵測。", def.label)
}

fn run_install(def: &ToolDef) -> Result<String, String> {
    match def.install {
        InstallKind::Manual => Err(manual_text(def)),
        InstallKind::Verified => run_verified(def),
        InstallKind::Npm => run_npm(def),
    }
}

fn run_npm(def: &ToolDef) -> Result<String, String> {
    use crate::agent_setup::npm_install;
    let npm = npm_install::of(&def.id).ok_or_else(|| manual_text(def))?;
    npm_install::install_here(&def.label, &def.binary, npm).map_err(|e| {
        elog!("[ASN] {} was not installed: {}", def.id, e.raw);
        e.shown
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Installer {
    Claude,
    Codex,
    Agy,
}

fn installer_of(id: &str) -> Option<Installer> {
    match id {
        "claude" => Some(Installer::Claude),
        "codex" => Some(Installer::Codex),
        "agy" => Some(Installer::Agy),
        _ => None,
    }
}

fn run_verified(def: &ToolDef) -> Result<String, String> {
    let Some(which) = installer_of(&def.id) else { return Err(manual_text(def)) };
    if !cfg!(windows) {
        return Err("這一版只在 Windows 上由 ASN 安裝；請到官網照說明安裝，裝好後 ASN 會自動偵測。".into());
    }
    let found = super::detect::resolve_binary(&def.binary);
    match which {
        Installer::Claude => crate::agent_setup::claude_install::install_here(),
        Installer::Codex => crate::agent_setup::codex_install::install_here(found.as_deref()),
        Installer::Agy => crate::agent_setup::agy_install::install_here(found.as_deref()),
    }
}

pub(super) fn updatable_here(def: &ToolDef) -> bool {
    let ours = |is: fn(&std::path::Path) -> bool| super::detect::resolve_binary(&def.binary).is_some_and(|p| is(&p));
    match installer_of(&def.id) {
        Some(Installer::Claude) => true,
        Some(Installer::Codex) => ours(crate::agent_setup::codex_install::is_ours),
        Some(Installer::Agy) => ours(crate::agent_setup::agy_install::is_ours),
        None => crate::agent_setup::npm_install::updatable(&def.id, super::detect::resolve_binary(&def.binary)),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn windows_login_cmdline(program: &str, args: &[String]) -> String {
    let mut cmdline = format!("\"{program}\"");
    for a in args {
        cmdline.push(' ');
        if a.contains(' ') {
            cmdline.push('"');
            cmdline.push_str(a);
            cmdline.push('"');
        } else {
            cmdline.push_str(a);
        }
    }
    cmdline
}

#[cfg(any(not(windows), test))]
pub(super) fn unix_login_line(program: &str, args: &[String]) -> String {
    std::iter::once(program).chain(args.iter().map(String::as_str)).map(crate::launch::profiles::shell_quote).collect::<Vec<_>>().join(" ")
}

fn spawn_interactive_terminal(program: &str, args: &[String]) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("cmd")
            .current_dir(crate::identity::home_dir())
            .args(["/C", "start", "", "cmd"])
            .raw_arg("/k")
            .raw_arg(format!("\"{}\"", windows_login_cmdline(program, args)))
            .spawn()
            .map_err(|e| format!("無法開啟登入用終端機：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        super::login_terminal::open(program, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 更新成功且已登入_不開登入終端機_2100() {
        assert_eq!(login_plan(true, true, false, "unknown", true), LoginPlan::Open, "安裝成功照舊開");
        assert_eq!(login_plan(true, true, true, "in", true), LoginPlan::SkipLoggedIn, "更新且已登入不開");
        assert_eq!(login_plan(true, true, true, "not_needed", true), LoginPlan::SkipLoggedIn, "接自己供應商的 Codex 更新完，不開視窗叫人登入");
        assert_eq!(login_plan(true, true, true, "out", true), LoginPlan::Open, "更新但未登入照舊開");
        assert_eq!(login_plan(true, true, true, "unknown", true), LoginPlan::Open, "查不到登入狀態照舊開，不把人晾著");
        assert_eq!(login_plan(false, true, true, "out", true), LoginPlan::Manual);
        assert_eq!(login_plan(true, false, true, "in", true), LoginPlan::None);
        assert_eq!(login_plan(true, true, true, "out", false), LoginPlan::Manual, "裝完找不到程式就叫人手動登入");
        assert_eq!(login_tail(LoginPlan::SkipLoggedIn, false), "", "已登入不開，也不要叫人手動登入");
        assert_eq!(login_tail(LoginPlan::Open, false), "請手動開啟終端機執行登入指令。", "開終端機失敗仍要叫人手動登入");
        assert_eq!(login_tail(LoginPlan::None, false), "");
    }

    #[test]
    fn 更新時真的去查登入狀態_已登入就不開也不叫人手動_2100() {
        use std::cell::Cell;
        let asked = Cell::new(0);
        let opened_terminal = Cell::new(0);
        let (opened, login_manual, tail) = login_after_install(
            true,
            true,
            true,
            true,
            || {
                asked.set(asked.get() + 1);
                "in"
            },
            || {
                opened_terminal.set(opened_terminal.get() + 1);
                true
            },
        );
        assert_eq!(asked.get(), 1, "更新成功要真的去查登入狀態，不查就永遠當查不到、永遠開終端機");
        assert_eq!(opened_terminal.get(), 0, "已登入不開登入終端機");
        assert!(!opened);
        assert!(!login_manual, "已登入不叫人手動登入");
        assert_eq!(tail, "");
    }

    #[test]
    fn 該開但開終端機失敗_結果叫人手動登入_2100() {
        let (opened, login_manual, tail) = login_after_install(true, true, true, true, || "out", || false);
        assert!(!opened);
        assert!(login_manual, "開終端機失敗時 login_manual 要是 true，畫面才會叫人自己登入");
        assert_eq!(tail, "請手動開啟終端機執行登入指令。");
        let (opened, login_manual, tail) = login_after_install(true, true, false, true, || "in", || true);
        assert!(opened, "新安裝照舊開登入終端機");
        assert!(!login_manual);
        assert_eq!(tail, "已開啟終端機供您登入。");
    }

    #[test]
    fn 未知工具回錯() {
        let r = install_tool("nope", false);
        assert!(!r.ok);
    }

    #[test]
    fn 請使用者到官網的工具_不安裝也不開登入() {
        for id in ["grok"] {
            let r = install_tool(id, true);
            assert!(!r.ok, "{id} 不能由 ASN 安裝");
            assert!(!r.opened_login, "{id} 沒裝成就不開登入終端機");
            assert!(r.message.contains("請到官網"), "{id}：{}", r.message);
        }
    }

    #[test]
    fn 清單標_verified_的每一家都有對應的安裝流程_反過來也是_6613() {
        for def in super::super::catalog::tools() {
            assert_eq!(installer_of(&def.id).is_some(), def.install == InstallKind::Verified, "{}：清單標記與分派不一致", def.id);
        }
        assert_eq!(installer_of("claude"), Some(Installer::Claude));
        assert_eq!(installer_of("codex"), Some(Installer::Codex));
        assert_eq!(installer_of("agy"), Some(Installer::Agy));
    }

    #[test]
    fn 清單標了_verified_但沒有寫好流程的_也不裝() {
        let fake = ToolDef {
            id: "grok".into(),
            label: "Grok".into(),
            binary: "grok".into(),
            engine: "grok".into(),
            install: InstallKind::Verified,
            login_argv: vec![],
            install_blurb: String::new(),
            login_blurb: String::new(),
        };
        let e = run_install(&fake).unwrap_err();
        assert!(e.contains("請到官網"), "{e}");
    }

    const GLOBAL_NPM: &str = "npm 全域安裝";

    fn suspicious(line: &str) -> Option<&'static str> {
        let low = line.to_ascii_lowercase();
        let has = |a: &str, b: &str| low.contains(&[a, b].concat());
        if has("| ", "iex") || has("|", "iex") {
            return Some("管線交給 iex 執行");
        }
        if has("invoke-", "expression") || has("download", "string") {
            return Some("PowerShell 直接執行下載的文字");
        }
        // irm 要是獨立的字（前面不是英數字），才不會抓到 confirm、firm 之類
        let pat = ["ir", "m "].concat();
        if low.match_indices(&pat).any(|(i, _)| i == 0 || !low.as_bytes()[i - 1].is_ascii_alphanumeric()) {
            return Some("PowerShell 下載指令");
        }
        let fetch = has("cur", "l ") || has("wge", "t ");
        if fetch && (has("| ", "bash") || has("|", "bash") || has("| ", "sh") || has("|", "sh ")) {
            return Some("下載後管線交給 shell");
        }
        if has("\"install\", ", "\"-g\"") || has("\"i\", ", "\"-g\"") {
            return Some(GLOBAL_NPM);
        }
        None
    }

    #[test]
    fn 守衛認得舊的寫法_也不誤抓巧合() {
        // 舊版 install.rs 實際有過的三種（拼接組出，不讓守衛掃到這個測試本身）
        let old_ps = ["\"Set-ExecutionPolicy ...; ", "ir", "m {url} | ", "iex\""].concat();
        let old_sh = ["let script = format!(\"", "curl -fsSL {url} | ", "bash\");"].concat();
        let old_npm = [".args([\"install\", ", "\"-g\", package])"].concat();
        for s in [&old_ps, &old_sh, &old_npm] {
            assert!(suspicious(s).is_some(), "要抓到：{s}");
        }
        for ok in ["if confirm < begin {", "on_activity: Arc::new(move || sh_act.x())", "prepare_with(a, &c, true, |_| short.map(String::from))", "runner.run(pi, &[\"install\".to_string(), ext])"] {
            assert!(suspicious(ok).is_none(), "不該抓：{ok}");
        }
    }

    #[test]
    fn 登入終端機跑的是登入指令_程式名稱不會多打一次() {
        let line = |id: &str| {
            let def = tool(id).unwrap();
            assert_eq!(def.login_argv[0], def.binary, "{id}：第一個字是程式名稱");
            unix_login_line(&def.binary, login_args(def))
        };
        assert_eq!(line("claude"), "claude auth login");
        assert_eq!(line("codex"), "codex login");
        assert_eq!(line("grok"), "grok login");
        assert_eq!(line("agy"), "agy");
        assert_eq!(line("pi"), "pi");
        assert_eq!(line("mcode"), "mcode login");
        assert_eq!(unix_login_line("/home/me/my tools/claude", login_args(tool("claude").unwrap())), "'/home/me/my tools/claude' auth login");
    }

    #[test]
    fn 登入終端機的指令列_程式路徑加引號_含空白與中文都不被切開() {
        let args = vec!["auth".to_string(), "login now".to_string()];
        assert_eq!(windows_login_cmdline(r"C:\Users\牧 陽\.local\bin\claude.exe", &args), r#""C:\Users\牧 陽\.local\bin\claude.exe" auth "login now""#);
        assert_eq!(windows_login_cmdline("claude", &[]), r#""claude""#);
    }

    #[test]
    fn 登入終端機用偵測到的完整路徑_不再叫裸名字() {
        let src = include_str!("install.rs");
        assert!(src.contains("resolve_binary(&def.binary)"), "open_login_terminal 要用 resolve_binary 的結果");
    }

    /// 守衛（#933 PR-1）：整個 Rust 程式碼裡不能再有「把下載來的腳本直接執行」或 npm 全域安裝。只看程式碼行（略過 `//` 開頭的註解行）
    #[test]
    fn 原始碼裡沒有執行下載腳本或_npm_全域安裝() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut stack = vec![root];
        let mut hits = vec![];
        let mut files = 0;
        while let Some(dir) = stack.pop() {
            for e in std::fs::read_dir(&dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    stack.push(p);
                    continue;
                }
                if p.extension().and_then(|x| x.to_str()) != Some("rs") {
                    continue;
                }
                files += 1;
                if p.ends_with(std::path::Path::new("launch").join("perm_risk.rs")) {
                    continue;
                }
                let only_npm = p.ends_with(std::path::Path::new("agent_setup").join("npm_install.rs"));
                let src = std::fs::read_to_string(&p).unwrap();
                for (n, line) in src.lines().enumerate() {
                    if line.trim_start().starts_with("//") {
                        continue;
                    }
                    if let Some(why) = suspicious(line).filter(|why| !(only_npm && *why == GLOBAL_NPM)) {
                        hits.push(format!("{}:{}：{why}", p.display(), n + 1));
                    }
                }
            }
        }
        assert!(files > 50, "守衛沒讀到程式碼（{files} 個檔）");
        assert!(hits.is_empty(), "不能執行下載來的腳本；npm 全域安裝只能寫在 agent_setup/npm_install.rs：\n{}", hits.join("\n"));
    }
}
