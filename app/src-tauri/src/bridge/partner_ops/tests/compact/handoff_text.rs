//! 請夥伴交接的那封信（#2705）：所有叫夥伴交接的路都走同一個函式，句型一模一樣，只差填進去的值（沒有資料寫「未知」）。
//! 測試故意把擁有者定的句型寫死一份原文、不引用程式裡的常數：常數裡任何一句被刪掉或改掉，全文比對才會紅。
use super::*;

/// 擁有者 2026-12-05 定的句型（全文）：誰通知、用量、已壓縮幾次、交接檔位置，其餘一字不差
fn expected(who: &str, pct: &str, n: &str, path: &str) -> String {
    format!(
        "{who}通知該換手了，目前上下文為 {pct}，已壓縮 {n} 次，手上有子代理就讓它做完收尾，再寫交接。請把交接寫到 {path}，寫完不用回信。\n\
         交接要寫到接手的人不用回頭問你就能做：一、還沒做完的事，每一件寫清楚做到哪、卡在哪、下一步要做什麼、相關的檔案與指令、為什麼這樣做、已經試過不行的路；二、已經拍板的決定與原因；三、只存在這個視窗裡的排程（CronCreate 這類），寫明時間與內容，新視窗開好後第一件事就是把它們排回去。只列事項標題不夠。\n\
         若寫完發現你的壓縮次數增加了，那就等下次：已經壓縮了，再交接只會掉更多細節。"
    )
}

/// 從收到的信裡取出交接檔的位置（路徑是測試暫存資料夾裡的，每次不一樣）
fn path_in(told: &str) -> String {
    let rest = told.split("請把交接寫到 ").nth(1).unwrap_or_else(|| panic!("信裡沒有交接檔位置：{told}"));
    rest.split("，寫完不用回信").next().unwrap().to_string()
}

// ---- 句型本身：三組值，全文比對 ----

#[test]
fn _2705_信的全文_兩個數字都有() {
    let p = Path::new("/x/y.md");
    assert_eq!(ask_handoff_text(Notifier::System, Some(93), Some(2), p), expected("系統", "93%", "2", "/x/y.md"));
    assert_eq!(ask_handoff_text(Notifier::User, Some(40), Some(0), p), expected("使用者", "40%", "0", "/x/y.md"), "已壓縮 0 次是真的 0，不是未知");
}

#[test]
fn _2705_信的全文_只有一個數字_另一個寫未知() {
    let p = Path::new("/x/y.md");
    assert_eq!(ask_handoff_text(Notifier::System, None, Some(3), p), expected("系統", "未知", "3", "/x/y.md"), "讀不到用量、退回壓縮後才叫");
    assert_eq!(ask_handoff_text(Notifier::User, Some(55), None, p), expected("使用者", "55%", "未知", "/x/y.md"));
}

#[test]
fn _2705_信的全文_兩個都未知_句型不變_不整句略掉() {
    let p = Path::new("/x/y.md");
    assert_eq!(ask_handoff_text(Notifier::User, None, None, p), expected("使用者", "未知", "未知", "/x/y.md"));
}

// ---- 各條路進來的值 ----

#[tokio::test]
async fn _2705_自動交接用量達標_系統通知_帶實際用量與已壓縮次數() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 1); // 已壓縮 1 次＝第 2 輪，N=2
    write_status(&r, Some(93.4), NOW + 60_000);
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "要請舊視窗寫交接：{:?}", r.log.recent());
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert_eq!(told, expected("系統", "93%", "1", &path_in(&told)));
}

#[tokio::test]
async fn _2705_自動交接讀不到用量退回壓縮後才叫_系統通知_用量寫未知() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3); // 沒有狀態檔：已壓縮 3 次 ≥ N=2，退回壓縮完才叫
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "要請舊視窗寫交接：{:?}", r.log.recent());
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert_eq!(told, expected("系統", "未知", "3", &path_in(&told)));
}

#[tokio::test]
async fn _2705_本人在工作管理員按交接_使用者通知_帶當時的用量與已壓縮次數() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 2);
    // 走和手動交接同一條（`run_handover` 的 auto=false）：用量 40%、已壓縮 2 次
    r.ops.clone().run_handover("sid-220".into(), DisplayName::new("T-目標"), 2, false, Some(40)).await;
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert_eq!(told, expected("使用者", "40%", "2", &path_in(&told)));
}

#[test]
fn _2705_換班接手_使用者通知_兩個數字後台沒給就寫未知() {
    let r = rig(Opt::default());
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert_eq!(told, expected("使用者", "未知", "未知", &path_in(&told)));
}

// ---- 出口只有一個 ----

#[test]
fn _2705_請夥伴交接的文字只有一個出口_沒有別的地方另寫一份說法() {
    // 正式程式（不含測試檔）裡寫著「請把交接寫到」的檔案只能是 handoff_ask.rs（ask_handoff_text）：
    // 之後若有人在別處另寫一段請夥伴交接的話，這裡會紅，提醒要改走 ask_handoff_text
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                if p.file_name().is_some_and(|n| n != "tests" && n != "target") {
                    walk(&p, out);
                }
            } else if p.extension().is_some_and(|x| x == "rs") && !p.file_name().unwrap().to_string_lossy().starts_with("tests") && !p.file_name().unwrap().to_string_lossy().ends_with("_tests.rs") {
                out.push(p);
            }
        }
    }
    let mut files = Vec::new();
    walk(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
    let hits: Vec<String> = files.iter().filter(|p| std::fs::read_to_string(p).is_ok_and(|t| t.contains("請把交接寫到"))).map(|p| p.file_name().unwrap().to_string_lossy().to_string()).collect();
    assert_eq!(hits, vec!["handoff_ask.rs".to_string()], "請夥伴交接的文字只能在 ask_handoff_text 一處");
}
