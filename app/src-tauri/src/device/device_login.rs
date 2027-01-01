//! 裝置授權登入（用戶端）：沒有畫面的主機跑 `asn-bridge login`，拿短碼，等人在已登入的 ASN 輸入短碼核准，
//! 然後把後台發的節點金鑰存進 `<ASN_HOME>/<代號>.key`（權限 600，寫完讀回比對）。後端見 supabase/functions/_shared/device_code.ts。
//!
//! 規矩：金鑰只在 [`Poll::Approved`] 裡出現一次，直接寫檔；不進 log、不印出（Debug 一律遮住金鑰與裝置碼）。
//! 本檔是核心模組（無視窗橋也要用），不得碰 tauri。
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

/// start 的結果。裝置碼是輪詢用的憑證，Debug 不印
#[derive(Clone, PartialEq, Eq)]
pub struct Started {
    pub user_code: String,
    pub device_code: String,
    /// 輪詢間隔（秒）
    pub interval: u64,
    /// 幾秒後到期
    pub expires_in: u64,
}
impl std::fmt::Debug for Started {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Started").field("user_code", &self.user_code).field("device_code", &"<不顯示>").field("interval", &self.interval).finish()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum Poll {
    Pending,
    Approved { id: String, key: String, bell_topic: String, account: Option<crate::cloud_node::Account> },
    Expired,
}
impl std::fmt::Debug for Poll {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Poll::Pending => write!(f, "Pending"),
            Poll::Expired => write!(f, "Expired"),
            Poll::Approved { id, .. } => f.debug_struct("Approved").field("id", id).field("key", &"<不顯示>").finish(),
        }
    }
}

/// 後端錯誤碼 → 給人看的話
pub fn error_text(code: &str) -> String {
    match code {
        "rate_limited" => "這個網路位址申請得太頻繁了，請一小時後再試".to_string(),
        "expired" => "短碼已經過期，請重新執行 asn-bridge login".to_string(),
        "invalid_device_code" => "後台不認得這次申請，請重新執行 asn-bridge login".to_string(),
        "tenant_inactive" => crate::relay::TENANT_INACTIVE_TEXT.to_string(),
        "internal" => "伺服器暫時有問題，請稍後再試".to_string(),
        _ => "申請沒有成功，請稍後再試".to_string(),
    }
}

pub const CODE_TTL_SECS: u64 = 600;

pub fn approve_error_text(code: &str) -> Option<String> {
    let minutes = CODE_TTL_SECS / 60;
    Some(match code {
        "invalid_code" => format!("設備碼不對，或已經過期（{minutes} 分鐘有效）。請看主機上顯示的設備碼再輸入一次"),
        "rate_limited" => "輸錯太多次了，請 15 分鐘後再試".to_string(),
        "id_taken" => "這個節點代號已經有人用了，請換一個".to_string(),
        "bad_id_prefix" => "節點代號的開頭不符合這個帳號的規則，請留空讓系統自動取，或改用帳號指定的開頭".to_string(),
        "too_many" => "節點（電腦、雲端代理、無畫面主機）已達上限，請先撤銷用不到的".to_string(),
        _ => return None,
    })
}

pub fn user_code(raw_code: &str) -> Option<String> {
    let code: String = raw_code.chars().filter(|c| !c.is_whitespace() && *c != '-').collect::<String>().to_uppercase();
    if code.chars().count() != 8 || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(format!("{}-{}", &code[..4], &code[4..]))
}

pub fn approve_body(raw_code: &str, raw_name: &str, raw_id: &str) -> Result<Value, String> {
    let code = user_code(raw_code).ok_or("請輸入主機上顯示的 8 碼設備碼（例如 ABCD-2345）")?;
    let name = raw_name.trim();
    let n = name.chars().count();
    if n == 0 || n > 40 || name.chars().any(|c| c.is_control()) {
        return Err("請輸入這台主機的名字（1 到 40 個字）".into());
    }
    let mut body = json!({ "user_code": code, "name": name });
    put_node_id(&mut body, raw_id)?;
    Ok(body)
}

pub fn put_node_id(body: &mut Value, raw_id: &str) -> Result<(), String> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Ok(());
    }
    if !crate::identity::valid_id(id) {
        return Err("節點代號只能用英文、數字、-、_，最多 32 個字".into());
    }
    body["node_id"] = json!(id);
    Ok(())
}

