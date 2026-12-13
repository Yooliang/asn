//! #2705 等前任寫交接的時候它又被壓縮了、交接檔還沒寫出來：這一輪作罷。
//! 不算失敗（不寄失敗信）、不關舊視窗、狀態機放開、「叫過這一輪」的紀錄留著，下一輪到門檻（80%）照常再叫。
//! 交接檔已經寫好的照常交接；後台送來的換班（不知道叫的時候壓縮過幾次）不套用，照舊等。狀態機本身的行為見 `bridge/compact/tests_abandon.rs`。
use super::*;

/// 等待迴圈的「睡覺」（假時鐘下不真的睡）是測試能動手的唯一時機：第一次睡覺時把等待迴圈停住，
/// 等測試這邊把「又被壓縮了」與巡檢做完才放行；之後每睡一次就呼叫 `later(第幾次)`。
/// 停太久（10 秒）自己放行，免得測試失敗時整個卡死
pub(super) struct Hold {
    reached: Arc<AtomicBool>,
    go: Arc<AtomicBool>,
}

impl Hold {
    pub(super) fn install(r: &Rig, later: impl Fn(usize) + Send + 'static) -> Hold {
        let (reached, go) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let (r2, g2) = (reached.clone(), go.clone());
        let sleeps = Arc::new(AtomicUsize::new(0));
        *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
            let k = sleeps.fetch_add(1, Ordering::SeqCst) + 1;
            if k == 1 {
                r2.store(true, Ordering::SeqCst);
                let t0 = std::time::Instant::now();
                while !g2.load(Ordering::SeqCst) && t0.elapsed() < std::time::Duration::from_secs(10) {
                    std::thread::sleep(std::time::Duration::from_millis(2));
                }
            } else {
                later(k);
            }
        }));
        Hold { reached, go }
    }
    /// 等待迴圈已經停在第一次睡覺
    pub(super) async fn reached(&self) -> bool {
        wait_for(|| self.reached.load(Ordering::SeqCst)).await
    }
    pub(super) fn release(&self) {
        self.go.store(true, Ordering::SeqCst);
    }
}

/// 模擬「前任在等待中又被壓縮了一次」：對話紀錄多一筆壓縮標記、用量掉下來，巡檢跑一次
async fn compacted_again_and_tick(r: &Rig, pct: f64) {
    write_compacts(r, 2);
    write_status(r, Some(pct), NOW + 5 * MIN);
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
}

/// 作罷之後狀態機已經放開：視窗不再是交接中、沒有還在等的登記
async fn released(r: &Rig) -> bool {
    wait_for(|| {
        let (view, waiting) = r.ops.compact_probe();
        waiting == 0 && view.get("sid-220").is_some_and(|v| v.state != "handing")
    })
    .await
}

#[tokio::test]
async fn _2705_自動交接等前任寫交接時又被壓縮_作罷_不算失敗_不寄信_不關舊視窗_下一輪照叫() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1); // 第 2 輪（壓縮過 1 次），N=2
    write_status(&r, Some(93.0), NOW + 60_000);
    r.env.write_on_tell.store(false, Ordering::SeqCst); // 前任忙，交接檔一直沒寫
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    let hold = Hold::install(&r, |_| {});
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(hold.reached().await, "要先叫前任寫交接、進到等待：{:?}", r.log.recent());
    assert_eq!(r.env.told.lock().unwrap().len(), 1);
    // 等的時候前任又被壓縮了（第 3 輪），交接檔還沒出現
    compacted_again_and_tick(&r, 30.0).await;
    hold.release();
    assert!(released(&r).await, "作罷之後狀態要放開：{:?}", r.log.recent());
    assert_eq!(r.ops.compact_probe().0["sid-220"].state, "remind", "畫面回到『請交接』");
    let abandon = format!("作罷（它在寫交接時又被壓縮了，這一次先不交接，舊視窗還在。之後用量再到 {}% 時，會再叫它交接一次。）", crate::bridge::compact::CONTEXT_CALL_PCT);
    assert!(r.log.has(&abandon), "{:?}", r.log.recent());
    assert!(!r.log.has("等了很久"), "不是等逾時：{:?}", r.log.recent());
    assert!(!r.log.has("沒成功"), "不是失敗：{:?}", r.log.recent());
    assert!(r.terminated().is_empty(), "舊視窗不關");
    assert_eq!(ledger_entry(&file), json!({ "round": 2, "at": NOW, "done": false }), "第 2 輪叫過的紀錄留著，沒有被標成完成");
    // 下一輪（第 3 輪）到門檻：照常再叫一次
    write_status(&r, Some(95.0), NOW + 10 * MIN);
    r.env.write_on_tell.store(true, Ordering::SeqCst);
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| r.env.told.lock().unwrap().len() == 2).await, "第 3 輪要再叫：{:?}", r.log.recent());
    assert!(r.env.told.lock().unwrap()[1].1.contains("已壓縮 2 次"), "第二封信帶新的次數");
    assert_eq!(ledger_entry(&file)["round"], json!(3));
    // 從頭到尾只有第 3 輪那一次成功的信；第 2 輪作罷沒有寄失敗信
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", got.lock().unwrap());
    assert_eq!(got.lock().unwrap()[0]["kind"], json!("auto"));
}

