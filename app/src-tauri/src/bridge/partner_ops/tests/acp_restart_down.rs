use super::*;

#[test]
fn 重開背景夥伴_新的沒有起來_回失敗並寫原因() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["起不來", "Gemini"]);
    let res = acp_run(&r, "restart", json!({ "name": "起不來" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "舊的關掉了，但沒有重新開起來：找不到 grok"));
    let res = acp_run(&r, "restart", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*a.calls.lock().unwrap(), ["restart 起不來", "restart Gemini"]);
}

#[test]
fn 喚醒_原本的資料夾搬走了_說不存在_不叫人去加允許清單() {
    let r = resume_rig(Opt::default());
    std::fs::remove_dir_all(&r.work).unwrap();
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[]));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "原本的工作資料夾已經不存在了"));
    assert!(r.launched().is_empty());

    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    std::fs::remove_dir_all(r.work.join("專案")).unwrap();
    let res = resume(&r, "Pi妹妹", SID_A);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "原本的工作資料夾已經不存在了"));
    assert!(r.env.pi_launched.lock().unwrap().is_empty());
}