async fn post(client: &reqwest::Client, url: &str, action: &str, body: Value) -> Result<(u16, Value), String> {
    let r = client
        .post(format!("{}?action={action}", url.trim_end_matches('/')))
        .timeout(Duration::from_secs(30))
        .json(&body)
        .send()
        .await
        .map_err(|_| "連不上後台，請檢查網路".to_string())?;
    let status = r.status().as_u16();
    let text = r.text().await.map_err(|_| "讀不到後台的回應".to_string())?;
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

fn code_of(v: &Value) -> &str {
    v.get("error").and_then(Value::as_str).unwrap_or("")
}

pub async fn start_with_pub(client: &reqwest::Client, url: &str, sign_pub: Option<&str>) -> Result<Started, String> {
    let body = match sign_pub {
        Some(p) => json!({ "sign_pub": p }),
        None => json!({}),
    };
    start(client, url, body).await
}

pub async fn start_cloud(client: &reqwest::Client, url: &str, called: Option<&str>) -> Result<Started, String> {
    let mut body = json!({ "kind": "cloud" });
    if let Some(called) = called {
        body["name"] = json!(called);
    }
    start(client, url, body).await
}

async fn start(client: &reqwest::Client, url: &str, body: Value) -> Result<Started, String> {
    let named = body.get("name").is_some();
    let (status, v) = post(client, url, "device_code_start", body).await?;
    if named && code_of(&v) == "bad_request" {
        return Err(crate::i18n::text("zh-Hant", "headless.cloud_name_refused", &[]));
    }
    if status != 200 {
        return Err(error_text(code_of(&v)));
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let n = |k: &str, d: u64| v.get(k).and_then(Value::as_u64).unwrap_or(d);
    let st = Started { user_code: s("user_code"), device_code: s("device_code"), interval: n("interval", 5).min(30), expires_in: n("expires_in", CODE_TTL_SECS) };
    if st.user_code.is_empty() || st.device_code.is_empty() {
        return Err("後台回的資料格式不對".into());
    }
    Ok(st)
}

/// 輪詢一次。太快（slow_down）當作還在等
pub async fn poll(client: &reqwest::Client, url: &str, device_code: &str) -> Result<Poll, String> {
    let (status, v) = post(client, url, "device_code_poll", json!({ "device_code": device_code })).await?;
    match status {
        200 => match v.get("status").and_then(Value::as_str) {
            Some("approved") => {
                let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                let (id, key) = (s("id"), s("key"));
                if !crate::identity::valid_id(&id) || key.trim().is_empty() {
                    return Err("後台回的資料格式不對".into());
                }
                Ok(Poll::Approved { id, key, bell_topic: s("bell_topic"), account: serde_json::from_value(v["account"].clone()).ok() })
            }
            _ => Ok(Poll::Pending),
        },
        410 => Ok(Poll::Expired),
        429 if code_of(&v) == "slow_down" => Ok(Poll::Pending),
        500..=599 => Ok(Poll::Pending),
        _ => Err(error_text(code_of(&v))),
    }
}

/// [`save_key`] 會寫進資料夾最上層的項目名（金鑰檔、節點代號檔）。無視窗橋判斷「全新機器」時要把這些排除（#2863），
/// 名單放在這裡、跟著 save_key 走：save_key 多寫了什麼，這裡就要跟著加（測試 `寫入的項目名單_就是_save_key_實際寫的` 守）
pub fn saved_names(id: &str) -> Vec<String> {
    vec![format!("{id}.key"), "node".to_string()]
}

/// 把金鑰寫到 `<dir>/<id>.key`：建檔時就是 600（不會有一瞬間別人讀得到），寫完讀回比對。
pub fn save_key(dir: &Path, id: &str, key: &str) -> Result<(), String> {
    let aead = crate::secret_file::platform_aead();
    save_key_with(dir, id, key, aead.as_deref())
}

/// [`save_key`] 的本體（金鑰庫由呼叫的一方給，測試用）
pub fn save_key_with(dir: &Path, id: &str, key: &str, aead: Option<&dyn crate::android_keywrap::Aead>) -> Result<(), String> {
    if !crate::identity::valid_id(id) {
        return Err("節點代號格式不對".into());
    }
    crate::private_fs::create_dir_all(dir).map_err(|e| format!("建不了資料夾：{e}"))?;
    let f = dir.join(format!("{id}.key"));
    // 手機：金鑰庫加密、原子寫入（secret_file.rs），加密失敗就回錯誤、不寫檔；沒有金鑰庫的系統才走原本的寫法
    let sealed = crate::secret_file::write_node_key(&f, id, key, aead)?;
    let back = if sealed {
        crate::secret_file::read_node_key(&f, id, aead).map_err(|_| "金鑰存完讀不回來".to_string())?
    } else {
        {
            let _g = crate::secret_file::lock();
            crate::private_fs::write_private(&f, key.as_bytes()).map_err(|e| format!("金鑰存不進這台電腦：{e}"))?;
        }
        std::fs::read_to_string(&f).map_err(|e| format!("金鑰存完讀不回來：{e}"))?
    };
    if back.trim() != key {
        return Err("金鑰存到這台電腦後讀回不一致，請帳號擁有者重新核准一次".into());
    }
    crate::settings::atomic::write(&dir.join("node"), id.as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("存不了節點代號：{e}"))
}

fn current_node(dir: &Path) -> Option<String> {
    std::fs::read_to_string(dir.join("node")).ok().map(|s| s.trim().to_string()).filter(|s| crate::identity::valid_id(s))
}

pub fn relogin_notice(old: &str) -> String {
    format!("這台已經登入過（節點代號 {old}）。只是要啟動的話，按 Ctrl+C 取消，直接執行 asn-bridge run。繼續核准的話，這台會改用新的節點代號，在 ASN 裡會多一台。")
}

pub fn switched_text(old: &str, id: &str) -> String {
    format!("這台原本是 {old}，之後改用 {id}。asn-bridge run 如果還在執行，請重新啟動它；原本那台不用了，可以在 ASN 的設備清單移除。")
}

pub const ENTER_CODE_TEXT: &str = "請在已登入 ASN 的手機或電腦輸入這組碼";
pub const ENTER_CODE_WHERE: &str = "輸入的地方：打開「設定 → 設備」，按「＋雲端設備」，再按「下一步」。";

fn unsaved_key_text(save_err: &str, retired: Result<(), String>) -> String {
    match retired {
        Ok(()) => format!("{save_err}。剛核准的這台已經從帳號撤掉，不會留下沒人用的設備；處理好之後重新執行 asn-bridge login 即可"),
        Err(raw) => format!("{save_err}。剛核准的這台沒能從帳號撤掉（{raw}），請到 ASN 的設備清單把它移除，再重新執行 asn-bridge login"),
    }
}

pub fn instructions(user_code: &str, expires_in: u64) -> Vec<String> {
    vec![
        format!("要讓這台主機加入你的 ASN，{ENTER_CODE_TEXT}："),
        format!("短碼：{user_code}"),
        ENTER_CODE_WHERE.to_string(),
        "核准時會嘗試一併登記這台的設備金鑰；登記成功後，你的電腦和手機連它時不用再核對指紋（要後台支援才會成功，成不成功之後可用 asn-bridge remote status 確認）。".to_string(),
        "核准前請確認：核准畫面上的短碼，必須和這裡顯示的一模一樣；不一樣就不要核准。".to_string(),
        format!("（{} 分鐘內有效；等待核准中，按 Ctrl+C 可取消）", (expires_in / 60).max(1)),
    ]
}

pub const KEY_SAVED_TEXT: &str = "這台的設備金鑰已存好（存在這台的資料夾裡，沒有顯示）。啟動後請用 asn-bridge remote status 確認它是否已登記為你本人的設備。";

pub struct Keys {
    pub load: crate::device_id::live::KeyLoader,
    pub protect: fn(&Path) -> Box<dyn crate::auth::Protector>,
}

impl Keys {
    pub fn real() -> Keys {
        Keys { load: std::sync::Arc::new(crate::device_id::live::key), protect: crate::device_id::protector }
    }
}

async fn adopt_device_key(url: &str, dir: &Path, id: &str, node_key: &str, pending: &crate::device_id::PendingKey, keys: &Keys, say: &dyn Fn(&str)) {
    let work = crate::identity::work_dir(dir, id);
    let prot = (keys.protect)(&work);
    match crate::device_id::live::adopt(&work, pending, prot.as_ref()) {
        Ok(crate::device_id::Adopted::Written) => say(KEY_SAVED_TEXT),
        Ok(crate::device_id::Adopted::Kept) => {
            say("這台的資料夾裡本來就有設備金鑰，沿用它，沒有覆蓋。接著用它上傳：");
            let relay = crate::relay::Relay::new(url.trim_end_matches('/').to_string(), node_key.to_string(), id.to_string(), String::new());
            crate::key_bind::publish_once(&relay, &work, keys.load.clone(), say).await;
        }
        Err(e) => say(&format!("設備金鑰沒有存成功：{e}。asn-bridge run 啟動時會自己產生一把，之後請執行 asn-bridge remote bind 登記")),
    }
}

#[cfg(test)]
pub async fn login(client: &reqwest::Client, url: &str, dir: &Path, say: &dyn Fn(&str), keys: &Keys) -> Result<String, String> {
    login_as(client, url, dir, None, say, keys).await
}

pub async fn login_as(client: &reqwest::Client, url: &str, dir: &Path, cloud: Option<crate::cloud_claim::Ask<'_>>, say: &dyn Fn(&str), keys: &Keys) -> Result<String, String> {
    use crate::cloud_claim;
    let pending = crate::device_id::generate_pending()?;
    let old = current_node(dir);
    let once = cloud.is_some_and(|ask| !ask.wait);
    if let Some(id) = old.as_deref().filter(|_| once) {
        if cloud_claim::still_in(dir, url, id).await? {
            cloud_claim::forget(dir);
            say(&cloud_claim::already(id));
            return Ok(id.to_string());
        }
    }
    let again = cloud.and_then(|ask| cloud_claim::kept(dir, url, ask.name, say));
    let mut ask_first = again.is_some();
    let st = match (again, cloud) {
        (Some(st), _) => st,
        (None, Some(ask)) => {
            cloud_claim::room(dir)?;
            let st = start_cloud(client, url, ask.name).await?;
            cloud_claim::keep(dir, url, ask.name, &st)?;
            st
        }
        (None, None) => start_with_pub(client, url, Some(pending.public_b64())).await?,
    };
    let show = || {
        if let Some(old) = &old {
            let notice = relogin_notice(old);
            say(&if once { cloud_claim::rejoin(old) } else if cloud.is_some() { notice.replace("asn-bridge run", "asn-bridge run --inbox") } else { notice });
        }
        let lines = if cloud.is_some() { crate::cloud_node::instructions(&st.user_code, (st.expires_in / 60).max(1)) } else { instructions(&st.user_code, st.expires_in) };
        lines.iter().for_each(|line| say(line));
    };
    if !ask_first {
        show();
        if once {
            return Err(cloud_claim::waiting(&st));
        }
    }
    let started = Instant::now();
    let deadline = Duration::from_secs(st.expires_in);
    let over = |text: String| {
        let expired = text == error_text("expired");
        if cloud.is_none() || !(expired || text == error_text("invalid_device_code")) {
            return Err(text);
        }
        cloud_claim::forget(dir);
        if let Some(id) = current_node(dir).filter(|id| expired && Some(id) != old.as_ref()) {
            say(&cloud_claim::already(&id));
            return Ok(id);
        }
        Err(if expired { cloud_claim::expired() } else { text })
    };
    loop {
        if !ask_first {
            tokio::time::sleep(Duration::from_secs(st.interval)).await;
        }
        if started.elapsed() > deadline + Duration::from_secs(st.interval) {
            return over(error_text("expired"));
        }
        let (answer, offline) = match poll(client, url, &st.device_code).await {
            Err(e) if e.contains("連不上") || e.contains("讀不到") => (Ok(Poll::Pending), Some(e)),
            answer => (answer, None),
        };
        match answer {
            Ok(Poll::Pending) => {
                if std::mem::take(&mut ask_first) {
                    show();
                }
                if once {
                    return Err(offline.into_iter().chain([cloud_claim::waiting(&st)]).collect::<Vec<_>>().join("\n"));
                }
            }
            Ok(Poll::Expired) => return over(error_text("expired")),
            Ok(Poll::Approved { id, key, account, .. }) => {
                let saved = save_key(dir, &id, &key);
                if cloud.is_some() {
                    cloud_claim::forget(dir);
                }
                if let Err(e) = saved {
                    return Err(unsaved_key_text(&e, crate::relay::Relay::retire_unsaved_node(url, &id, &key).await));
                }
                if cloud.is_some() {
                    crate::cloud_node::joined(&crate::identity::work_dir(dir, &id), &id, account).iter().for_each(|line| say(line));
                } else {
                    say(&format!("已核准：節點代號 {id}，金鑰已存進 {}（沒有顯示）。接著執行 asn-bridge run。", dir.join(format!("{id}.key")).display()));
                }
                if let Some(old) = old.as_deref().filter(|o| *o != id) {
                    say(&switched_text(old, &id));
                }
                if cloud.is_none() {
                    adopt_device_key(url, dir, &id, &key, &pending, keys, say).await;
                }
                return Ok(id);
            }
            Err(e) => return over(e),
        }
    }
}

#[cfg(test)]
#[path = "device_login_key_tests.rs"]
mod key_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// 本機假後端（只連 127.0.0.1）：依序回罐頭（用完後重複最後一個），記下每個請求
    fn fake_server(script: Vec<(u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let seen = Arc::new(Mutex::new(vec![]));
        let s2 = seen.clone();
        std::thread::spawn(move || {
            let mut i = 0;
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = vec![0u8; 16384];
                let n = c.read(&mut buf).unwrap_or(0);
                s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
                let (status, body) = script[i.min(script.len() - 1)].clone();
                i += 1;
                if status == 0 {
                    continue;
                }
                let _ = write!(c, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, seen)
    }

    const START_OK: &str = r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","expires_in":600,"interval":0}"#;
    const APPROVED: &str = r#"{"status":"approved","id":"t1-box","key":"SECRETKEY_once_only","bell_topic":"bell-x"}"#;

    #[tokio::test]
    async fn 開始_回短碼和裝置碼_不帶任何金鑰() {
        let (url, seen) = fake_server(vec![(200, START_OK.into())]);
        let st = start_with_pub(&reqwest::Client::new(), &url, None).await.unwrap();
        assert_eq!((st.user_code.as_str(), st.interval, st.expires_in), ("ABCD-2345", 0, 600));
        assert!(!format!("{st:?}").contains("DEVICECODE_secret"), "Debug 不印裝置碼");
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=device_code_start"));
        let low = reqs[0].to_lowercase();
        assert!(!low.contains("x-relay-key") && !low.contains("authorization"), "開始時沒有任何憑證");
    }

    #[tokio::test]
    async fn 開始_頻率限制與格式錯誤() {
        let (u, _) = fake_server(vec![(429, r#"{"error":"rate_limited"}"#.into())]);
        assert!(start_with_pub(&reqwest::Client::new(), &u, None).await.unwrap_err().contains("頻繁"));
        let (u, _) = fake_server(vec![(200, r#"{"user_code":""}"#.into())]);
        assert!(start_with_pub(&reqwest::Client::new(), &u, None).await.unwrap_err().contains("格式不對"));
    }

    #[tokio::test]
    async fn 輪詢_各種狀態() {
        let c = reqwest::Client::new();
        let (u, seen) = fake_server(vec![(200, r#"{"status":"pending","interval":5}"#.into())]);
        assert_eq!(poll(&c, &u, "DEVICECODE_secret").await.unwrap(), Poll::Pending);
        assert!(seen.lock().unwrap()[0].contains(r#""device_code":"DEVICECODE_secret""#));
        let (u, _) = fake_server(vec![(429, r#"{"error":"slow_down"}"#.into())]);
        assert_eq!(poll(&c, &u, "x").await.unwrap(), Poll::Pending, "太快當作還在等");
        let (u, _) = fake_server(vec![(410, r#"{"error":"expired"}"#.into())]);
        assert_eq!(poll(&c, &u, "x").await.unwrap(), Poll::Expired);
        let (u, _) = fake_server(vec![(404, r#"{"error":"invalid_device_code"}"#.into())]);
        assert!(poll(&c, &u, "x").await.unwrap_err().contains("不認得"));
        let (u, _) = fake_server(vec![(200, APPROVED.into())]);
        let p = poll(&c, &u, "x").await.unwrap();
        assert_eq!(p, Poll::Approved { id: "t1-box".into(), key: "SECRETKEY_once_only".into(), bell_topic: "bell-x".into(), account: None });
        assert!(!format!("{p:?}").contains("SECRETKEY_once_only"), "Debug 不印金鑰");
        let (u, _) = fake_server(vec![(200, r#"{"status":"approved","id":"../x","key":"K"}"#.into())]);
        assert!(poll(&c, &u, "x").await.is_err());
        let (u, _) = fake_server(vec![(200, r#"{"status":"approved","id":"ok","key":" "}"#.into())]);
        assert!(poll(&c, &u, "x").await.is_err());
    }

    #[tokio::test]
    async fn 輪詢_帳號停用_說帳號停用中() {
        let (u, _) = fake_server(vec![(403, r#"{"error":"tenant_inactive"}"#.into())]);
        let e = poll(&reqwest::Client::new(), &u, "x").await.unwrap_err();
        assert_eq!(e, crate::relay::TENANT_INACTIVE_TEXT);
    }

    #[test]
    fn 寫入的項目名單_就是_save_key_實際寫的() {
        let d = tempfile::tempdir().unwrap();
        save_key(d.path(), "t9", "K").unwrap();
        let mut got: Vec<String> = std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        let mut want = saved_names("t9");
        got.sort();
        want.sort();
        assert_eq!(got, want, "save_key 在資料夾最上層寫的檔，要和 saved_names 一致");
    }

    #[test]
    fn 存金鑰_讀回一致_權限_600_並寫節點代號() {
        let d = tempfile::tempdir().unwrap();
        save_key(d.path(), "t1-box", "SECRETKEY_once_only").unwrap();
        assert_eq!(crate::secret_file::stored_node_key(d.path(), "t1-box"), "SECRETKEY_once_only");
        assert_eq!(std::fs::read_to_string(d.path().join("node")).unwrap(), "t1-box");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(d.path().join("t1-box.key")).unwrap().permissions().mode() & 0o777, 0o600);
            // 檔案已存在且權限寬鬆：寫完仍是 600
            std::fs::set_permissions(d.path().join("t1-box.key"), std::fs::Permissions::from_mode(0o644)).unwrap();
            save_key(d.path(), "t1-box", "SECRETKEY_two").unwrap();
            assert_eq!(std::fs::metadata(d.path().join("t1-box.key")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        save_key(d.path(), "other", "K2").unwrap();
        assert_eq!(std::fs::read_to_string(d.path().join("node")).unwrap(), "other");
        assert!(d.path().join("t1-box.key").exists());
        assert!(save_key(d.path(), "../evil", "K").is_err());
        assert!(!d.path().join("../evil.key").exists());
    }

    /// 金鑰庫加密不了的假後端
    struct BrokenSeal;
    impl crate::android_keywrap::Aead for BrokenSeal {
        fn seal(&self, _aad: &[u8], _plain: &[u8]) -> Result<Vec<u8>, String> {
            Err("加密".into())
        }
        fn open(&self, _aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
            Ok(sealed.to_vec())
        }
    }

    #[test]
    fn 存金鑰_加密失敗_回白話錯誤_資料夾裡什麼都不多出來() {
        let d = tempfile::tempdir().unwrap();
        let e = save_key_with(d.path(), "t1-box", "SECRETKEY_once_only", Some(&BrokenSeal)).unwrap_err();
        assert_eq!(e, crate::secret_file::SEAL_REFUSED_MSG);
        assert!(!e.contains("SECRETKEY_once_only"));
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0, "沒有金鑰檔、沒有節點代號檔、沒有暫存檔");
    }

    #[tokio::test]
    async fn 整個流程_等待後核准_金鑰只進檔案不進輸出() {
        let (url, seen) = fake_server(vec![
            (200, START_OK.into()),
            (200, r#"{"status":"pending","interval":5}"#.into()),
            (200, r#"{"status":"pending","interval":5}"#.into()),
            (200, APPROVED.into()),
        ]);
        let d = tempfile::tempdir().unwrap();
        let said = Mutex::new(String::new());
        let id = login(&reqwest::Client::new(), &url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &crate::key_bind::tests::plain_keys()).await.unwrap();
        assert_eq!(id, "t1-box");
        assert_eq!(crate::secret_file::stored_node_key(d.path(), "t1-box"), "SECRETKEY_once_only");
        let out = said.lock().unwrap().clone();
        assert!(out.contains("ABCD-2345") && out.contains("t1-box"), "{out}");
        assert!(out.contains(ENTER_CODE_TEXT) && !out.contains("://") && !out.contains("myasn.app"), "只能在已登入的 ASN 核准，不印網址\n{out}");
        assert!(!out.contains("SECRETKEY_once_only") && !out.contains("DEVICECODE_secret"), "輸出不含金鑰與裝置碼");
        assert_eq!(seen.lock().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn 整個流程_等核准時後台回5xx_繼續等_核准後照樣加入_8013() {
        let (url, seen) = fake_server(vec![
            (200, START_OK.into()),
            (200, r#"{"status":"pending","interval":5}"#.into()),
            (502, "<html>bad gateway</html>".into()),
            (504, String::new()),
            (500, r#"{"error":"internal"}"#.into()),
            (503, String::new()),
            (200, APPROVED.into()),
        ]);
        let d = tempfile::tempdir().unwrap();
        let id = login(&reqwest::Client::new(), &url, d.path(), &|_| {}, &crate::key_bind::tests::plain_keys()).await.unwrap();
        assert_eq!(id, "t1-box");
        assert_eq!(crate::secret_file::stored_node_key(d.path(), "t1-box"), "SECRETKEY_once_only");
        assert_eq!(seen.lock().unwrap().len(), 7);
        let c = reqwest::Client::new();
        for code in [500u16, 502, 503, 504] {
            let (u, _) = fake_server(vec![(code, String::new())]);
            assert_eq!(poll(&c, &u, "x").await.unwrap(), Poll::Pending, "{code}");
        }
    }

    #[tokio::test]
    async fn 整個流程_核准那次回應沒送到_再問一次拿新金鑰存下_8013() {
        let (url, seen) = fake_server(vec![
            (200, START_OK.into()),
            (0, String::new()),
            (200, r#"{"status":"approved","id":"t1-box","key":"SECRETKEY_second","bell_topic":"bell-x"}"#.into()),
        ]);
        let d = tempfile::tempdir().unwrap();
        let said = Mutex::new(String::new());
        let id = login(&reqwest::Client::new(), &url, d.path(), &|m| said.lock().unwrap().push_str(m), &crate::key_bind::tests::plain_keys()).await.unwrap();
        assert_eq!(id, "t1-box");
        assert_eq!(crate::secret_file::stored_node_key(d.path(), "t1-box"), "SECRETKEY_second");
        assert!(!said.lock().unwrap().contains("SECRETKEY_second"));
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn 整個流程_過期不寫任何檔() {
        let (url, _) = fake_server(vec![(200, START_OK.into()), (410, r#"{"error":"expired"}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        let e = login(&reqwest::Client::new(), &url, d.path(), &|_| {}, &crate::key_bind::tests::plain_keys()).await.unwrap_err();
        assert!(e.contains("過期"), "{e}");
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn 整個流程_金鑰存不下來_用剛拿到的金鑰把節點撤掉_重試不會越積越多_2613() {
        let (url, seen) = fake_server(vec![(200, START_OK.into()), (200, APPROVED.into()), (200, r#"{"ok":true}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        let not_dir = d.path().join("occupied");
        std::fs::write(&not_dir, "x").unwrap();
        let said = Mutex::new(String::new());
        let e = login(&reqwest::Client::new(), &url, &not_dir, &|m| said.lock().unwrap().push_str(m), &crate::key_bind::tests::plain_keys()).await.unwrap_err();
        assert!(e.contains("建不了資料夾") && e.contains("已經從帳號撤掉"), "{e}");
        assert!(!e.contains("SECRETKEY_once_only") && !said.lock().unwrap().contains("SECRETKEY_once_only"));
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 3, "start、poll、leave 各一次");
        let leave = reqs[2].to_lowercase();
        assert!(leave.starts_with("post /relay?action=leave "), "{}", reqs[2]);
        assert!(leave.contains("x-relay-key: secretkey_once_only"), "撤掉要用剛核准拿到的那把金鑰\n{}", reqs[2]);
    }

    #[tokio::test]
    async fn 整個流程_金鑰存不下來_撤也撤不掉_請使用者到設備清單移除_2613() {
        let (url, seen) = fake_server(vec![(200, START_OK.into()), (200, APPROVED.into()), (401, r#"{"error":"unauthorized"}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        let not_dir = d.path().join("occupied");
        std::fs::write(&not_dir, "x").unwrap();
        let e = login(&reqwest::Client::new(), &url, &not_dir, &|_| {}, &crate::key_bind::tests::plain_keys()).await.unwrap_err();
        assert!(e.contains("建不了資料夾") && e.contains("設備清單把它移除"), "{e}");
        assert!(!e.contains("SECRETKEY_once_only") && e.contains("leave 401 unauthorized"), "原始原因要跟著印出來\n{e}");
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn 整個流程_存得下來就不撤_2613() {
        let (url, seen) = fake_server(vec![(200, START_OK.into()), (200, APPROVED.into()), (200, r#"{"ok":true}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        login(&reqwest::Client::new(), &url, d.path(), &|_| {}, &crate::key_bind::tests::plain_keys()).await.unwrap();
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 2, "存好了不打 leave");
        assert!(!reqs.iter().any(|r| r.contains("action=leave")));
    }

    #[test]
    fn 說明_請到已登入的_asn_輸入短碼_不印任何網址_並提醒核對_4161() {
        let t = instructions("ABCD-2345", 600).join("\n");
        assert!(t.contains("請在已登入 ASN 的手機或電腦輸入這組碼：\n短碼：ABCD-2345\n"), "{t}");
        assert!(t.contains(ENTER_CODE_WHERE), "要寫在哪裡輸入\n{t}");
        assert!(!t.contains("://") && !t.contains("myasn.app") && !t.contains("瀏覽器"), "{t}");
        assert!(t.contains("必須和這裡顯示的一模一樣"), "要提醒核對短碼\n{t}");
        assert!(t.contains("10 分鐘"), "{t}");
    }

    #[tokio::test]
    async fn 設備碼有效時間跟後台一樣是10分鐘_錯誤文字與後台沒給時的預設都是_4270() {
        assert_eq!(CODE_TTL_SECS, 600);
        let stale = approve_error_text("invalid_code").unwrap();
        assert!(stale.contains("（10 分鐘有效）") && !stale.contains("15"), "{stale}");
        assert!(approve_error_text("rate_limited").unwrap().contains("15 分鐘後"), "輸錯次數是後台 15 分鐘內的計數，不是設備碼的有效時間");
        let (url, _) = fake_server(vec![(200, r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","interval":0}"#.into())]);
        let st = start_with_pub(&reqwest::Client::new(), &url, None).await.unwrap();
        assert_eq!(st.expires_in, 600, "後台沒回 expires_in 時照後台現在的 10 分鐘算");
        let t = instructions(&st.user_code, st.expires_in).join("\n");
        assert!(t.contains("（10 分鐘內有效"), "{t}");
    }

    #[test]
    fn 核准輸入整理() {
        let b = approve_body(" abcd 2345 ", " 盒子 ", "").unwrap();
        assert_eq!(b, json!({ "user_code": "ABCD-2345", "name": "盒子" }), "代號留空就不送 node_id");
        assert_eq!(approve_body("abcd-2345", "x", " t1-box ").unwrap()["node_id"], "t1-box");
        assert!(approve_body("ABC", "x", "").unwrap_err().contains("8 碼"));
        assert!(approve_body("ABCD-23!5", "x", "").is_err());
        assert!(approve_body("ABCD-2345", "  ", "").unwrap_err().contains("名字"));
        assert!(approve_body("ABCD-2345", &"字".repeat(41), "").is_err());
        assert!(approve_body("ABCD-2345", "x", "bad id").unwrap_err().contains("節點代號"));
        for c in ["invalid_code", "rate_limited", "id_taken", "bad_id_prefix", "too_many"] {
            assert!(approve_error_text(c).is_some(), "{c}");
        }
        assert!(approve_error_text("unauthorized").is_none(), "其餘沿用帳號動作的說法");
    }

    #[test]
    fn 守門_不印金鑰() {
        let src = include_str!("device_login.rs");
        let prod = &crate::settings::src_scan::prod_source(src);
        for banned in [["print", "ln!"].concat(), ["e", "println!"].concat(), ["e", "log!"].concat(), ["o", "log!"].concat(), ["log", "::"].concat(), ["tracing", "::"].concat()] {
            assert!(!prod.contains(&banned), "device_login.rs 不該出現 {banned}（輸出一律走傳進來的 say，且不含金鑰）");
        }
        assert!(prod.contains(r#"field("key", &"<不顯示>")"#));
    }
}
