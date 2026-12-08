//! asn#3061：不只一個 Claude 設定資料夾
use super::*;

#[test]
fn _3061_清掉結束的視窗_兩個資料夾只刪對得上的那一個() {
    let r = rig(Opt::default());
    let other = r.tmp.path().join("other-sessions");
    std::fs::create_dir_all(&other).unwrap();
    // 另一個資料夾裡同一個程序編號、別段對話的檔
    write_session(&other, 220, "sid-unrelated", "別段", "idle", r.work.to_str().unwrap());
    let dirs = OpsDirs { sessions: vec![other.clone(), r.sessions.clone()].into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() };
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), dirs, Arc::new(|_, _| false));
    r.os().alive.lock().unwrap().remove(&220);
    ops.forget_session(&switch::Target { pid: 220, session_id: "sid-220".into(), name: "目標".into(), cwd: String::new(), status: None, args: vec![] });
    assert!(!r.sessions.join("220.json").exists(), "對得上的那個在第二個資料夾，也要清掉");
    assert!(other.join("220.json").exists(), "別段對話的檔不碰");
}

#[test]
fn _3061_真實環境版_每個資料夾的對話紀錄都看_grok_資料夾跟著家目錄() {
    let tmp = tempfile::tempdir().unwrap();
    let (home, a, b) = (tmp.path().join("home"), tmp.path().join("elsewhere").join("cfg"), tmp.path().join("home").join(".claude"));
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let sessions: crate::claude_dirs::Dirs = vec![a.join("sessions"), b.join("sessions")].into();
    let ops = PartnerOps::system(relay, Arc::new(BridgeLog::new(None)), tmp.path().join("data"), tmp.path().join("handoff"), sessions, tmp.path().join("status"), &home, "T-收發室".into(), Arc::new(|| 0));
    assert_eq!(ops.dirs.projects, crate::claude_dirs::Dirs::from(vec![a.join("projects"), b.join("projects")]));
    assert_eq!(ops.grok_home.lock().unwrap().clone(), Some(crate::bridge::engines::grok_adopt::grok_home_of(&home)));
}

#[test]
fn _3061_喚醒_有資料夾讀不開而對話可能開在那邊_不開第二個視窗() {
    let r = resume_rig(Opt::default());
    // 這段對話的紀錄在自己這一邊；自己這一邊的 sessions 讀不開（放一個同名的檔），別邊讀得開
    let other = r.tmp.path().join("other").join("sessions");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::remove_dir_all(&r.sessions).unwrap();
    std::fs::write(&r.sessions, "x").unwrap();
    let dirs = OpsDirs { sessions: vec![r.sessions.clone(), other].into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() };
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    let ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), dirs, Arc::new(|_, _| false));
    ops.set_directory(r.ops.directory.lock().unwrap().clone().unwrap());
    let res = ops.execute(&mk_op("resume", json!({ "name": "離線夥伴", "session_id": SID, "partner_id": id.to_string() })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", crate::claude_dirs::UNSEEN_REFUSAL));
    assert!(r.launched().is_empty());
}

#[cfg(unix)]
#[test]
fn _3061_喚醒_只有個別記錄讀不開_不擋() {
    // 沒在跑的殘檔；執行中的記錄（自己這個測試程序），而對話在它啟動之後沒寫過
    for pid in [u32::MAX - 1, std::process::id()] {
        let r = resume_rig(Opt::default());
        // 原地放同名的資料夾＝這一個檔讀不開
        std::fs::create_dir_all(r.sessions.join(format!("{pid}.json"))).unwrap();
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        for f in crate::launch::resume::transcript_files(&crate::claude_dirs::Dirs::from(&r.projects), SID, None) {
            std::fs::File::options().write(true).open(f).unwrap().set_times(std::fs::FileTimes::new().set_modified(old)).unwrap();
        }
        let res = r.ops.execute(&mk_op("resume", json!({ "name": "離線夥伴", "session_id": SID, "partner_id": rig_closed(&r, "claude", "離線夥伴", SID).to_string() })));
        assert_ne!(res.detail, crate::claude_dirs::UNSEEN_REFUSAL, "{pid}");
        assert!(!r.launched().is_empty(), "{pid}：{}", res.detail);
    }
}
