use super::super::tests::{default_profiles, make, started_args};

const SID: &str = "01a16c6d-6842-71c0-a78d-911586798d88";

#[test]
fn _6519_接手的_grok_終端_帶_resume_與原對話_開在原資料夾_標題是接手的名字() {
    let rig = make(default_profiles(), vec![]);
    let titles = ["grok-接手-專案".to_string(), "grok-接手-專案-01a1".to_string()];
    assert_eq!(rig.svc.resume_grok(&rig.cwd, SID, None, &titles, &rig.config).unwrap(), titles[0]);
    assert_eq!(rig.svc.resume_grok(&rig.cwd, SID, Some("default"), &titles, &rig.config).unwrap(), titles[1], "同名的已經開著就用帶尾碼的");
    let starts = started_args(&rig.runner);
    assert_eq!(starts[0], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-1", "--", "C:/bin/grok.exe", "--resume", SID]);
    assert_eq!(starts[1][6..], ["--", "C:/bin/grok.exe", "--resume", SID, "--permission-mode", "default"], "#6523 帶著原本的權限模式");
    let set: Vec<String> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).filter_map(|a| a.last().cloned()).collect();
    assert!(set.contains(&"ASN:1 grok-接手-專案".to_string()) && set.contains(&"ASN:2 grok-接手-專案-01a1".to_string()), "{set:?}");
}

#[test]
fn _6519_對話編號長得像參數或資料夾沒授權_都不開終端() {
    let rig = make(default_profiles(), vec![]);
    let names = ["grok-接手-x".to_string()];
    for bad in ["--yolo-1", "-aaaaaaaa", "../../etc/passwd", "01a16c6d 6842", ""] {
        assert!(rig.svc.resume_grok(&rig.cwd, bad, None, &names, &rig.config).unwrap_err().contains("識別碼格式不對"), "{bad}");
    }
    assert!(rig.svc.resume_grok(&rig.cwd, SID, Some("bypassPermissions"), &names, &rig.config).unwrap_err().contains("權限模式不能帶過去"));
    assert!(rig.svc.resume_grok("D:/別的資料夾", SID, None, &names, &rig.config).is_err());
    let mut off = default_profiles();
    off.remove("grok");
    let rig2 = make(off, vec![]);
    assert!(rig2.svc.grok_ready(&rig2.config).unwrap_err().contains("沒有 grok"));
    assert!(started_args(&rig.runner).is_empty() && started_args(&rig2.runner).is_empty());
}
