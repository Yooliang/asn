//! 別台送來的切換指令由背景取（asn#2723）：畫面當掉也照樣取走。免確認的直接切；要確認的掛著等畫面來讀，
//! 等太久沒有畫面來讀就回報失敗，讓發起端看得到原因。畫面只讀這裡手上的東西，不自己打後台。
//! 要不要確認、允不允許、指令格式、同一筆只處理一次，都在 `pending`／`apply_with` 判斷，這裡不另寫一份。
//! 無視窗版不呼叫這裡。
use super::*;

/// 多久取一次（後端 3 分鐘沒人取就作廢，60 秒保底有 3 倍餘裕）；門鈴響會立刻取
pub const INCOMING_EVERY: Duration = Duration::from_secs(60);
/// 要確認的指令掛起來後，畫面這麼久沒來讀就當作跳不出確認框
pub const ASK_WAIT: Duration = Duration::from_secs(30);
/// 回給發起端的原因（發起端的畫面前面會接「那台沒有完成切換：」）
pub const NO_WINDOW: &str = "沒辦法跳出確認框，請到那台打開或重開 ASN";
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

/// 畫面來讀：要確認的全部給它（記下讀過了，就不會被當成跳不出框），免確認切過的只給一次
pub fn inbox() -> Inbox {
    let ask: Vec<Pending> = with_taken(|m| {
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
        rows.into_iter().map(|(_, p)| p).collect()
    });
    Inbox { ask, done: std::mem::take(&mut *DONE.lock().unwrap_or_else(|e| e.into_inner())) }
}

/// 要確認的指令掛了 `ASK_WAIT` 還沒有畫面來讀：拿掉並回報失敗。畫面讀過的、已經處理掉的不動。回傳有沒有放棄
pub async fn give_up_unread(relay: &Relay, data_dir: &Path, id: &str) -> bool {
    let gone = with_taken(|m| {
        let read = ASK.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|a| a.get(id).copied());
        read == Some(false) && m.remove(id).is_some()
    });
    if gone {
        log_event(data_dir, "no_window", id, NO_WINDOW);
        taken_persist(data_dir);
        send_result(relay, data_dir, id, "failed", NO_WINDOW).await;
    }
    gone
}
