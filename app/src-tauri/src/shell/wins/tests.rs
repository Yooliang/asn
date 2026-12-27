use super::*;

/// #2033：發版機放寬模式少重截，e2e 不會被重截拖到逾時；平常仍照原上限重截
#[test]
fn t2033_放寬模式重截上限較短() {
    assert_eq!(shot_retry_max(false), SHOT_RETRY_MAX);
    assert_eq!(shot_retry_max(true), SHOT_RETRY_MAX_LENIENT);
    assert!(SHOT_RETRY_MAX_LENIENT * 1200 < 15_000, "放寬模式重截（Windows 每次約 1.2 秒）要在 15 秒內結束");
}

/// #1953 一審：重截時擷取失敗，不能把已截到的結果變成失敗
#[tokio::test]
async fn t1953_重截失敗仍交出已截到的圖() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path().to_path_buf();
    let mut n = 0;
    let r = capture_until_drawn(dir.path(), SHOT_MIN_BYTES, SHOT_RETRY_MAX, Duration::from_millis(1), move |_| {
        n += 1;
        let res = if n == 1 {
            std::fs::write(d.join("list.png"), vec![1u8; 9000]).unwrap();
            std::fs::write(d.join("toast-2-2.png"), vec![1u8; 804]).unwrap();
            Ok(vec!["list".to_string(), "toast-2-2".to_string()])
        } else { Err("擷取失敗".to_string()) };
        async move { res }
    })
    .await;
    assert!(r.is_ok(), "重截失敗不該讓整個截圖失敗：{r:?}");
    assert_eq!(std::fs::metadata(dir.path().join("list.png")).unwrap().len(), 9000);
    assert!(dir.path().join("toast-2-2.png").exists());
}

/// #1953：慢機器上提示視窗還沒畫完就截，只有 804 bytes；要重截到畫好為止，而且只重截還太小的那一扇
#[tokio::test]
async fn t1953_提示視窗沒畫完會重截_直到畫好() {
    let dir = tempfile::tempdir().unwrap();
    let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Option<Vec<String>>>::new()));
    let c2 = calls.clone();
    let d = dir.path().to_path_buf();
    let mut n = 0;
    capture_until_drawn(dir.path(), SHOT_MIN_BYTES, SHOT_RETRY_MAX, Duration::from_millis(1), move |only| {
        n += 1;
        c2.lock().unwrap().push(only.clone());
        let drawn = n >= 4;   // 第 4 次才畫好
        std::fs::write(d.join("list.png"), vec![1u8; 9000]).unwrap();
        std::fs::write(d.join("toast-2-2.png"), vec![1u8; if drawn { 9000 } else { 804 }]).unwrap();
        async move { Ok(vec!["list".to_string(), "toast-2-2".to_string()]) }
    })
    .await
    .unwrap();
    assert_eq!(std::fs::metadata(dir.path().join("toast-2-2.png")).unwrap().len(), 9000, "最後要是畫好的那張");
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    assert_eq!(calls[1], Some(vec!["toast-2-2".to_string()]), "畫好的 list 不重截");
}

/// #1953：--shot 模式提示視窗不自動關（否則 4 秒就消失，重截拍不到）；正式路徑是 4000ms（與結果提示成功時相同）
#[test]
fn t1953_提示視窗只有shot模式不自動關() {
    assert_eq!(toast_auto_close_ms(true), None);
    assert_eq!(toast_auto_close_ms(false), Some(4000));
}

/// #1953：關提示視窗一定晚於截圖（含重截）做完，截圖失敗也照關
#[tokio::test]
async fn t1953_shot結束後才關提示視窗() {
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<&'static str>::new()));
    let (l1, l2) = (log.clone(), log.clone());
    let r = capture_then_cleanup(
        async move { tokio::time::sleep(Duration::from_millis(20)).await; l1.lock().unwrap().push("截圖完成"); Ok(()) },
        move || l2.lock().unwrap().push("關提示"),
    ).await;
    assert!(r.is_ok());
    assert_eq!(*log.lock().unwrap(), vec!["截圖完成", "關提示"]);
    let l3 = std::sync::Arc::new(std::sync::Mutex::new(false));
    let l4 = l3.clone();
    let r = capture_then_cleanup(async { Err("擷取失敗".to_string()) }, move || *l4.lock().unwrap() = true).await;
    assert!(r.is_err() && *l3.lock().unwrap(), "截圖失敗也要關，且錯誤照原樣回傳");
}

