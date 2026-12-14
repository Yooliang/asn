use super::*;

#[test]
fn _4087_windows_安裝檔不附視窗程式_有指令工具和服務程式就找得到() {
    let installed = tempfile::tempdir().unwrap();
    let dir = installed.path().to_path_buf();
    std::fs::write(dir.join("wezterm.exe"), b"MZ").unwrap();
    assert!(locate_with(None, Some(dir.clone()), &RealFs).is_err(), "只有指令工具不算找到");
    std::fs::write(dir.join("wezterm-mux-server.exe"), b"MZ").unwrap();
    let found = locate_with(None, Some(dir.clone()), &RealFs).expect("安裝檔沒有視窗程式也要找得到");
    assert_eq!((found.gui.clone(), found.cli.clone()), (None, dir.join("wezterm.exe")));
    assert_eq!(found.gui_path().unwrap_err(), NO_GUI);
    std::fs::remove_file(dir.join("wezterm.exe")).unwrap();
    assert!(locate_with(None, Some(dir), &RealFs).is_err(), "沒有指令工具不算找到");
}
