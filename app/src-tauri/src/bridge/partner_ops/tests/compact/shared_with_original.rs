//! #2990 本機交接（壓縮自動交接、工作管理員的「交接」鈕）走本機副本，但這兩件事要和原本那份一樣：
//! 等前任太久照樣通知擁有者；「同一位夥伴一次一件」和遠端操作共用。全部走本機交接入口。
use super::abandon::Hold;
use super::*;

/// 和工作管理員按「交接」同一條（`run_handover` 的 auto=false）
async fn press_handover(ops: Arc<PartnerOps>) {
    ops.run_handover("sid-220".into(), DisplayName::new("目標"), 1, false, None).await;
}

fn partner_rig(o: Opt) -> (Rig, String) {
    let r = rig(o);
    write_old_transcript(&r);
    r.os().started.lock().unwrap().insert(220, 1_000);
    let me = rig_partner(&r, "目標");
    (r, me)
}

#[tokio::test]
async fn _2990_本機交接等前任太久_通知擁有者() {
    let (r, _) = partner_rig(Opt::default());
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.env.wait_ms.store(3 * 60 * MIN, Ordering::SeqCst);
    r.env.poll_ms.store(MIN, Ordering::SeqCst);
    // 假時鐘每睡一次走 1 分鐘；第 20 次時前任把交接寫好
    let (told_path, sleeps) = (r.env.told_path.clone(), AtomicUsize::new(0));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if sleeps.fetch_add(1, Ordering::SeqCst) + 1 == 20 {
            let p = told_path.lock().unwrap().clone().expect("已經請前任寫過交接");
            std::fs::write(p, "# 交接\n前任寫的內容").unwrap();
        }
    }));
    press_handover(r.ops.clone()).await;
    let notices: Vec<(String, u64)> = r.env.notices.lock().unwrap().iter().map(|n| (n.0.clone(), n.2)).collect();
    assert_eq!(notices, vec![("目標".to_string(), 15)], "{:?}", r.log.recent());
    assert!(r.log.has("已通知擁有者（notify=sent）"), "{:?}", r.log.recent());
}

#[tokio::test]
async fn _2990_本機交接中_同一位的遠端操作被擋_關閉照換班規則放行_做完放行() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    write_old_transcript(&r);
    r.os().started.lock().unwrap().insert(220, 1_000);
    let me = rig_partner(&r, "目標");
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let hold = Hold::install(&r, |_| {});
    let task = tokio::spawn(press_handover(r.ops.clone()));
    assert!(hold.reached().await, "{:?}", r.log.recent());
    st.lock().unwrap().ops = vec![json!({ "id": "r1", "name": "目標", "op": "rename", "new_name": "新名", "partner_id": me, "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    assert_eq!((res[0]["status"].as_str(), res[0]["detail"].as_str()), (Some("failed"), Some("這個視窗正在處理上一個操作，請稍後再試")), "{res:?}");
    assert_eq!(r.ops.take_turn(&me, "close").1, Turn::CloseDuringHandoff, "等前任寫交接時，本人按關閉照樣放行");
    let path = r.env.told_path.lock().unwrap().clone().unwrap();
    std::fs::write(path, "# 交接\n前任寫的內容").unwrap();
    hold.release();
    task.await.unwrap();
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First, "做完要放掉：{:?}", r.log.recent());
    assert!(r.ops.handing.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _2990_遠端操作中_按交接不動手_做完可以再按() {
    let (r, me) = partner_rig(Opt::default());
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First);
    press_handover(r.ops.clone()).await;
    assert!(r.env.told.lock().unwrap().is_empty(), "不請前任寫交接：{:?}", r.log.recent());
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::Busy, "遠端那一件的位子不能被放掉");
    r.ops.release(std::slice::from_ref(&me));
    press_handover(r.ops.clone()).await;
    assert_eq!(r.launched().len(), 1, "{:?}", r.log.recent());
}

#[tokio::test]
async fn _2990_遠端操作中_自動交接延後_不寄信不耗掉這一輪_做完下一次巡檢就叫() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(93.0), NOW + 60_000);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    let me = r.ops.partner_of_session("sid-220").unwrap().to_string();
    assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First);
    r.ops.compact_round(true, 2, quota_ok).await;
    assert!(wait_for(|| ledger_entry(&file)["round"] == json!(0)).await, "這一輪不算叫過：{:?}", r.log.recent());
    assert_ne!(r.ops.compact_probe().0["sid-220"].state, "handing");
    assert!(r.env.told.lock().unwrap().is_empty() && got.lock().unwrap().is_empty(), "不動手、不寄信");
    r.ops.release(std::slice::from_ref(&me));
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, quota_ok).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    assert_eq!(got.lock().unwrap()[0]["kind"], json!("auto"));
}

#[tokio::test]
async fn _2990_本機交接失敗或出意外_位子都有放掉() {
    for case in ["請求送不進去", "背景工作出意外"] {
        let (r, me) = partner_rig(Opt::default());
        if case == "請求送不進去" {
            r.env.tell_fails.store(true, Ordering::SeqCst);
        } else {
            r.env.write_on_tell.store(false, Ordering::SeqCst);
            *r.os().on_sleep.lock().unwrap() = Some(Box::new(|| panic!("測試用的意外")));
        }
        press_handover(r.ops.clone()).await;
        assert!(r.log.has("失敗"), "{case}：{:?}", r.log.recent());
        assert!(r.launched().is_empty(), "{case}");
        assert_eq!(r.ops.take_turn(&me, "rename").1, Turn::First, "{case}：位子要放掉");
        assert!(r.ops.handing.lock().unwrap().is_empty(), "{case}");
    }
}