/// #1953：已回報畫完的立刻放行；沒回報的等到上限，並回傳是哪一扇；中途回報了就放行
#[tokio::test]
async fn t1953_等提示視窗畫完() {
    let ms = Duration::from_millis;
    let open = || vec!["toast-0-0".to_string(), "toast-1-1".to_string()];
    let t = std::time::Instant::now();
    assert!(wait_all_painted(open, |_| true, ms(2000), ms(5)).await.is_empty());
    assert!(t.elapsed() < ms(500), "都畫好了就不該等");
    let t = std::time::Instant::now();
    let left = wait_all_painted(open, |l| l == "toast-0-0", ms(120), ms(10)).await;
    assert_eq!(left, vec!["toast-1-1".to_string()], "逾時要回傳沒畫好的那一扇");
    assert!(t.elapsed() >= ms(120), "沒回報就要等到上限");
    let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let f2 = flag.clone();
    tokio::spawn(async move { tokio::time::sleep(ms(60)).await; f2.store(true, Ordering::SeqCst); });
    let left = wait_all_painted(|| vec!["toast-2-2".to_string()], |_| flag.load(Ordering::SeqCst), ms(3000), ms(10)).await;
    assert!(left.is_empty(), "等待中回報了就放行");
    assert!(wait_all_painted(Vec::new, |_| false, ms(50), ms(5)).await.is_empty(), "沒有提示視窗就不用等");
}

/// #1953：回報記錄只認 toast 視窗；關窗後清掉
#[test]
fn t1953_關窗會清掉已畫完記錄() {
    let p = Painted::default();
    assert!(!p.has("toast-2-2"));
    p.mark("toast-2-2");
    assert!(p.has("toast-2-2"));
    p.forget("toast-2-2");
    assert!(!p.has("toast-2-2"));
}

#[test]
fn 進度小窗疊在提示視窗上方不重疊且在工作區內() {
    for sf in [1.0, 1.5, 2.0] {
        let (wa_x, wa_y, wa_w, wa_h) = (0, 0, (1920.0 * sf) as i32, (1040.0 * sf) as i32);   // 工作區的物理像素跟著縮放比例
        let (x, y) = progress_origin(wa_x, wa_y, wa_w, wa_h, sf);
        let toast_top = wa_y + wa_h - ((TOAST_H + TOAST_GAP) * sf) as i32 * TOAST_MAX as i32;
        assert!(y + (PROG_H * sf) as i32 <= toast_top, "{sf}：不能壓到最上面那個提示位置");
        assert!(x >= 0 && x + (PROG_W * sf) as i32 <= wa_x + wa_w && y >= 0, "{sf}：要在工作區內");
    }
}

#[test]
fn t7911_介面放大時進度小窗不會跑出工作區上緣() {
    let (x, y) = progress_origin(0, 32, 1366, 736, 1.5);
    assert_eq!(y, 32);
    assert!(x >= 0 && x + (PROG_W * 1.5) as i32 <= 1366);
}

#[test]
fn t7911_改介面大小時已經開著的固定小視窗不動() {
    for label in ["toast-0-3", "askpass-12", PROG_LABEL] {
        assert!(ui_scale_cmds::keeps_size(label), "{label}");
    }
    for label in ["list", "login", "onboard", "chat-1", "panel-setting"] {
        assert!(!ui_scale_cmds::keeps_size(label), "{label}");
    }
}

