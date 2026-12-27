use super::*;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

fn proc_dir(root: &Path, pid: u32, comm: &str, stdin: Option<&str>) {
    let d = root.join(pid.to_string());
    fs::create_dir_all(d.join("fd")).unwrap();
    fs::write(d.join("comm"), format!("{comm}\n")).unwrap();
    fs::write(d.join("stat"), format!("{pid} ({comm}) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 12345 0 0")).unwrap();
    fs::write(d.join("cmdline"), format!("{comm}{}", "\0".repeat(40))).unwrap();
    if let Some(t) = stdin {
        symlink(t, d.join("fd").join("0")).unwrap();
    }
}

#[test]
fn _4975_linux_沒人在終端機操作的程序標背景_終端機裡的與讀不到的照舊() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("stat"), "cpu  1 2 3\nbtime 1800000000\nprocesses 9\n").unwrap();
    proc_dir(root, 31337, "pi", Some("/dev/pts/3"));
    proc_dir(root, 31338, "pi", Some("pipe:[4026531]"));
    proc_dir(root, 31339, "pi", Some("socket:[12037508]"));
    proc_dir(root, 31340, "codex", Some("/dev/null"));
    proc_dir(root, 31341, "pi", None);
    proc_dir(root, 31342, "claude", Some("/dev/tty1"));
    assert_eq!(stdin_on_terminal(root, 31337), Some(true));
    assert_eq!(stdin_on_terminal(root, 31338), Some(false));
    assert_eq!(stdin_on_terminal(root, 31341), None);
    let mut procs = scan(&imp::table_at(root), 99_999);
    mark_unattended(&mut procs, &|pid| stdin_on_terminal(root, pid));
    let names: Vec<String> = procs.iter().map(ProcAgent::name).collect();
    assert_eq!(names, ["claude #31342", "codex #31340（背景）", "pi #31337", "pi #31338（背景）", "pi #31339（背景）", "pi #31341"]);
}

#[test]
fn _4975_標背景只動不分前景背景的條目() {
    let mut procs = vec![
        ProcAgent { pid: 7, engine: "pi".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None },
        ProcAgent { pid: 8, engine: "pi".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: true, partner_id: None, context: None },
    ];
    mark_unattended(&mut procs, &|_| Some(false));
    assert_eq!(procs.iter().map(ProcAgent::name).collect::<Vec<_>>(), ["pi #7（前景）", "pi #8（背景）"]);
}

#[test]
fn _4975_收發室每輪名單都會標出背景的_linux_程序() {
    let src = include_str!("../core/roster_upload.rs").replace("\r\n", "\n");
    let scan = src.split("super::procscan::scan_excluding(&table, std::process::id(), &registered);").nth(1).expect("名單先掃程序");
    assert!(scan.contains("super::procscan::mark_unattended(&mut procs, &|pid| super::procscan::stdin_on_terminal(std::path::Path::new(\"/proc\"), pid));"));
}
