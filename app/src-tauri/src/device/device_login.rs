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
    Approved { id: String, key: String, bell_topic: String },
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
        "internal" => "伺服器暫時有問題，請稍後再試".to_string(),
        _ => "申請沒有成功，請稍後再試".to_string(),
    }
}

/// 核准端（已登入的 ASN）的錯誤碼 → 給人看的話
pub fn approve_error_text(code: &str) -> Option<String> {
    Some(match code {
        "invalid_code" => "設備碼不對，或已經過期（15 分鐘有效）。請看主機上顯示的設備碼再輸入一次",
        "rate_limited" => "輸錯太多次了，請 15 分鐘後再試",
        "id_taken" => "這個節點代號已經有人用了，請換一個",
        "bad_id_prefix" => "節點代號的開頭不符合這個帳號的規則，請留空讓系統自動取，或改用帳號指定的開頭",
        "too_many" => "節點（電腦、雲端代理、無畫面主機）已達上限，請先撤銷用不到的",
        _ => return None,
    }
    .to_string())
}

/// 核准的輸入整理成要送後台的內容：短碼 8 碼（容忍小寫、空白、連字號）、名字 1～40 字不含控制字元、代號（可留空）英數 -_ 1～32 字。不合格回說明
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
    let id = raw_id.trim();
    if !id.is_empty() && !crate::identity::valid_id(id) {
        return Err("節點代號只能用英文、數字、-、_，最多 32 個字".into());
    }
    let mut body = json!({ "user_code": code, "name": name });
    if !id.is_empty() {
        body["node_id"] = json!(id);
    }
    Ok(body)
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

pub async fn start(client: &reqwest::Client, url: &str) -> Result<Started, String> {
    let (status, v) = post(client, url, "device_code_start", json!({})).await?;
    if status != 200 {
        return Err(error_text(code_of(&v)));
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let n = |k: &str, d: u64| v.get(k).and_then(Value::as_u64).unwrap_or(d);
    let st = Started { user_code: s("user_code"), device_code: s("device_code"), interval: n("interval", 5).min(30), expires_in: n("expires_in", 900) };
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
                Ok(Poll::Approved { id, key, bell_topic: s("bell_topic") })
            }
            _ => Ok(Poll::Pending),
        },
        410 => Ok(Poll::Expired),
        429 if code_of(&v) == "slow_down" => Ok(Poll::Pending),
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
    // 這台電腦自己的節點代號：還沒有才寫（已經有就不動，同 register.mjs）
    let node_file = dir.join("node");
    if !node_file.exists() {
        std::fs::write(&node_file, id).map_err(|e| format!("存不了節點代號：{e}"))?;
    }
    Ok(())
}

/// 網頁核准頁（官網 site/public/link）。短碼放在網址的 code 參數；網址不帶任何別的資訊
pub const APPROVE_PAGE: &str = "https://asnmessenger.web.app/link/";

fn unsaved_key_text(save_err: &str, retired: Result<(), String>) -> String {
    match retired {
        Ok(()) => format!("{save_err}。剛核准的這台已經從帳號撤掉，不會留下沒人用的設備；處理好之後重新執行 asn-bridge login 即可"),
        Err(raw) => format!("{save_err}。剛核准的這台沒能從帳號撤掉（{raw}），請到 ASN 的設備清單把它移除，再重新執行 asn-bridge login"),
    }
}

pub fn approve_url(user_code: &str) -> String {
    format!("{APPROVE_PAGE}?code={user_code}")
}

/// 主機上印給人看的說明：方法一網址（手機或電腦瀏覽器，登入後按「核准」），方法二電腦版輸入短碼。兩種都印，短碼一定在。
pub fn instructions(user_code: &str, expires_in: u64) -> Vec<String> {
    vec![
        "要讓這台主機加入你的 ASN，請擇一核准（兩種都需要登入你的 ASN 帳號）：".to_string(),
        "方法一：用手機或電腦的瀏覽器打開下面的網址，登入後按「核准」。".to_string(),
        format!("  {}", approve_url(user_code)),
        "方法二：在已登入的 ASN 電腦版，打開「設定 → 帳號 → 雲端代理」，按「輸入短碼核准主機」，輸入下面的短碼並為這台主機取名。".to_string(),
        format!("短碼：{user_code}"),
        "核准前請確認：核准畫面上的短碼，必須和這裡顯示的一模一樣；不一樣就不要核准。".to_string(),
        format!("（{} 分鐘內有效；等待核准中，按 Ctrl+C 可取消）", (expires_in / 60).max(1)),
    ]
}