#[test]
fn 結束後自動關窗只認自己那一輪() {
    let first = PROG_ROUND.fetch_add(1, Ordering::SeqCst) + 1;
    assert!(is_current_round(first));
    let second = PROG_ROUND.fetch_add(1, Ordering::SeqCst) + 1;
    assert!(!is_current_round(first), "新的一輪開始後，舊的一輪不能再關窗");
    assert!(is_current_round(second));
}

#[test]
fn 進度事件只留最新一個且結果出來後不被晚到的進度蓋掉() {
    use serde_json::json;
    PROG_LAST.lock().unwrap().clear();
    record_progress(&json!({"phase": "a"}));
    record_progress(&json!({"phase": "b"}));
    assert_eq!(setup_progress_snapshot(), vec![json!({"phase": "b"})]);
    record_progress(&json!({"phase": "done", "ok": true}));
    record_progress(&json!({"phase": "late"}));
    assert_eq!(setup_progress_snapshot(), vec![json!({"phase": "done", "ok": true})]);
    PROG_LAST.lock().unwrap().clear();
    record_progress(&json!({"phase": "a"}));
    *PROG_JOB.lock().unwrap() = Some(Job::Relogin);
    assert_eq!(setup_progress_snapshot(), vec![json!({"phase": "job", "job": "relogin", "name": ""}), json!({"phase": "a"})], "小窗開得比事件慢，也知道這一輪在做什麼");
    *PROG_JOB.lock().unwrap() = None;
    PROG_LAST.lock().unwrap().clear();
}

#[test]
fn 小窗的種類_四種各一個_別家的帶名字() {
    use serde_json::json;
    assert_eq!(Job::Here.event("reset"), json!({"phase": "reset", "job": "here", "name": ""}));
    assert_eq!(Job::Install.event("reset"), json!({"phase": "reset", "job": "install", "name": ""}));
    assert_eq!(Job::Relogin.event("job"), json!({"phase": "job", "job": "relogin", "name": ""}));
    assert_eq!(Job::Login("Codex".into()).event("job"), json!({"phase": "job", "job": "login", "name": "Codex"}));
}

#[test]
fn 對話視窗標籤只含合法字元且互不相同() {
    let a = chat_label("W/W-政策");
    let b = chat_label("W/W-政第");
    assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "{a}");
    assert_ne!(a, b);
    assert_eq!(chat_label("A"), "chat-41");
}

#[test]
fn 視窗標籤可以還原成好友_id() {
    for id in ["W/W-政策", "H/H-島作", "a/b"] {
        assert_eq!(chat_id_of(&chat_label(id)).as_deref(), Some(id));
    }
    for bad in ["list", "chat-", "chat-4", "chat-zz", "toast-0-1", "chat-ff"] {
        assert_eq!(chat_id_of(bad), None, "{bad}");
    }
}

#[test]
fn 開著的視窗分成對話與面板() {
    let labels = ["list", "chat-6162", "panel-guide", "toast-0-1", "panel-x", "chat-6161", "panel-fpshow"];
    let (c, p) = open_window_sets(labels.into_iter());
    assert_eq!(c, vec!["aa".to_string(), "ab".to_string()]);
    assert_eq!(p, vec!["guide".to_string()], "核對指紋的 QR Code 視窗不是分頁，不記進分頁");
}