#[tokio::test]
async fn _2705_本人按交接等前任寫交接時又被壓縮_也作罷_結果說可以再按一次() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(40.0), NOW + 60_000);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let hold = Hold::install(&r, |_| {});
    // 和工作管理員按「交接」同一條（`run_handover` 的 auto=false）
    let ops = r.ops.clone();
    let task = tokio::spawn(async move { ops.run_handover("sid-220".into(), DisplayName::new("目標"), 1, false, Some(40)).await });
    assert!(hold.reached().await, "{:?}", r.log.recent());
    compacted_again_and_tick(&r, 30.0).await;
    hold.release();
    task.await.unwrap();
    assert!(r.log.has("作罷（它在寫交接時又被壓縮了，這一次先不交接，舊視窗還在。等用量再快滿時，可以再按一次『交接』。）"), "{:?}", r.log.recent());
    assert!(!r.log.has("等了很久"), "{:?}", r.log.recent());
    assert!(r.terminated().is_empty(), "舊視窗不關");
    assert_eq!(r.ops.compact_probe().1, 0, "做完就拿掉等待的登記");
    assert!(got.lock().unwrap().is_empty(), "手動交接本來就不寄信：{:?}", got.lock().unwrap());
}

#[tokio::test]
async fn _2705_壓縮次數沒增加就不作罷_等到交接檔寫好照常交接() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(93.0), NOW + 60_000);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    // 等待迴圈放行後第 2 次睡覺時前任把交接寫好
    let told_path = r.env.told_path.clone();
    let hold = Hold::install(&r, move |k| {
        if k == 2 {
            let p = told_path.lock().unwrap().clone().expect("已經請前任寫過交接");
            std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
            std::fs::write(&p, "# 交接\n前任寫的內容").unwrap();
        }
    });
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(hold.reached().await, "{:?}", r.log.recent());
    // 巡檢照跑，但壓縮次數沒變（還是 1 次）
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    hold.release();
    assert!(wait_for(|| ledger_entry(&file)["done"] == json!(true)).await, "照常交接完成：{:?}", r.log.recent());
    assert!(!r.log.has("作罷"), "{:?}", r.log.recent());
    assert!(r.terminated().contains(&220), "寫好了就關舊視窗、換新的");
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await);
    assert_eq!(got.lock().unwrap()[0]["kind"], json!("auto"));
}

#[test]
fn _2705_交接檔已經寫出來_就算巡檢說壓縮次數增加了_也照常交接_不丟掉寫好的() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    // 旗標一開始就是立著的：巡檢已經看到前任又被壓縮了；但前任一收到請求交接檔就寫好了（第一次輪詢就讀到）
    let mut op = r.with_partner(mk_op("handover", json!({})));
    op.abandon = Some(Arc::new(AtomicBool::new(true)));
    let res = r.ops.execute(&op);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().contains(&220), "交接檔寫好了就照常換班");
    assert_eq!(res.result.unwrap()["handoff_done"], json!(true));
}

#[tokio::test]
async fn _2705_換班接手次數不明時不套用_壓縮次數增加了照舊等到上限() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(30.0), NOW + 60_000);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    // 後台送來的換班：不知道叫的時候壓縮過幾次（沒有作罷旗標）
    let op = r.with_partner(mk_op("handover", json!({})));
    assert!(op.abandon.is_none() && op.ask.compactions.is_none());
    let hold = Hold::install(&r, |_| {});
    let ops = r.ops.clone();
    let task = tokio::task::spawn_blocking(move || ops.execute(&op));
    assert!(hold.reached().await, "{:?}", r.log.recent());
    assert_eq!(r.ops.compact_probe().1, 0, "後台的換班不登記");
    compacted_again_and_tick(&r, 30.0).await;
    hold.release();
    let res = task.await.unwrap();
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("等了很久"), "照舊等到逾時才算沒換成：{}", res.detail);
    assert!(!r.log.has("作罷"), "{:?}", r.log.recent());
}
