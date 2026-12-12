use super::*;
use std::sync::atomic::AtomicUsize;
use std::time::{Duration, Instant};

/// 一支 node 假程式：把 `script` 當成程式跑。測試環境沒有 node 就略過（CI 與開發機都有）。
/// 只在 PATH 裡找檔案、不開子行程：engines 底下每個子程序都要先 env_clear（守門測試掃字串），測試探測也不為此開例外
fn node() -> Option<String> {
    let exts: &[&str] = if cfg!(windows) { &["exe", "cmd", "bat"] } else { &[""] };
    let found = std::env::var_os("PATH").is_some_and(|p| {
        std::env::split_paths(&p).any(|d| exts.iter().any(|e| d.join(if e.is_empty() { "node".to_string() } else { format!("node.{e}") }).is_file()))
    });
    found.then(|| "node".to_string())
}

pub(super) fn opts(script: &str, on_json: Arc<dyn Fn(Value) + Send + Sync>, on_exit: Arc<dyn Fn(String) + Send + Sync>) -> SpawnOpts {
    SpawnOpts {
        command: "node".into(),
        args: vec!["-e".into(), script.into()],
        cwd: std::env::temp_dir(),
        env: std::env::vars().collect(),
        jsonrpc: false,
        log: Arc::new(|_| {}),
        on_incoming: Arc::new(|_, _| {}),
        on_exit,
        on_json_line: Some(on_json),
        on_unparsed_line: None,
        on_end: None,
    }
}