#[test]
fn 核對指紋視窗_是_panel_視窗但不能變分頁_也不能由畫面叫開() {
    assert_eq!(panel_label("fpshow").as_deref(), Some(FP_SHOW_LABEL));
    assert!(is_panel_label(FP_SHOW_LABEL), "外框切換、截圖都要把它當 panel 視窗");
    assert!(is_panel_label("panel-fpshow-3") && is_fp_show_label("panel-fpshow-12"), "每扇新窗一個新編號，也是 panel 視窗");
    for bad in ["panel-fpshow-", "panel-fpshow-x", "panel-fpshow3", "panel-guide-1"] {
        assert!(!is_fp_show_label(bad), "{bad}");
    }
    assert!(!DOCKABLE_PANELS.contains(&"fpshow"));
    let src = include_str!("../wins.rs").replace("\r\n", "\n");
    let open = src.split("pub async fn open_panel(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(open.contains("DOCKABLE_PANELS.contains(&kind.as_str())"), "open_panel 只開指引、設定");
    let close = src.split("pub fn close_panels(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(close.contains("DOCKABLE_PANELS.contains(k)"), "整合模式收視窗時不能把 QR Code 視窗變成分頁");
}

#[test]
fn 提示網址_大頭貼通過檢查才帶() {
    let mk = |av: Option<&str>| Toast { cid: "W/a".into(), title: "t".into(), line: "l".into(), status: "online".into(), hue: 10.0, dp: "W".into(), av: av.map(String::from) };
    let ok = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    assert!(toast_url(&mk(Some(ok)), "online").contains("&av=data%3Aimage%2Fpng"));
    assert!(!toast_url(&mk(None), "online").contains("av="));
    for bad in ["javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,!!"] {
        assert!(!toast_url(&mk(Some(bad)), "online").contains("av="), "{bad}");
    }
}

#[test]
fn 指引與設定視窗標籤_只認兩種() {
    assert_eq!(panel_label("guide").as_deref(), Some("panel-guide"));
    assert_eq!(panel_label("setting").as_deref(), Some("panel-setting"));
    for bad in ["", "chat", "Guide", "guide ", "../x"] {
        assert_eq!(panel_label(bad), None, "{bad}");
    }
    assert!(is_panel_label("panel-guide") && is_panel_label("panel-setting"));
    for bad in ["panel-", "panel-x", "list", "chat-70616e656c2d", "toast-0-1", "panel-guide2"] {
        assert!(!is_panel_label(bad), "{bad}");
    }
    // 對話視窗與指引視窗的標籤互不相干（chat_id_of 不會把面板視窗當成好友）
    assert_eq!(chat_id_of("panel-guide"), None);
}

#[test]
fn 截斷() {
    assert_eq!(clip("abcdef", 3), "abc…");
    assert_eq!(clip("ab", 3), "ab");
}

#[test]
fn _2968_外框收回照目前設定_只有名單對話面板照設定() {
    assert!(decorations_for("list", true));
    assert!(decorations_for("chat-70616e656c2d", true));
    assert!(decorations_for("panel-setting", true));
    assert!(!decorations_for("list", false));
    assert!(!decorations_for("chat-70616e656c2d", false));
    assert!(!decorations_for("askpass-1", true));
    assert!(!decorations_for("setup-progress", true));
    assert!(!decorations_for("toast-0-1", true));
}

#[test]
fn 震動_最大化和全螢幕的視窗不搬() {
    assert!(movable(false, false, false));
    for (min, max, full) in [(true, false, false), (false, true, false), (false, false, true)] {
        assert!(!movable(min, max, full));
    }
}

#[test]
fn 震動_還在抖的時候不重來_不然回不到原位() {
    let s = shake_guard::Shaking::default();
    assert!(s.begin("list"));
    assert!(!s.begin("list"));
    assert!(s.begin("chat-1"), "別扇不受影響");
    s.end("list");
    assert!(s.begin("list"));
}

#[test]
fn 震動_真的照這兩個判斷做_放回原位才放行下一次() {
    let src = crate::settings::src_scan::prod_source(include_str!("../wins.rs"));
    let body: String = src.split("pub fn shake(").nth(1).unwrap().split("\n}").next().unwrap().split_whitespace().collect();
    let steps = [
        "if!movable(w.is_minimized().unwrap_or(true),w.is_maximized().unwrap_or(true),w.is_fullscreen().unwrap_or(true)){return;}",
        "if!SHAKING.begin(&label){return;}",
        "letOk(origin)=w.outer_position()else{returnSHAKING.end(&label)};",
        "std::thread::spawn(",
        "w.set_position(origin);SHAKING.end(&label);",
    ];
    let at: Vec<_> = steps.iter().map(|s| body.find(s).unwrap_or_else(|| panic!("少了「{s}」：{body}"))).collect();
    assert!(at.is_sorted(), "順序要是：能不能搬、是不是還在抖、記位置、開始抖、放回原位再放行");
}
