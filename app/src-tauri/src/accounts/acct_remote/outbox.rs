//! 切換結果的送出：重試、寄件匣的讀寫與補送。
use super::*;

// ---------- 回報結果：失敗要重試，重試仍失敗就存檔、之後補報 ----------
// 以前回報失敗只 eprintln：本機明明已經切好了，後端狀態卻停在 taken，手機一直顯示「等使用者按確認」（#300）。
pub(super) const RESULT_RETRY_DELAYS_MS: [u64; 2] = [1000, 3000];

pub(super) const OUTBOX_MAX: usize = 20;

/// 待補報的結果超過這麼久就丟掉：後端把 taken 超過 10 分鐘的指令標成失敗，之後再補報也只會被拒
pub(super) const OUTBOX_MAX_AGE_MS: u64 = 60 * 60 * 1000;

/// 一次回報的結果：送達／被後端明確拒絕（不會因為再試而改變，不重試也不存檔）／暫時失敗（網路、5xx，值得再試）
#[derive(Debug, PartialEq, Clone, Copy)]
pub(super) enum ResultSend {
    Sent,
    Rejected,
    Temporary,
}

/// 錯誤字串形如「acct_switch_result HTTP 404 not_found」：400／404／409 是後端明確拒絕（指令過期、已結案、格式不對），其餘（沒有狀態碼的網路錯誤、5xx…）當暫時失敗
pub(super) fn classify_send_error(err: &str) -> ResultSend {
    if ["HTTP 400", "HTTP 404", "HTTP 409"].iter().any(|c| err.contains(c)) {
        ResultSend::Rejected
    } else {
        ResultSend::Temporary
    }
}

pub(super) fn outbox_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-switch-outbox.json")
}

/// 還沒送達的結果：[{ id, status, detail, at（存進來的時間，毫秒）}]
pub(super) fn outbox_read(data_dir: &Path) -> Vec<Value> {
    std::fs::read_to_string(outbox_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_array().cloned()).unwrap_or_default()
}

pub(super) fn outbox_write(data_dir: &Path, rows: &[Value]) {
    if rows.is_empty() {
        let _ = std::fs::remove_file(outbox_path(data_dir));
    } else {
        let _ = crate::settings::atomic::write(&outbox_path(data_dir), Value::Array(rows.to_vec()).to_string().as_bytes(), crate::settings::atomic::QUEUE);
    }
}

/// 放進待補報：同編號只留最新一筆，最多 OUTBOX_MAX 筆（超過丟最舊的）
pub(super) fn outbox_push(data_dir: &Path, id: &str, status: &str, detail: &str, at_ms: u64) {
    let mut rows = outbox_read(data_dir);
    rows.retain(|r| r.get("id").and_then(Value::as_str) != Some(id));
    rows.push(json!({ "id": id, "status": status, "detail": detail, "at": at_ms }));
    while rows.len() > OUTBOX_MAX {
        rows.remove(0);
    }
    outbox_write(data_dir, &rows);
}

/// 試著送出：送達或被後端明確拒絕就停；暫時失敗就依序等 delays 再試，全失敗回 Temporary。`sleep` 與送出都由呼叫端注入（測試用）。
pub(super) async fn send_with_retry<F, Fut, S, SFut>(mut try_send: F, delays: &[Duration], mut sleep: S) -> ResultSend
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ResultSend>,
    S: FnMut(Duration) -> SFut,
    SFut: std::future::Future<Output = ()>,
{
    let mut last = try_send().await;
    for d in delays {
        if last != ResultSend::Temporary {
            return last;
        }
        sleep(*d).await;
        last = try_send().await;
    }
    last
}

pub(super) async fn post_result(relay: &Relay, id: &str, status: &str, detail: &str) -> ResultSend {
    match relay.api("acct_switch_result", Some(json!({ "id": id, "status": status, "detail": detail }))).await {
        Ok(_) => ResultSend::Sent,
        Err(e) => {
            elog!("acct_switch_result failed: {e}");
            classify_send_error(&e)
        }
    }
}

pub(super) async fn send_result(relay: &Relay, data_dir: &Path, id: &str, status: &str, detail: &str) {
    let d: String = detail.chars().filter(|c| !c.is_control()).take(300).collect();
    let delays: Vec<Duration> = RESULT_RETRY_DELAYS_MS.iter().map(|ms| Duration::from_millis(*ms)).collect();
    let r = send_with_retry(|| post_result(relay, id, status, &d), &delays, |d| tokio::time::sleep(d)).await;
    if r == ResultSend::Temporary {
        outbox_push(data_dir, id, status, &d, crate::heartbeat::now_ms());
    }
}

/// 補報：逐筆送出。送達或被後端明確拒絕（指令已過期／已結案）的拿掉；暫時失敗的留著；存太久（超過 OUTBOX_MAX_AGE_MS）的直接丟。
/// 回傳留下來的列。`post` 由呼叫端注入（測試用）。
pub(super) async fn flush_rows<F, Fut>(rows: Vec<Value>, now_ms: u64, mut post: F) -> Vec<Value>
where
    F: FnMut(String, String, String) -> Fut,
    Fut: std::future::Future<Output = ResultSend>,
{
    let mut left = vec![];
    for r in rows {
        let (Some(id), Some(status)) = (r.get("id").and_then(Value::as_str), r.get("status").and_then(Value::as_str)) else { continue };
        let at = r.get("at").and_then(Value::as_u64).unwrap_or(0);
        if now_ms.saturating_sub(at) > OUTBOX_MAX_AGE_MS {
            continue;
        }
        let detail = r.get("detail").and_then(Value::as_str).unwrap_or("");
        if post(id.to_string(), status.to_string(), detail.to_string()).await == ResultSend::Temporary {
            left.push(r.clone());
        }
    }
    left
}

/// 把之前沒送達的結果再送一次（每次取走指令前呼叫）
pub async fn flush_outbox(relay: &Relay, data_dir: &Path) {
    let rows = outbox_read(data_dir);
    if rows.is_empty() {
        return;
    }
    let left = flush_rows(rows, crate::heartbeat::now_ms(), |id, status, detail| async move { post_result(relay, &id, &status, &detail).await }).await;
    outbox_write(data_dir, &left);
}