/// #752：行程結束的處理不能比「最後一行輸出」更早。agy 登入失效時是「先寫 status=ERROR 的結果、再結束」，
/// 任務排程反過來（負載高）就會先判成 crash，登入失效被吞掉。這裡人為讓 stdout 的處理變慢，on_exit 被呼叫時最後一行與 stderr 尾巴都要已經處理完
#[tokio::test]
async fn 行程結束時_最後一行輸出與_stderr_尾巴都已處理完_就算讀取很慢() {
    if node().is_none() {
        return;
    }
    let handled = Arc::new(AtomicUsize::new(0));
    let at_exit = Arc::new(Mutex::new(None::<(usize, String)>));
    let (h_line, h_exit, ex2) = (handled.clone(), handled.clone(), at_exit.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let rpc_cell: Arc<Mutex<Option<Rpc>>> = Arc::new(Mutex::new(None));
    let rc = rpc_cell.clone();
    let o = opts(
        // 先往 stderr 寫登入失效的字、再往 stdout 寫結果，馬上結束（結束碼 1）
        "process.stderr.write('authentication required\\n'); console.log(JSON.stringify({event:'result',result:{status:'ERROR'}})); process.exit(1)",
        Arc::new(move |_| {
            // 人為讓 stdout 的處理變慢：行程的結束任務通常會先到
            std::thread::sleep(Duration::from_millis(400));
            h_line.fetch_add(1, Ordering::SeqCst);
        }),
        Arc::new(move |_why| {
            let tail = rc.lock().unwrap().as_ref().map(|r| r.stderr_tail().join(" | ")).unwrap_or_default();
            *ex2.lock().unwrap() = Some((h_exit.load(Ordering::SeqCst), tail));
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    let rpc = Rpc::spawn(o).unwrap();
    *rpc_cell.lock().unwrap() = Some(rpc);
    tokio::time::timeout(Duration::from_secs(10), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    let (lines, tail) = at_exit.lock().unwrap().clone().unwrap();
    assert_eq!(lines, 1, "on_exit 之前最後一行輸出要已經處理完（否則結果被忽略、判成 crash）");
    assert!(tail.contains("authentication required"), "on_exit 之前 stderr 尾巴要已經讀進來（分類要靠它）：{tail:?}");
}

/// 子行程自己結束了，卻把管線留給一個還活著的孫行程：stdout 不會 EOF。on_exit 不能因此卡住，等了上限就照舊往下走
#[tokio::test]
async fn 孫行程佔著管線_管線不會結束_on_exit_仍在上限內被呼叫() {
    if node().is_none() {
        return;
    }
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let o = opts(
        // 起一個孫行程（繼承 stdout／stderr）睡 30 秒，自己馬上結束
        "const {spawn}=require('child_process'); const c=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:['ignore','inherit','inherit'],detached:true}); c.unref(); console.log('{\"event\":\"x\"}'); process.exit(0)",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    let started = Instant::now();
    let _rpc = Rpc::spawn(o).unwrap();
    // 上限照「孫行程睡 30 秒」來定，不照機器快慢：CI 忙時光是開 node 和等管線就可能超過 6 秒（#1397 實測 6.3 秒）。
    // 只要明顯早於 30 秒，就證明沒有等到孫行程結束；等待本身改成等 on_exit 被呼叫，上限給足
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("管線被佔住也不能卡死 on_exit").unwrap();
    let took = started.elapsed();
    assert!(took >= Duration::from_millis(500), "要真的有等（等管線讀完的上限）：{took:?}");
    assert!(took < Duration::from_secs(20), "但不能等到孫行程結束（30 秒）：{took:?}");
}

/// 等讀取只延後「結案這一輪」（fail_all／on_exit）；行程一結束，「還活著嗎」和 PID 帳本（on_end）要馬上處理，
/// 不能因為管線被佔住就跟著晚到（驅動能不能再用、帳本有沒有劃掉都靠它，#752 修的過程中曾經因此讓 PID 帳本測試失敗）
#[tokio::test]
async fn 管線被佔住時_alive_與_on_end_仍在行程結束時馬上處理() {
    if node().is_none() {
        return;
    }
    let ended_at = Arc::new(Mutex::new(None::<Instant>));
    let exit_at = Arc::new(Mutex::new(None::<Instant>));
    let (e2, x2) = (ended_at.clone(), exit_at.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "const {spawn}=require('child_process'); const c=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:['ignore','inherit','inherit'],detached:true}); c.unref(); process.exit(0)",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            *x2.lock().unwrap() = Some(Instant::now());
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.on_end = Some(Arc::new(move || {
        *e2.lock().unwrap() = Some(Instant::now());
    }));
    let rpc = Rpc::spawn(o).unwrap();
    // 等待上限照「孫行程睡 30 秒」來定，不照機器快慢（CI 忙時開 node＋等管線可能超過 8 秒）
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    assert!(!rpc.alive(), "行程結束了：alive 要是 false");
    let (end, exit) = (ended_at.lock().unwrap().unwrap(), exit_at.lock().unwrap().unwrap());
    assert!(exit.duration_since(end) >= Duration::from_millis(500), "on_exit 要等管線（有上限），on_end 不等：on_end 比 on_exit 早 {:?}", exit.duration_since(end));
}

/// 解析不了的行：回呼被呼叫（行號、長度、類別）、log 有記且不含行內容；能解析的行照常交給 on_json_line
#[tokio::test]
async fn 解析不了的行_通知呼叫端並記_log_不含內容() {
    if node().is_none() {
        return;
    }
    let got = Arc::new(Mutex::new(Vec::<UnparsedLine>::new()));
    let good = Arc::new(AtomicUsize::new(0));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let (g2, ok2, l2) = (got.clone(), good.clone(), logs.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        // 第 1 行正常、第 2 行截斷、第 3 行巢狀 300 層（超過上限）
        "console.log('{\"event\":\"x\"}'); console.log('{\"secret\":\"SECRETVALUE'); console.log('['.repeat(300)+']'.repeat(300)); process.exit(0)",
        Arc::new(move |_| {
            ok2.fetch_add(1, Ordering::SeqCst);
        }),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.log = Arc::new(move |m| l2.lock().unwrap().push(m));
    o.on_unparsed_line = Some(Arc::new(move |u| g2.lock().unwrap().push(u)));
    let _rpc = Rpc::spawn(o).unwrap();
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    assert_eq!(good.load(Ordering::SeqCst), 1);
    let got = got.lock().unwrap().clone();
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!((got[0].line_no, got[0].kind), (2, "內容被截斷"));
    assert_eq!((got[1].line_no, got[1].len, got[1].kind), (3, 600, "巢狀超過深度上限"));
    let l = logs.lock().unwrap().join("\n");
    assert!(l.contains("第 2 行解析不了") && l.contains("第 3 行解析不了"), "{l}");
    assert!(!l.contains("SECRETVALUE") && !l.contains("[[["), "log 不記行內容：{l}");
}

/// 輸出含無效文字編碼的行時照樣檢查後面的行：壞行有回呼與 log（不含內容），後面的正常行照常收到
#[tokio::test]
async fn 輸出含無效編碼的行時_照樣處理並繼續讀後面的行() {
    if node().is_none() {
        return;
    }
    let got = Arc::new(Mutex::new(Vec::<UnparsedLine>::new()));
    let good = Arc::new(AtomicUsize::new(0));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let (g2, ok2, l2) = (got.clone(), good.clone(), logs.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        // 第 1 行正常、第 2 行夾著不是文字編碼的位元組、第 3 行正常
        "const w=process.stdout; w.write('{\"event\":\"x\"}\\n'); w.write(Buffer.from([0x7b,0x22,0x61,0x22,0x3a,0x22,0xff,0xfe,0x22,0x7d,0x0a])); w.write('{\"event\":\"y\"}\\n', ()=>process.exit(0))",
        Arc::new(move |_| {
            ok2.fetch_add(1, Ordering::SeqCst);
        }),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.log = Arc::new(move |m| l2.lock().unwrap().push(m));
    o.on_unparsed_line = Some(Arc::new(move |u| g2.lock().unwrap().push(u)));
    let _rpc = Rpc::spawn(o).unwrap();
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    assert_eq!(good.load(Ordering::SeqCst), 2, "壞行前後的正常行都要收到");
    let got = got.lock().unwrap().clone();
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!((got[0].line_no, got[0].kind), (2, "不是有效的文字編碼"));
    let l = logs.lock().unwrap().join("\n");
    assert!(l.contains("第 2 行解析不了") && l.contains("不是有效的文字編碼"), "{l}");
}

/// 合法的 UTF-8（內容剛好是替換字元 U+FFFD，位元組 EF BF BD）不算無效編碼：照常交給 on_json_line、不通知、不記解析不了
#[tokio::test]
async fn 合法的替換字元_照常處理_不算無效編碼() {
    if node().is_none() {
        return;
    }
    let got = Arc::new(AtomicUsize::new(0));
    let good = Arc::new(Mutex::new(Vec::<Value>::new()));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let (g2, ok2, l2) = (got.clone(), good.clone(), logs.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "const w=process.stdout; w.write(Buffer.from([0x7b,0x22,0x61,0x22,0x3a,0x22,0xef,0xbf,0xbd,0x22,0x7d,0x0a]), ()=>process.exit(0))",
        Arc::new(move |v| ok2.lock().unwrap().push(v)),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.log = Arc::new(move |m| l2.lock().unwrap().push(m));
    o.on_unparsed_line = Some(Arc::new(move |_| {
        g2.fetch_add(1, Ordering::SeqCst);
    }));
    let _rpc = Rpc::spawn(o).unwrap();
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    assert_eq!(got.load(Ordering::SeqCst), 0, "合法 UTF-8 不通知");
    let good = good.lock().unwrap().clone();
    assert_eq!(good.len(), 1, "{good:?}");
    assert_eq!(good[0]["a"].as_str(), Some("\u{FFFD}"));
    assert!(!logs.lock().unwrap().join("\n").contains("解析不了"));
}

/// 標準模式：解析不了的行（含無效編碼的行）只記 log、不呼叫 on_unparsed_line，後面的行照常處理
#[tokio::test]
async fn 標準模式解析不了的行只記_log_不呼叫通知_後面的行照常() {
    if node().is_none() {
        return;
    }
    let bad_calls = Arc::new(AtomicUsize::new(0));
    let incoming = Arc::new(AtomicUsize::new(0));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let (b2, i2, l2) = (bad_calls.clone(), incoming.clone(), logs.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "const w=process.stdout; w.write('{\"secret\":\"SECRETVALUE\\n'); w.write(Buffer.from([0x7b,0xff,0x7d,0x0a])); w.write('{\"method\":\"m\"}\\n', ()=>process.exit(0))",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.on_json_line = None;
    o.log = Arc::new(move |m| l2.lock().unwrap().push(m));
    o.on_unparsed_line = Some(Arc::new(move |_| {
        b2.fetch_add(1, Ordering::SeqCst);
    }));
    o.on_incoming = Arc::new(move |_, _| {
        i2.fetch_add(1, Ordering::SeqCst);
    });
    let _rpc = Rpc::spawn(o).unwrap();
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    assert_eq!(bad_calls.load(Ordering::SeqCst), 0, "標準模式不通知呼叫端");
    assert_eq!(incoming.load(Ordering::SeqCst), 1, "後面的正常行照常處理");
    let l = logs.lock().unwrap().join("\n");
    assert!(l.contains("第 1 行解析不了") && l.contains("第 2 行解析不了"), "標準模式解析不了的行要記 log：{l}");
    assert!(!l.contains("SECRETVALUE"), "log 不記行內容：{l}");
}

/// 一個先給一行、再讀取失敗的來源
struct FailAfterOneLine(bool);
impl tokio::io::AsyncRead for FailAfterOneLine {
    fn poll_read(mut self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> std::task::Poll<std::io::Result<()>> {
        if self.0 {
            return std::task::Poll::Ready(Err(std::io::Error::other("模擬讀取失敗")));
        }
        self.0 = true;
        buf.put_slice(b"ok\n");
        std::task::Poll::Ready(Ok(()))
    }
}

/// 讀取本身出錯（不是編碼問題）：回報出錯的行號，之前的行照常處理
#[tokio::test]
async fn 讀取出錯時回報行號_之前的行照常處理() {
    let mut seen: Vec<String> = vec![];
    let r = read_output_lines(FailAfterOneLine(false), |_, l| seen.push(l.trim().to_string()), |_| {}).await;
    assert_eq!(seen, vec!["ok".to_string()]);
    let (line_no, e) = r.expect("讀取出錯要回報，不能當成檔尾");
    assert_eq!(line_no, 2);
    assert!(e.to_string().contains("模擬讀取失敗"));
}

/// 讀取出錯後：呼叫端收到「讀取失敗」通知、log 有記、行程被結束（on_exit 被呼叫），不會默默繼續活著
#[tokio::test]
async fn 讀取出錯後通知呼叫端並結束行程() {
    if node().is_none() {
        return;
    }
    let got = Arc::new(Mutex::new(Vec::<UnparsedLine>::new()));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let (g2, l2) = (got.clone(), logs.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "setInterval(()=>{},1000)",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.log = Arc::new(move |m| l2.lock().unwrap().push(m));
    o.on_unparsed_line = Some(Arc::new(move |u| g2.lock().unwrap().push(u)));
    let bad = o.on_unparsed_line.clone();
    let log = o.log.clone();
    let rpc = Rpc::spawn(o).unwrap();
    assert!(rpc.alive());
    rpc.on_read_failed(&log, &bad, 7, &std::io::Error::other("模擬讀取失敗"));
    let mut done_rx = done_rx;
    let waited = tokio::time::timeout(Duration::from_secs(10), &mut done_rx).await;
    if waited.is_err() {
        // 失敗時也收掉自己起的假程式：強制結束並等到它真的結束再判定
        rpc.kill_now();
        let t = Instant::now();
        while rpc.alive() && t.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    assert!(waited.is_ok(), "行程要被結束（on_exit 被呼叫）");
    assert!(!rpc.alive());
    let got = got.lock().unwrap().clone();
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!((got[0].line_no, got[0].kind), (7, "讀取失敗"));
    assert!(logs.lock().unwrap().join("\n").contains("第 7 行讀取失敗"));
}

/// stdout 處理的接線：讀到一行後讀取失敗，要走到「通知呼叫端＋結束行程」，之前那一行照常處理
#[tokio::test]
async fn stdout_讀取失敗的接線_通知呼叫端並結束行程_之前的行照常處理() {
    if node().is_none() {
        return;
    }
    let got = Arc::new(Mutex::new(Vec::<UnparsedLine>::new()));
    let (g2, g3) = (got.clone(), got.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "setInterval(()=>{},1000)",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    o.on_unparsed_line = Some(Arc::new(move |u| g2.lock().unwrap().push(u)));
    let bad = o.on_unparsed_line.clone();
    let raw: Option<Arc<dyn Fn(Value) + Send + Sync>> = Some(Arc::new(|_| {}));
    let log = o.log.clone();
    let rpc = Rpc::spawn(o).unwrap();
    assert!(rpc.alive());
    drain_stdout(FailAfterOneLine(false), rpc.clone(), Arc::new(|_, _| {}), raw, bad, log).await;
    let mut done_rx = done_rx;
    let waited = tokio::time::timeout(Duration::from_secs(10), &mut done_rx).await;
    if waited.is_err() {
        // 失敗時也收掉自己起的假程式：強制結束並等到它真的結束再判定
        rpc.kill_now();
        let t = Instant::now();
        while rpc.alive() && t.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    assert!(waited.is_ok(), "行程要被結束（on_exit 被呼叫）");
    assert!(!rpc.alive());
    let got = g3.lock().unwrap().clone();
    let got: Vec<(usize, &str)> = got.iter().map(|u| (u.line_no, u.kind)).collect();
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got[0].0, 1, "之前那一行照常處理（解析不了的行有通知）");
    assert_eq!(got[1], (2, "讀取失敗"));
}

/// 正常結束（沒有被佔住的管線）不多等
#[tokio::test]
async fn 正常結束不多等() {
    if node().is_none() {
        return;
    }
    let ended_at = Arc::new(Mutex::new(None::<Instant>));
    let exit_at = Arc::new(Mutex::new(None::<Instant>));
    let (e2, x2) = (ended_at.clone(), exit_at.clone());
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let done_tx = Mutex::new(Some(done_tx));
    let mut o = opts(
        "console.log('{\"event\":\"x\"}'); process.exit(0)",
        Arc::new(|_| {}),
        Arc::new(move |_| {
            *x2.lock().unwrap() = Some(Instant::now());
            if let Some(t) = done_tx.lock().unwrap().take() {
                let _ = t.send(());
            }
        }),
    );
    // on_end 在行程真正結束時馬上被呼叫：從這裡量到 on_exit，開 node 的時間不算進去，機器忙也不受影響
    o.on_end = Some(Arc::new(move || {
        *e2.lock().unwrap() = Some(Instant::now());
    }));
    let _rpc = Rpc::spawn(o).unwrap();
    tokio::time::timeout(Duration::from_secs(25), done_rx).await.expect("on_exit 要被呼叫").unwrap();
    let (end, exit) = (ended_at.lock().unwrap().expect("on_end 要被呼叫"), exit_at.lock().unwrap().unwrap());
    let gap = exit.saturating_duration_since(end);
    // 正常結束管線很快 EOF：從行程結束到 on_exit 不該等滿任何一個管線的上限（DRAIN_MAX）
    assert!(gap < DRAIN_MAX, "正常結束管線很快 EOF，不該等滿上限：行程結束到 on_exit 花了 {gap:?}");
}

/// 造一棵三層的假程序樹：假引擎（node）→ 子程序 → 孫程序，三個都睡著不退出。
/// 子與孫的 pid 各寫進暫存檔，回傳 (rpc, 子 pid, 孫 pid)。測試結束要呼叫 `reap` 收尾（只結束自己開的 pid）
/// 一定要 detached：node 在 Windows 對非 detached 的子程序會掛 KILL_ON_JOB_CLOSE 的 Job，父死子就跟著死，測不出任何東西
async fn spawn_tree(dir: &std::path::Path) -> (Rpc, u32, u32) {
    let base = dir.join("tree").to_string_lossy().replace('\\', "/");
    let grand = "setInterval(()=>{},1000)";
    let child = format!(
        "const {{spawn}}=require('child_process'),fs=require('fs');const g=spawn(process.execPath,['-e',{}],{{stdio:'ignore',detached:true}});fs.writeFileSync({},String(g.pid));setInterval(()=>{{}},1000)",
        serde_json::to_string(grand).unwrap(),
        serde_json::to_string(&format!("{base}.g")).unwrap()
    );
    let root = format!(
        "const {{spawn}}=require('child_process'),fs=require('fs');const c=spawn(process.execPath,['-e',{}],{{stdio:'ignore',detached:true}});fs.writeFileSync({},String(c.pid));setInterval(()=>{{}},1000)",
        serde_json::to_string(&child).unwrap(),
        serde_json::to_string(&format!("{base}.c")).unwrap()
    );
    let rpc = Rpc::spawn(opts(&root, Arc::new(|_| {}), Arc::new(|_| {}))).unwrap();
    let read = |ext: &str| std::fs::read_to_string(format!("{base}.{ext}")).ok().and_then(|t| t.trim().parse::<u32>().ok());
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let (Some(c), Some(g)) = (read("c"), read("g")) {
            return (rpc, c, g);
        }
        assert!(Instant::now() < deadline, "假程序樹沒有在 30 秒內建好");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// 等這些 pid 都不在了（上限給足，不照機器快慢）
async fn wait_gone(pids: &[u32]) -> bool {
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if pids.iter().all(|p| !crate::heartbeat::pid_alive(*p)) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

/// 收尾：失敗時也不留孤兒（只結束這棵樹自己開的 pid）
fn reap(pids: &[u32]) {
    for p in pids {
        let _ = crate::bridge::orphans::kill_tree(*p);
    }
}

/// 驗三層都結束。Windows 的 `taskkill /T` 收整棵；這棵樹每一層都另開 session（detached），Linux／macOS 的 process group 收不到、
/// `pkill -P` 只收到直接子程序，所以那裡只斷言根與子，孫只做收尾（同群組的多層子孫見 group_tests.rs）
async fn assert_tree_gone(rpc: &Rpc, child: u32, grand: u32) {
    let mut must_die = vec![rpc.pid(), child];
    if cfg!(windows) {
        must_die.push(grand);
    }
    let ok = wait_gone(&must_die).await;
    let alive: Vec<u32> = [rpc.pid(), child, grand].into_iter().filter(|p| crate::heartbeat::pid_alive(*p)).collect();
    reap(&[grand, child]);
    assert!(ok, "整棵程序樹都要結束，還活著的：{alive:?}");
}

/// #2350：agy 走的 `kill_now` 也要連子孫一起收（假引擎→子→孫）
#[tokio::test]
async fn kill_now_結束整棵程序樹_含孫程序() {
    if node().is_none() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let (rpc, child, grand) = spawn_tree(d.path()).await;
    assert!(crate::heartbeat::pid_alive(child) && crate::heartbeat::pid_alive(grand), "樹要先真的活著");
    rpc.kill_now();
    assert_tree_gone(&rpc, child, grand).await;
}

/// D-9：Codex、ACP 走的 `stop()`（關 stdin、1.5 秒後收整棵）也要把孫程序收掉，守住不被日後改掉
#[tokio::test]
async fn stop_結束整棵程序樹_含孫程序() {
    if node().is_none() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let (rpc, child, grand) = spawn_tree(d.path()).await;
    assert!(crate::heartbeat::pid_alive(child) && crate::heartbeat::pid_alive(grand), "樹要先真的活著");
    rpc.stop();
    assert_tree_gone(&rpc, child, grand).await;
}

#[cfg(unix)]
#[tokio::test]
async fn 剛裝好的引擎執行檔寫入端還開著_忙碌時等一下再試_不當成失敗() {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("engine");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\necho '{\"ok\":1}'\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let closer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        drop(writer);
    });
    let got: Arc<Mutex<Vec<Value>>> = Arc::default();
    let g2 = got.clone();
    let mut o = opts("", Arc::new(move |v| g2.lock().unwrap().push(v)), Arc::new(|_| {}));
    o.command = exe.to_string_lossy().into_owned();
    o.args = vec![];
    let r = Rpc::spawn(o);
    closer.join().unwrap();
    let rpc = r.expect("忙碌是暫時的，要等到能跑");
    let start = Instant::now();
    while got.lock().unwrap().is_empty() && start.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(got.lock().unwrap().first(), Some(&json!({ "ok": 1 })));
    rpc.stop();
}