/// 整個流程：start → 說明 → 輪詢 → 存金鑰。成功回節點代號。`say` 輸出給人看的話（不含金鑰）。
pub async fn login(client: &reqwest::Client, url: &str, dir: &Path, say: &dyn Fn(&str)) -> Result<String, String> {
    let st = start(client, url).await?;
    for line in instructions(&st.user_code, st.expires_in) {
        say(&line);
    }
    let started = Instant::now();
    let deadline = Duration::from_secs(st.expires_in);
    loop {
        tokio::time::sleep(Duration::from_secs(st.interval)).await;
        if started.elapsed() > deadline + Duration::from_secs(st.interval) {
            return Err(error_text("expired"));
        }
        match poll(client, url, &st.device_code).await {
            Ok(Poll::Pending) => {}
            Ok(Poll::Expired) => return Err(error_text("expired")),
            Ok(Poll::Approved { id, key, .. }) => {
                if let Err(e) = save_key(dir, &id, &key) {
                    return Err(unsaved_key_text(&e, crate::relay::Relay::retire_unsaved_node(url, &id, &key).await));
                }
                say(&format!("已核准：節點代號 {id}，金鑰已存進 {}（沒有顯示）。接著執行 asn-bridge run。", dir.join(format!("{id}.key")).display()));
                return Ok(id);
            }
            // 暫時連不上就繼續等，直到到期
            Err(e) if e.contains("連不上") || e.contains("讀不到") => {}
            Err(e) => return Err(e),
        }
    }
}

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
                let _ = write!(c, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, seen)
    }

    const START_OK: &str = r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","expires_in":900,"interval":0}"#;
    const APPROVED: &str = r#"{"status":"approved","id":"t1-box","key":"SECRETKEY_once_only","bell_topic":"bell-x"}"#;

    #[tokio::test]
    async fn 開始_回短碼和裝置碼_不帶任何金鑰() {
        let (url, seen) = fake_server(vec![(200, START_OK.into())]);
        let st = start(&reqwest::Client::new(), &url).await.unwrap();
        assert_eq!((st.user_code.as_str(), st.interval, st.expires_in), ("ABCD-2345", 0, 900));
        assert!(!format!("{st:?}").contains("DEVICECODE_secret"), "Debug 不印裝置碼");
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=device_code_start"));
        let low = reqs[0].to_lowercase();
        assert!(!low.contains("x-relay-key") && !low.contains("authorization"), "開始時沒有任何憑證");
    }

    #[tokio::test]
    async fn 開始_頻率限制與格式錯誤() {
        let (u, _) = fake_server(vec![(429, r#"{"error":"rate_limited"}"#.into())]);
        assert!(start(&reqwest::Client::new(), &u).await.unwrap_err().contains("頻繁"));
        let (u, _) = fake_server(vec![(200, r#"{"user_code":""}"#.into())]);
        assert!(start(&reqwest::Client::new(), &u).await.unwrap_err().contains("格式不對"));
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
        assert_eq!(p, Poll::Approved { id: "t1-box".into(), key: "SECRETKEY_once_only".into(), bell_topic: "bell-x".into() });
        assert!(!format!("{p:?}").contains("SECRETKEY_once_only"), "Debug 不印金鑰");
        // 代號格式不對或沒金鑰＝不當成成功
        let (u, _) = fake_server(vec![(200, r#"{"status":"approved","id":"../x","key":"K"}"#.into())]);
        assert!(poll(&c, &u, "x").await.is_err());
        let (u, _) = fake_server(vec![(200, r#"{"status":"approved","id":"ok","key":" "}"#.into())]);
        assert!(poll(&c, &u, "x").await.is_err());
    }


    /// 讀回這台電腦存的節點金鑰（0.2.22 起 Windows 預設加密：檔案是 ak1: 開頭的密文，要經 secret_file 解開；其他平台是明文）
    fn stored_key(dir: &std::path::Path, node: &str) -> String {
        let f = dir.join(format!("{node}.key"));
        let raw = std::fs::read(&f).unwrap();
        let aead = crate::secret_file::platform_aead();
        if aead.as_deref().is_some_and(|a| a.sealing()) {
            assert!(raw.starts_with(crate::android_keywrap::PREFIX), "預設加密：檔案是密文");
        }
        crate::secret_file::read_node_key(&f, node, aead.as_deref()).unwrap()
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
        assert_eq!(stored_key(d.path(), "t1-box"), "SECRETKEY_once_only");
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
        // 已有節點代號就不動
        save_key(d.path(), "other", "K2").unwrap();
        assert_eq!(std::fs::read_to_string(d.path().join("node")).unwrap(), "t1-box");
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
        let id = login(&reqwest::Client::new(), &url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n"))).await.unwrap();
        assert_eq!(id, "t1-box");
        assert_eq!(stored_key(d.path(), "t1-box"), "SECRETKEY_once_only");
        let out = said.lock().unwrap().clone();
        assert!(out.contains("ABCD-2345") && out.contains("t1-box"), "{out}");
        assert!(out.contains("https://asnmessenger.web.app/link/?code=ABCD-2345"), "login 要印出核准網址\n{out}");
        assert!(!out.contains("SECRETKEY_once_only") && !out.contains("DEVICECODE_secret"), "輸出不含金鑰與裝置碼");
        assert_eq!(seen.lock().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn 整個流程_過期不寫任何檔() {
        let (url, _) = fake_server(vec![(200, START_OK.into()), (410, r#"{"error":"expired"}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        let e = login(&reqwest::Client::new(), &url, d.path(), &|_| {}).await.unwrap_err();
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
        let e = login(&reqwest::Client::new(), &url, &not_dir, &|m| said.lock().unwrap().push_str(m)).await.unwrap_err();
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
        let e = login(&reqwest::Client::new(), &url, &not_dir, &|_| {}).await.unwrap_err();
        assert!(e.contains("建不了資料夾") && e.contains("設備清單把它移除"), "{e}");
        assert!(!e.contains("SECRETKEY_once_only") && e.contains("leave 401 unauthorized"), "原始原因要跟著印出來\n{e}");
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn 整個流程_存得下來就不撤_2613() {
        let (url, seen) = fake_server(vec![(200, START_OK.into()), (200, APPROVED.into()), (200, r#"{"ok":true}"#.into())]);
        let d = tempfile::tempdir().unwrap();
        login(&reqwest::Client::new(), &url, d.path(), &|_| {}).await.unwrap();
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 2, "存好了不打 leave");
        assert!(!reqs.iter().any(|r| r.contains("action=leave")));
    }

    #[test]
    fn 說明_網址帶短碼_備案短碼也印_並提醒核對() {
        assert_eq!(APPROVE_PAGE, "https://asnmessenger.web.app/link/");
        assert_eq!(approve_url("ABCD-2345"), "https://asnmessenger.web.app/link/?code=ABCD-2345");
        let t = instructions("ABCD-2345", 900).join("\n");
        assert!(t.contains("https://asnmessenger.web.app/link/?code=ABCD-2345"), "{t}");
        assert!(t.contains("短碼：ABCD-2345"), "備案：電腦版輸入短碼也要印\n{t}");
        assert!(t.contains("輸入短碼核准主機"), "{t}");
        assert!(t.contains("必須和這裡顯示的一模一樣"), "要提醒核對短碼\n{t}");
        assert!(t.contains("15 分鐘"), "{t}");
        // 網址除了短碼不帶任何東西
        let u = approve_url("ABCD-2345");
        assert_eq!(u.matches('?').count(), 1);
        assert!(!u.contains('&') && !u.contains('#'));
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
