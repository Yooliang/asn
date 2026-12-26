use super::*;

fn in_folder<'a>(agents: &'a [Value], folder: &str) -> &'a Value {
    agents.iter().find(|a| a["engine"] == "codex" && a["cwd_label"] == folder).unwrap_or_else(|| panic!("{folder} 的 Codex 視窗不在名單：{agents:?}"))
}

fn unread_threads() -> Vec<Value> {
    vec![
        json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000}),
        json!({"id": CB, "name": "視窗乙", "cwdName": "proj-b", "updatedAt": 2000, "turnsError": "turns list exploded"}),
    ]
}

#[tokio::test]
async fn codex_turns_list_讀不到_名單是狀態不明不是閒置_codex_條目帶_codex_來源_claude_帶自己的來源_4488() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), unread_threads(), &[CA, CB], true, false, &[]);
    let h = codex_eh(&cx, &[("T-甲", "idle")]).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    let unread = in_folder(&agents, "proj-b");
    assert_ne!(unread["status"], "idle", "{agents:?}");
    assert_eq!(unread["status"], "unknown", "{agents:?}");
    assert_eq!(unread["state_source"], "codex-app-server", "{agents:?}");
    assert_eq!(in_folder(&agents, "proj-a")["status"], "idle", "{agents:?}");
    assert_eq!(in_folder(&agents, "proj-a")["state_source"], "codex-app-server", "{agents:?}");
    let claude = agents.iter().find(|a| a["engine"] == "claude").unwrap_or_else(|| panic!("{agents:?}"));
    assert_eq!(claude["state_source"], "claude-session", "{agents:?}");
    assert!(cx.calls().iter().any(|c| c["method"] == "thread/turns/list" && c["params"]["threadId"] == CB), "真的有去讀 turn");
}

#[tokio::test]
async fn codex_健康不_ok_照舊蓋成_login_required_與_limit_讀不到_turn_的也一樣_4488() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), unread_threads(), &[CA, CB], false, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    for folder in ["proj-a", "proj-b"] {
        assert_eq!(in_folder(&agents, folder)["status"], "login-required", "{agents:?}");
        assert_eq!(in_folder(&agents, folder)["state_source"], "codex-app-server", "{agents:?}");
    }
    cx.set_state(|s| {
        s["login"] = json!(true);
        s["limit"] = json!(true);
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    for folder in ["proj-a", "proj-b"] {
        assert_eq!(in_folder(&agents, folder)["status"], "limit", "{agents:?}");
    }
    cx.set_state(|s| s["limit"] = json!(false));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    assert_eq!((in_folder(&agents, "proj-a")["status"].as_str(), in_folder(&agents, "proj-b")["status"].as_str()), (Some("idle"), Some("unknown")), "{agents:?}");
}
