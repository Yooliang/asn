use super::*;

#[test]
fn _3816_終端服務底下的程序_兩種平台的程序名都認得() {
    for mux in [MUX_SERVER, MUX_SERVER_COMM] {
        let table = vec![Proc { pid: 500, ppid: 1, name: mux.into() }, Proc { pid: 501, ppid: 500, name: "bash".into() }, Proc { pid: 502, ppid: 501, name: "claude".into() }];
        assert_eq!(mux_ancestor(&table, 502, &|x| (x == 500).then_some(9_000)), Some((500, 9_000)), "{mux}");
    }
    let other = vec![Proc { pid: 500, ppid: 1, name: "wezterm".into() }, Proc { pid: 502, ppid: 500, name: "claude".into() }];
    assert_eq!(mux_ancestor(&other, 502, &|_| Some(9_000)), None, "不是終端服務就不認");
}

#[cfg(not(windows))]
#[test]
fn _3816_linux_的終端服務程序名是執行檔名的前十五個字() {
    assert_eq!(MUX_SERVER_COMM, &crate::launch::mux::MUX_EXE[..15]);
}
