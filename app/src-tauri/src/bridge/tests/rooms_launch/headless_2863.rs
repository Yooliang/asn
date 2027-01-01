//! #2863 3c：沒有視窗版的名單摘要與拒絕訊息。沿用上層的假環境與假後台。
use super::*;


#[tokio::test]
async fn _2863_3c_沒有視窗也沒有內建終端服務_摘要不帶_asn終端_硬送過來就拒絕() {
    let mut l = lharness(|s, p| term_env(s, p, |e| { e.windowless = true; e.term_active = std::sync::atomic::AtomicBool::new(false); }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.core.refresh_roster(T0).await;
    assert!(term_ids(&l.h).is_empty(), "{:?}", term_ids(&l.h));
    assert!(l.h.fr.rosters().last().unwrap()["launcher"]["profiles"].as_array().is_some_and(|a| !a.is_empty()), "其他項目照舊");
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "failed", "detail": launcher::HEADLESS_NO_TERM})]);
    assert!(l.env.term_started.lock().unwrap().is_empty());
}

/// 沒有設定頁：「不開放」的原因要講在那台能做的事
#[tokio::test]
async fn _2863_3c_沒有視窗版_不開放的原因講在那台能做的事() {
    for (err, want) in [(launcher::NO_CONFIG, launcher::HEADLESS_CLOSED_NO_CONSENT), (launcher::NO_CWD, launcher::HEADLESS_CLOSED_NO_CWD)] {
        let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.windowless = true; e.config_err = Mutex::new(Some(err.to_string())); }), (30_000, 60_000, 20)).await;
        l.h.core.refresh_roster(T0).await;
        let last = l.h.fr.rosters().last().unwrap().clone();
        assert_eq!((&last["launcher"], &last["launch_closed_reason"]), (&Value::Null, &json!(want)), "{err}");
    }
}

/// 正式環境的宣告：沒有 gui 的建置才算沒有視窗版
#[test]
fn _2863_3c_正式環境的宣告跟建置一致() {
    let d = tempfile::tempdir().unwrap();
    crate::test_guard::isolate_launcher_file(); // 建構時就會解析啟動設定檔位置，不能落到本機真的那個
    assert_eq!(launcher::SystemEnv::new(d.path().to_path_buf()).windowless(), cfg!(not(feature = "gui")));
}

/// 本機有 launcher.json、遠端管理關著：無視窗版拒絕（理由同「沒開放」）；視窗版照舊放行
#[test]
fn _2863_3c_遠端管理關著_有啟動設定檔也不開窗() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("launcher.json");
    let cfg = json!({"cwd_allow": [d.path()], "profiles": {"default": {"label": "一般", "command": "claude", "args": ["-n", "{name}"]}}});
    std::fs::write(&file, cfg.to_string()).unwrap();
    crate::test_guard::isolate_launcher_file(); // 建構時就會解析啟動設定檔位置，不能落到本機真的那個
    let env = launcher::SystemEnv::new(d.path().to_path_buf());
    let off = env.build_from(file.clone(), false);
    if cfg!(feature = "gui") {
        assert!(off.is_ok(), "{:?}", off.err());
    } else {
        assert_eq!(launcher::closed_reason_of(&off), Some(launcher::CLOSED_NO_CONSENT));
        let on = env.build_from(file, true);
        assert!(on.is_ok(), "打開之後照用這個檔：{:?}", on.err());
    }
}

/// 同一件事經名單與開窗實際用的 `config()`：同意與否是它從本機設定讀的，不能寫死
#[test]
fn _2863_4_config_照本機的遠端管理開關決定開不開放() {
    use launcher::LaunchEnv;
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("launcher.json");
    let cfg = json!({"cwd_allow": [d.path()], "profiles": {"default": {"label": "一般", "command": "claude", "args": ["-n", "{name}"]}}});
    std::fs::write(&file, cfg.to_string()).unwrap();
    crate::test_guard::isolate_launcher_file();
    let mut env = launcher::SystemEnv::new(d.path().to_path_buf());
    assert!(env.file.is_none(), "平常每次讀都重找位置，開著的時候才放進舊位置的也讀得到");
    env.file = Some(file);
    let set = |on| crate::settings::account_security::put(d.path(), "remote_launch", on).unwrap();
    set(false);
    let off = env.config(true);
    if cfg!(feature = "gui") {
        assert!(off.is_ok(), "{:?}", off.err());
    } else {
        assert_eq!(launcher::closed_reason_of(&off), Some(launcher::CLOSED_NO_CONSENT));
    }
    set(true);
    let on = env.config(true);
    assert!(on.is_ok(), "{:?}", on.err());
}

#[tokio::test]
async fn _8607_沒有視窗但內建終端服務在用_遠端開_asn終端照開() {
    let mut l = lharness(|s, p| term_env(s, p, |e| e.windowless = true), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.core.refresh_roster(T0).await;
    assert!(!term_ids(&l.h).is_empty(), "名單摘要要放 asn終端那兩項");
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-終端1", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0).await;
    assert!(!results(&l.h).iter().any(|r| r["detail"] == json!(launcher::HEADLESS_NO_TERM)), "{:?}", results(&l.h));
    assert_eq!(l.env.term_started.lock().unwrap().len(), 1, "{:?}", results(&l.h));
}
