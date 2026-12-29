//! 別台送來的切換指令由背景取（asn#2723）：畫面當掉也照樣取走。免確認的直接切；要確認的掛著等畫面來讀，
//! 等太久沒有畫面來讀就回報失敗，讓發起端看得到原因。畫面只讀這裡手上的東西，不自己打後台。
//! 要不要確認、允不允許、指令格式、同一筆只處理一次，都在 `pending`／`apply_with` 判斷，這裡不另寫一份。
//! 取指令的迴圈本體（`run_incoming`）不靠畫面、不掛 tauri，電腦版（`lib/quota_cmds.rs` 的 `start_acct_incoming`）呼叫它；之後無視窗版也呼叫同一個，不另寫一份（#3166）。
use super::*;

/// 多久取一次（後端 3 分鐘沒人取就作廢，60 秒保底有 3 倍餘裕）；門鈴響會立刻取
pub const INCOMING_EVERY: Duration = Duration::from_secs(60);
/// 要確認的指令掛起來後，畫面這麼久沒來讀就當作跳不出確認框
pub const ASK_WAIT: Duration = Duration::from_secs(30);
/// 回給發起端的原因（發起端的畫面前面會接「那台沒有完成切換：」）
pub const NO_WINDOW: &str = "沒辦法跳出確認框，請到那台打開或重開 ASN";
/// 回給發起端的原因（無視窗版）：沒有畫面可以按確認，要確認的一律不切
pub const HEADLESS_NO_CONFIRM: &str = "那台沒有畫面可以確認，請到那台確認";

/// 要確認的指令怎麼收：掛多久沒人讀就放棄、放棄時回給發起端的原因
#[derive(Clone, Copy, Debug)]
pub struct AskPolicy {
    pub wait: Duration,
    pub reason: &'static str,
}

/// 有畫面（電腦版）：掛 `ASK_WAIT` 等畫面來讀
pub const ASK_ON_SCREEN: AskPolicy = AskPolicy { wait: ASK_WAIT, reason: NO_WINDOW };
/// 沒有畫面（無視窗版）：沒有人能按確認，當場放棄；本人簽章且免確認的照常切，不自動放行要確認的
pub const ASK_NO_SCREEN: AskPolicy = AskPolicy { wait: Duration::ZERO, reason: HEADLESS_NO_CONFIRM };
/// 門鈴叫一聲就立刻取一次
pub static INCOMING_WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// 免確認切過的結果，等畫面來讀（讀一次就拿掉）
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Switched {
    pub id: String,
    pub email: String,
    pub requested_by: String,
    pub vendor: String,
    /// 空字串＝切成功
    pub error: String,
}

/// 畫面讀到的東西：等它確認的、已經替它切好（或沒切成）的
#[derive(Serialize, Debug, Default)]
pub struct Inbox {
    pub ask: Vec<Pending>,
    pub ask_left_ms: Option<u64>,
    pub done: Vec<Switched>,
}

/// 取一次做了什麼
#[derive(Debug, Default)]
pub struct Took {
    /// 這次新掛起、要確認的指令編號
    pub ask: Vec<String>,
    /// 這次免確認處理掉幾筆
    pub switched: usize,
}

static DONE: Mutex<Vec<Switched>> = Mutex::new(Vec::new());

/// 取一次：取走待辦，免確認的當場切，要確認的掛起來。`switch_of` 依廠商給本機切換的動作（正式是 `local_switch_of`）
pub async fn take_incoming(relay: &Relay, data_dir: &Path, switch_of: impl Fn(&str) -> Switch) -> Result<Took, String> {
    let mut took = Took::default();
    for row in pending(relay, data_dir).await? {
        if row.needs_confirm {
            ASK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(row.id.clone(), false);
            took.ask.push(row.id);
            continue;
        }
        let error = apply_with(relay, data_dir, row.id.clone(), false, switch_of(&row.vendor)).await.err().unwrap_or_default();
        DONE.lock().unwrap_or_else(|e| e.into_inner()).push(Switched { id: row.id, email: row.email, requested_by: row.requested_by, vendor: row.vendor, error });
        took.switched += 1;
    }
    Ok(took)
}

