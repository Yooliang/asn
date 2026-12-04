//! #2705 審查意見：「叫過哪一輪」存檔的寫檔不能在持著 compact 鎖時做，也不能直接在 async 函式裡做。
//! 起因：Windows 上防毒軟體鎖著檔時，寫檔會卡好幾百毫秒、還重試好幾次；持著鎖做會擋住巡檢，在 async 函式裡做會卡住 tokio 的工作執行緒。
//! 做法：鎖內取好內容（快照），放鎖後在 blocking 執行緒寫，寫完才再進鎖記結果。
use super::*;

/// 寫檔那一刻的樣子（測試把寫檔的函式換成會記錄的版本）
#[derive(Default)]
struct Seen {
    writes: usize,
    /// 寫檔時 compact 鎖被別人持著（一直拿不到）的次數：應該是 0
    locked: usize,
    /// 寫檔時人在測試的主執行緒（current_thread 的 tokio 工作執行緒＝跑 async 函式的那一條）的次數：應該是 0，要在 blocking 執行緒
    on_async_thread: usize,
}

/// 換掉 `r.ops` 寫存檔的函式：照常寫檔，並記下寫的那一刻有沒有持鎖、在哪條執行緒。必須在測試的主執行緒呼叫
fn probe(r: &Rig) -> Arc<Mutex<Seen>> {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let (s, ops, main) = (seen.clone(), Arc::downgrade(&r.ops), std::thread::current().id());
    r.ops.compact_set_writer(Arc::new(move |file, body| {
        let ops = ops.upgrade().expect("測試還在跑，ops 還在");
        // 別的工作偶爾短暫持鎖不算：試幾次，一直拿不到才算「寫檔時持著鎖」
        let free = (0..40).any(|_| {
            let ok = ops.compact.try_lock().is_ok();
            if !ok {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            ok
        });
        let mut g = s.lock().unwrap();
        g.writes += 1;
        g.locked += usize::from(!free);
        g.on_async_thread += usize::from(std::thread::current().id() == main);
        crate::bridge::compact::write_body(file, body)
    }));
    seen
}

#[tokio::test]
async fn _2705_存檔寫檔不在持鎖時發生_也不在跑_async_的執行緒_叫的當下與交接收尾都一樣() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 3); // 沒有狀態檔：退回壓縮完才叫；交接會成功
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    let seen = probe(&r);
    r.ops.compact_round(true, 2, quota_ok).await;
    assert_eq!(ledger_entry(&file)["round"], json!(4), "叫的當下就存了（內容與以前一樣）");
    assert!(wait_for(|| ledger_entry(&file)["done"] == json!(true)).await, "交接收尾也存了：{:?}", r.log.recent());
    // 收尾存完才寄信：信一到，兩次寫檔就都做完了
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let s = seen.lock().unwrap();
    assert!(s.writes >= 2, "叫的當下一次、收尾一次：{}", s.writes);
    assert_eq!(s.locked, 0, "寫檔時不能持著 compact 鎖");
    assert_eq!(s.on_async_thread, 0, "寫檔要在 blocking 執行緒，不能卡住 async 的工作執行緒");
}

#[tokio::test]
async fn _2705_寫檔失敗還是只記一次_下一次寫得進去就恢復() {
    // 寫檔函式前兩次失敗、之後正常：同一個毛病只記一次 log；寫進去之後「有改過」才清掉，內容沒丟
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let c = calls.clone();
    r.ops.compact_set_writer(Arc::new(move |f, body| {
        if c.fetch_add(1, Ordering::SeqCst) < 2 {
            return Err("防毒軟體鎖著檔".to_string());
        }
        crate::bridge::compact::write_body(f, body)
    }));
    r.ops.compact_round(true, 2, quota_ok).await;
    assert!(!file.exists(), "第一次寫失敗：檔案還沒有");
    assert!(wait_for(|| r.log.has("交接「目標」完成")).await, "存不下來也照常交接：{:?}", r.log.recent());
    assert!(wait_for(|| r.log.has("compact-notice")).await, "收尾也跑完了（第二次寫也失敗）：{:?}", r.log.recent());
    assert!(!file.exists(), "兩次都寫失敗：檔案還沒有");
    // 下一次巡檢：紀錄還是「有改過、沒存完」，這次寫得進去
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, quota_ok).await;
    assert_eq!(ledger_entry(&file)["done"], json!(true), "補寫的是最新一版（已交接），不是叫的當下那一版");
    assert_eq!(r.log.count("存不下「自動交接叫過哪一輪」的紀錄"), 1, "同一個毛病只記一次：{:?}", r.log.recent());
}
