//! #3066：Claude 換班做完記一行系統小字（遠端下令、重啟後補報）。本機交接那條路在 compact/chat_note.rs。
//! 還原驗證：`execute_claude` 換回直接呼叫 `handover` → 遠端那支紅；`report_left` 不補寄 → 重啟那支紅。
use super::*;

fn arrange(r: &Rig, how: &str) {
    match how {
        "ok" => {}
        // 舊視窗關了、新視窗送出但沒看到
        "unconfirmed" => *r.env.appear.lock().unwrap() = None,
        // 舊視窗關了、開窗回錯
        "launch_failed" => {
            *r.env.appear.lock().unwrap() = None;
            *r.env.launch_err.lock().unwrap() = Some(("開不起來".into(), false));
        }
        // 交接檔一直沒寫出來：沒有關任何視窗
        "never_written" => r.env.write_on_tell.store(false, Ordering::SeqCst),
        other => panic!("{other}"),
    }
}

async fn remote(how: &str, old_backend: bool) -> (Value, Vec<Value>) {
    let st = Arc::new(Mutex::new(Srv { no_chat_note: old_backend, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    arrange(&r, how);
    st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "目標", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    let notes = st.lock().unwrap().notes.clone();
    for n in &notes {
        assert_eq!(n, &json!({ "partner_id": id, "code": n["code"] }), "只給夥伴代號與代碼");
    }
    if old_backend {
        assert!(r.log.has("chat-note handover_ok"), "寄不成要寫 log：{:?}", r.log.recent());
    }
    (res[0].clone(), notes)
}

#[tokio::test]
async fn _3066_遠端換班_照舊視窗關了沒給代碼_結果帶_noted() {
    for (how, status, code) in [("ok", "ok", "handover_ok"), ("unconfirmed", "unconfirmed", "handover_noshow"), ("launch_failed", "failed", "handover_noshow"), ("never_written", "failed", "handover_kept")] {
        let (res, notes) = remote(how, false).await;
        assert_eq!(res["status"], status, "{how}：{res}");
        assert_eq!(notes.iter().map(|n| n["code"].as_str().unwrap()).collect::<Vec<_>>(), [code], "{how}：{res}");
        if how == "ok" {
            assert_eq!(res["result"]["note_rid"], json!("00000000-0000-0000-0000-000000003163"), "{how}：{res}");
            assert!(res["result"].get("noted").is_none(), "{how}：{res}");
        } else {
            assert_eq!(res["result"]["noted"], json!(true), "{how}：{res}");
            assert!(res["result"].get("note_rid").is_none(), "{how}：{res}");
        }
    }
}

#[tokio::test]
async fn _3066_舊後台沒有這個動作_結果不帶_noted_寫_log() {
    let (res, notes) = remote("ok", true).await;
    assert!(notes.is_empty());
    assert_eq!(res["status"], "ok");
    assert!(res["result"].get("noted").is_none(), "{res}");
}

#[tokio::test]
async fn _3066_重啟後補報_還沒動手的記沒有換班_只寄一次_動手到一半不寫() {
    for (acting, want) in [(false, 1), (true, 0)] {
        let st = Arc::new(Mutex::new(Srv { result_code: 500, ..Default::default() }));
        let r = rig_with_server(Opt::default(), st.clone());
        let left = json!([{ "id": "left-1", "started_ms": 1, "acting": acting, "partner_id": "p_0123456789abcdef0123" }]);
        std::fs::write(r.tmp.path().join("remote-handovers.json"), left.to_string()).unwrap();
        r.ops.pull().await; // 結果回報失敗，下次再試
        st.lock().unwrap().result_code = 0;
        r.ops.pull().await;
        let s = st.lock().unwrap();
        assert_eq!(s.notes.len(), want, "{:?}", s.notes);
        let last = s.results.last().unwrap();
        assert_eq!(last["result"]["noted"].as_bool().unwrap_or(false), !acting, "{last}");
        if !acting {
            assert_eq!(s.notes[0], json!({ "partner_id": "p_0123456789abcdef0123", "code": "handover_kept" }));
        }
    }
}