/// 取指令迴圈的一輪：取一次；取不到的原因同一句只交給 `log` 一次（恢復後再失敗會再交）；有新要確認的或剛切好的就叫 `notify`；
/// 要確認的指令掛了 `ask.wait` 還沒有畫面來讀就放棄並回報失敗（`give_up_unread_with`）。
/// 電腦版、無視窗版與測試共用這一份；`switch_of` 與 `ask` 正式是 `local_switch_of` 與 `ASK_ON_SCREEN`／`ASK_NO_SCREEN`，測試給假的
pub(crate) async fn incoming_round(relay: &std::sync::Arc<Relay>, data_dir: &Path, switch_of: impl Fn(&str) -> Switch, ask: AskPolicy, last_fail: &Mutex<String>, log: &(dyn Fn(String) + Send + Sync), notify: &(dyn Fn() + Send + Sync), gate: &(dyn Fn() -> bool + Send + Sync)) -> Result<(), String> {
    // 這一輪不取（無視窗版的遠端管理總開關關著）：不碰網路、不動取走記錄
    if !gate() {
        return Ok(());
    }
    let r = take_incoming(relay, data_dir, switch_of).await;
    let fail = r.as_ref().err().cloned().unwrap_or_default();
    if std::mem::replace(&mut *last_fail.lock().unwrap_or_else(|e| e.into_inner()), fail.clone()) != fail && !fail.is_empty() {
        log(format!("取別台的切換指令失敗：{fail}"));
    }
    let took = r?;
    if !took.ask.is_empty() || took.switched > 0 {
        notify();
    }
    for id in took.ask {
        let (relay, data_dir) = (relay.clone(), data_dir.to_path_buf());
        crate::rt::spawn(async move {
            tokio::time::sleep(ask.wait).await;
            give_up_unread_with(&relay, &data_dir, &id, ask.reason).await;
        });
    }
    Ok(())
}

/// 取指令迴圈（啟動後 5 秒起每 `INCOMING_EVERY` 一次，門鈴響 `INCOMING_WAKE` 立刻取）。不會結束，呼叫端 spawn 它
pub async fn run_incoming(relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf, ask: AskPolicy, log: impl Fn(String) + Send + Sync + 'static, notify: impl Fn() + Send + Sync + 'static) {
    run_incoming_gated(relay, data_dir, ask, log, notify, || true).await
}

/// 同上，每一輪取之前先問 `gate`：回 false 這一輪就不取（無視窗版傳「遠端管理總開關有沒有開」，電腦版用上面那個，恆為真）
pub async fn run_incoming_gated(relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf, ask: AskPolicy, log: impl Fn(String) + Send + Sync + 'static, notify: impl Fn() + Send + Sync + 'static, gate: impl Fn() -> bool + Send + Sync + 'static) {
    let last_fail = std::sync::Arc::new(Mutex::new(String::new()));
    let (log, notify, gate) = (std::sync::Arc::new(log), std::sync::Arc::new(notify), std::sync::Arc::new(gate));
    let polls = relay.link.polls.watch();
    report_loop_paced(&INCOMING_WAKE, Duration::from_secs(5), INCOMING_EVERY, polls, move || {
        let (relay, data_dir, last_fail, log, notify, gate) = (relay.clone(), data_dir.clone(), last_fail.clone(), log.clone(), notify.clone(), gate.clone());
        async move { incoming_round(&relay, &data_dir, local_switch_of, ask, &last_fail, &*log, &*notify, &*gate).await }
    })
    .await
}

pub fn inbox() -> Inbox {
    let (ask, ask_left_ms) = with_taken(|m| {
        let mut waiting = ASK.lock().unwrap_or_else(|e| e.into_inner());
        let meta = META.lock().unwrap_or_else(|e| e.into_inner());
        let mut rows: Vec<(Instant, Pending)> = vec![];
        for (id, read) in waiting.iter_mut().flatten() {
            let Some((email, at)) = m.get(id) else { continue };
            *read = true;
            let requested_by = meta.as_ref().and_then(|x| x.get(id)).map(|(by, _)| by.clone()).unwrap_or_default();
            rows.push((*at, Pending { id: id.clone(), email: email.clone(), requested_by, needs_confirm: true, vendor: vendor_of(id) }));
        }
        rows.sort_by_key(|(at, _)| *at);
        let soonest = rows.iter().map(|(at, p)| left(&p.id, *at).as_millis() as u64).min();
        (rows.into_iter().map(|(_, p)| p).collect(), soonest)
    });
    Inbox { ask, ask_left_ms, done: std::mem::take(&mut *DONE.lock().unwrap_or_else(|e| e.into_inner())) }
}

pub async fn give_up_unread(relay: &Relay, data_dir: &Path, id: &str) -> bool {
    give_up_unread_with(relay, data_dir, id, NO_WINDOW).await
}

/// 同上，原因由呼叫端給（有畫面的電腦版是 `NO_WINDOW`，無視窗版是 `HEADLESS_NO_CONFIRM`）
pub async fn give_up_unread_with(relay: &Relay, data_dir: &Path, id: &str, reason: &str) -> bool {
    let over = reason == HEADLESS_NO_CONFIRM && is_signed(id) && !auto_allowed(data_dir, crate::heartbeat::now_ms());
    let reason = if over { RATE_LIMITED } else { reason };
    let gone = with_taken(|m| {
        let read = ASK.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|a| a.get(id).copied());
        read == Some(false) && m.remove(id).is_some()
    });
    if gone {
        log_event(data_dir, "no_window", id, reason);
        taken_persist(data_dir);
        send_result(relay, data_dir, id, "failed", reason).await;
    }
    gone
}
