//! 開窗前信任工作資料夾（#3113）
use super::apply_codex_open_real;

fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

fn win_args() -> Vec<String> {
    sv(&["/c", "codex.cmd", "-a", "on-request"])
}

fn trusted(command: &str, args: Vec<String>, cwd: &str, windows: bool) -> (Vec<String>, usize) {
    let (mut a, logs) = (args, std::cell::Cell::new(0));
    super::trust::add_trust(&mut a, command, cwd, windows, &|_| logs.set(logs.get() + 1));
    (a, logs.get())
}

#[test]
fn 唯一出口開出來的參數帶著只限這次的資料夾信任() {
    // 使用者自己寫了接續寫法：出口不開 app-server 就放行，信任照樣要帶
    let mut a = sv(&["/c", r"C:\npm\codex.cmd", "resume", "--last"]);
    assert_eq!(apply_codex_open_real(&mut a, "cmd.exe", "codex", "小信任", r"C:\w\專 案", None), Ok(()));
    assert_eq!(a, sv(&["/c", r"C:\npm\codex.cmd", "-c",r"projects={'C:\w\專 案'={trust_level='trusted'}}", "resume", "--last"]));
}

#[test]
fn 信任參數_路徑改成反斜線_字串形包進整串命令_使用者自己寫的不蓋() {
    let (a, n) = trusted("cmd.exe", win_args(), r"\\?\C:/w/proj.v1", true);
    assert_eq!((&a[a.len() - 2..], n), (&sv(&["-c", r"projects={'C:\w\proj.v1'={trust_level='trusted'}}"])[..], 0));
    let sh = sv(&["-lc", "codex -a on-request resume t-1"]);
    let (a, _) = trusted("/bin/sh", sh, "/w/p q", false);
    assert_eq!(a[1], r"codex -a on-request -c 'projects={'\''/w/p q'\''={trust_level='\''trusted'\''}}' resume t-1");
    let own = sv(&["-c", "projects={'x'={trust_level='untrusted'}}"]);
    assert_eq!(trusted("codex", own.clone(), "/w/p", false), (own, 0));
}

#[test]
fn 信任參數_放不進命令列的路徑不加_但要留紀錄() {
    for bad in [r"C:\a&b", r"C:\it's", r"C:\100%", ""] {
        assert_eq!(trusted("cmd.exe", win_args(), bad, true), (win_args(), 1), "{bad}");
    }
}

#[test]
fn 信任參數_cmd_的執行檔與資料夾都含空白時不加_只有一邊含空白照加() {
    let spaced = sv(&["/c", r"C:\Program Files\nodejs\codex.cmd", "-a", "on-request"]);
    assert_eq!(trusted("cmd.exe", spaced.clone(), r"C:\w\a b", true), (spaced.clone(), 1));
    assert_eq!(trusted("cmd.exe", spaced, r"C:\w\ab", true).0.len(), 6);
    assert_eq!(trusted("cmd.exe", win_args(), r"C:\w\a b", true).0.len(), 6);
}

#[test]
fn 信任參數_使用者用_config_或引號寫的_projects_也不蓋() {
    for (cmd, own) in [("codex", sv(&["--config=projects.x.trust_level=untrusted"])), ("/bin/sh", sv(&["-lc", "codex -c 'projects={}'"]))] {
        assert_eq!(trusted(cmd, own.clone(), "/w/p", false), (own, 0));
    }
}
