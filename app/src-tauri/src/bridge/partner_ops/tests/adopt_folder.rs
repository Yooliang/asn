use super::*;

#[test]
fn 接手前走跟開夥伴同一份資料夾檢查() {
    let cases: [(&str, fn(&Rig) -> String); 2] = [
        ("不在允許清單", |r| {
            let other = r.tmp.path().join("別的資料夾");
            std::fs::create_dir_all(&other).unwrap();
            other.to_str().unwrap().to_string()
        }),
        ("資料夾不存在", |r| r.tmp.path().join("不存在").to_str().unwrap().to_string()),
    ];
    for (what, folder) in cases {
        let r = rig(Opt::default());
        let cwd = folder(&r);
        grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": cwd, "opened_at": "" }]), true);
        let a = with_acp(&r, &["Grok"]);
        let res = adopt_run(&r, "grok #7001（前景）");
        assert_eq!(res.status, "failed", "{what}：{}", res.detail);
        assert!(res.detail.contains("工作資料夾不在允許清單裡，所以沒有接手"), "{what}：{}", res.detail);
        assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty(), "{what}");
    }
}
