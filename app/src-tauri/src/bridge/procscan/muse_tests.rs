use super::*;

fn p(pid: u32, exe: &str, cmd: &str) -> ProcInfo {
    ProcInfo { pid, ppid: 1, exe: exe.into(), cmdline: cmd.split(' ').map(String::from).collect(), start_secs: None, light: false }
}

#[test]
fn 自己在終端機開的_muse_會列出來_引擎是_muse_code_名字寫_muse() {
    let t = [p(11, "muse", "muse --model muse-spark-1.2"), p(12, "muse.exe", "muse.exe exec fix"), p(13, "muse", "muse acp"), p(14, "muse", "muse login")];
    let r = scan(&t, 999);
    assert_eq!(r.iter().map(|a| a.name()).collect::<Vec<_>>(), ["muse · muse spark 1.2 #11（前景）", "muse #12（背景）", "muse #13（背景）"]);
    assert!(r.iter().all(|a| a.engine == "muse-code"));
}

#[test]
fn 經_pi_用_meta_的_名單看得出是_muse_的型號() {
    let r = scan(&[p(11, "pi", "pi --provider meta --model muse-ember-1.1")], 999);
    assert_eq!((r[0].engine.as_str(), r[0].model.as_deref()), ("pi", Some("muse ember 1.1")));
}
