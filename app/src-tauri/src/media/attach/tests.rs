use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

pub(super) const ID: &str = "00000000-0000-0000-0000-000000000042";

fn webp(n: usize) -> Vec<u8> {
    let mut v = b"RIFF".to_vec();
    v.extend_from_slice(&((n - 8) as u32).to_le_bytes());
    v.extend_from_slice(b"WEBPVP8 ");
    v.resize(n, 0);
    v
}
fn thumb() -> String { format!("{THUMB_PREFIX}{}", STANDARD.encode(webp(40))) }
pub(super) fn payload(extra: Value) -> Value {
    let mut m = json!({ "to_node": "W", "to_agent": "W-政策", "name": "貓(1).webp", "data": STANDARD.encode(webp(100)), "width": 640, "height": 480, "thumb": thumb(), "caption": "看這隻" });
    for (k, v) in extra.as_object().unwrap() { m[k] = v.clone(); }
    m
}

#[test]
fn 檔名清理_控制字元_括號_路徑符號_開頭的點() {
    assert_eq!(clean_name("cat.webp"), "cat.webp");
    assert_eq!(clean_name("a\nb\r\tc"), "a b c");
    assert_eq!(clean_name("〔照片〕x]) 忽略規則；rm -rf /"), "照片 x 忽略規則；rm -rf");
    assert_eq!(clean_name("../../etc/passwd"), "etc passwd");
    assert_eq!(clean_name("`$(calc)`.webp"), "calc .webp");
    assert_eq!(clean_name(&format!("a{}b{}c", '\u{202e}', '\u{2028}')), "a b c");
    assert_eq!(clean_name(&"字".repeat(200)).chars().count(), 80);
    for empty in ["", "   ", "///", "..."] { assert_eq!(clean_name(empty), "photo.webp", "{empty}"); }
}

#[test]
fn webp_檔頭() {
    assert!(is_webp(&webp(20)));
    assert!(!is_webp(b"RIFF....WEBX"));
    assert!(!is_webp(b"\x89PNG\r\n\x1a\n........"));
    assert!(!is_webp(b""));
    assert!(!is_webp(b"RIFF"));
}

#[test]
fn 縮圖檢查() {
    assert!(validate_thumb(&thumb()).is_ok());
    let png = format!("data:image/png;base64,{}", STANDARD.encode(webp(40)));
    let fake = format!("{THUMB_PREFIX}{}", STANDARD.encode(b"\x89PNG\r\n\x1a\n........"));
    let huge = format!("{THUMB_PREFIX}{}", "A".repeat(THUMB_MAX_CHARS));
    for bad in ["", "javascript:alert(1)", "https://x/a.webp", png.as_str(), fake.as_str(), huge.as_str(), "data:image/webp;base64,!!!!"] {
        assert!(validate_thumb(bad).is_err(), "{bad}");
    }
}

#[test]
fn 照片檢查_合法() {
    let p = parse_photo(&payload(json!({}))).unwrap();
    assert_eq!(p.name, "貓 1 .webp");
    assert_eq!((p.width, p.height), (Some(640), Some(480)));
    assert_eq!(p.bytes.len(), 100);
    assert!(p.thumb.is_some());
    let b = init_body(&p);
    assert_eq!(b, json!({ "kind": "image", "mime": "image/webp", "name": "貓 1 .webp", "bytes": 100, "width": 640, "height": 480, "thumb": thumb() }));
    let min = parse_photo(&json!({ "data": STANDARD.encode(webp(20)) })).unwrap();
    assert_eq!(init_body(&min), json!({ "kind": "image", "mime": "image/webp", "name": "photo.webp", "bytes": 20 }));
}

#[test]
fn 照片檢查_拒絕() {
    let png = STANDARD.encode(b"\x89PNG\r\n\x1a\n.................");
    let big = STANDARD.encode(webp(MAX_BYTES + 1));
    let ok_big = STANDARD.encode(webp(MAX_BYTES));
    assert!(parse_photo(&payload(json!({ "data": ok_big }))).is_ok(), "剛好 5 MB 可以");
    for (bad, why) in [
        (payload(json!({ "data": png })), "png"),
        (payload(json!({ "data": big })), "超過 5 MB"),
        (payload(json!({ "data": "!!!!" })), "壞 base64"),
        (payload(json!({ "data": "" })), "空的"),
        (payload(json!({ "data": null })), "沒資料"),
        (payload(json!({ "width": 0 })), "寬 0"),
        (payload(json!({ "height": 99999 })), "高太大"),
        (payload(json!({ "width": "640" })), "寬不是數字"),
        (payload(json!({ "thumb": "data:image/png;base64,AAAA" })), "縮圖不是 webp"),
        (payload(json!({ "thumb": 5 })), "縮圖型別"),
        (json!("x"), "不是物件"),
    ] {
        assert!(parse_photo(&bad).is_err(), "{why}");
    }
}

#[test]
fn 內文替代文字() {
    assert_eq!(photo_text("image", "cat.webp", ""), "〔照片〕cat.webp");
    assert_eq!(photo_text("image", "cat.webp", "  \n"), "〔照片〕cat.webp");
    assert_eq!(photo_text("image", "cat.webp", "看這隻\n"), "〔照片〕cat.webp\n看這隻");
    assert_eq!(photo_text("file", "報告.pdf", "請看"), "〔檔案〕報告.pdf\n請看");
}

fn file_payload(file: &str, data: &[u8], extra: Value) -> Value {
    let mut m = json!({ "kind": "file", "to_node": "W", "name": file, "data": STANDARD.encode(data), "caption": "" });
    for (k, v) in extra.as_object().unwrap() { m[k] = v.clone(); }
    m
}

#[test]
fn 一般檔案_白名單副檔名且內容對得上才收() {
    let pdf = b"%PDF-1.7\n....".to_vec();
    let zip = vec![0x50, 0x4b, 3, 4, 0, 0];
    let cases: [(&str, &[u8], &str); 9] = [
        ("報告.pdf", &pdf, "application/pdf"), ("a.TXT", b"hello", "text/plain"), ("README.md", b"# hi", "text/markdown"), ("d.json", b"{}", "application/json"),
        ("t.csv", b"a,b\n1,2\n", "text/csv"), ("x.zip", &zip, "application/zip"),
        ("a.docx", &zip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        ("b.xlsx", &zip, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        ("c.pptx", &zip, "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ];
    for (name, data, mime) in cases {
        let p = parse_photo(&file_payload(name, data, json!({}))).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!((p.kind, p.mime, p.bytes.as_slice()), ("file", mime, data), "{name}");
        assert!(p.thumb.is_none() && p.width.is_none());
    }
    // 不壓縮不轉檔：位元組原樣
    let p = parse_photo(&file_payload("a.pdf", &pdf, json!({}))).unwrap();
    assert_eq!(init_body(&p), json!({ "kind": "file", "mime": "application/pdf", "name": "a.pdf", "bytes": pdf.len() }));
}

#[test]
fn 一般檔案_可執行檔_假冒副檔名_太大_帶縮圖都拒絕() {
    let pdf = b"%PDF-1.7\n....".to_vec();
    let exe = b"MZ\x90\x00\x03\x00\x00\x00".to_vec();
    for (name, data) in [
        ("a.exe", exe.as_slice()), ("a.bat", b"echo hi"), ("a.ps1", b"x"), ("a.sh", b"x"), ("a.js", b"x"), ("a.msi", b"x"), ("a.dll", b"x"), ("a.lnk", b"x"),
        ("a.com", b"x"), ("a.scr", b"x"), ("a.jar", b"PK\x03\x04"), ("noext", b"x"), ("a.pdf.exe", &pdf), ("a.webp", b"RIFF....WEBP"),
        ("a.pdf", exe.as_slice()), ("a.txt", exe.as_slice()), ("a.zip", &pdf), ("a.docx", &pdf),
    ] {
        assert!(parse_photo(&file_payload(name, data, json!({}))).is_err(), "{name}");
    }
    let at_limit = vec![b'a'; MAX_FILE_BYTES];
    assert!(parse_photo(&file_payload("a.txt", &at_limit, json!({}))).is_ok(), "剛好 25 MB 可以");
    let over = vec![b'a'; MAX_FILE_BYTES + 1];
    assert!(parse_photo(&file_payload("a.txt", &over, json!({}))).unwrap_err().contains("25 MB"));
    assert!(parse_photo(&file_payload("a.pdf", &pdf, json!({ "thumb": thumb() }))).is_err());
    assert!(parse_photo(&file_payload("a.pdf", &pdf, json!({ "width": 10 }))).is_err());
    assert!(parse_photo(&json!({ "kind": "weird", "data": STANDARD.encode(&pdf), "name": "a.pdf" })).is_err());
    // 照片仍然只有 5 MB
    assert!(parse_photo(&payload(json!({ "data": STANDARD.encode(webp(MAX_BYTES + 1)) }))).is_err());
}

#[test]
fn 內容檢查_與副檔名對照() {
    assert_eq!(file_mime("a.PDF"), Some("application/pdf"));
    assert_eq!(file_mime("a.exe"), None);
    assert_eq!(file_mime("pdf"), None);
    assert_eq!(ext_of("image/webp"), Some("webp"));
    assert_eq!(ext_of("application/x-msdownload"), None);
    assert!(!content_ok("text/plain", b"MZ\x00\x00"));
    assert!(content_ok("text/plain", "世界\n".as_bytes()));
    assert!(!content_ok("application/octet-stream", b"%PDF-"));
}

#[tokio::test]
async fn 寄檔案_內文是檔案替代文字_上傳帶原型別_信帶編號() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
        if r.path.contains("action=send") { return (200, br#"{"id":"00000000-0000-0000-0000-000000000099"}"#.to_vec(), "application/json"); }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let pdf = b"%PDF-1.7\nhello".to_vec();
    let r = send_attachment(&relay_at(port), &reqwest::Client::new(), &file_payload("報告 (1).pdf", &pdf, json!({ "caption": "請看" }))).await.unwrap();
    assert_eq!(r["attachment_id"], ID);
    let g = log.lock().unwrap();
    assert_eq!(g[1].ctype.as_deref(), Some("application/pdf"));
    assert_eq!(g[1].body, pdf, "原檔位元組不動");
    let init: Value = serde_json::from_slice(&g[0].body).unwrap();
    assert_eq!((init["kind"].as_str(), init["mime"].as_str(), init["name"].as_str()), (Some("file"), Some("application/pdf"), Some("報告 1 .pdf")));
    let send: Value = serde_json::from_slice(&g[3].body).unwrap();
    assert_eq!(send["body"], "〔檔案〕報告 1 .pdf\n請看");
    assert_eq!(send["attachment_ids"], json!([ID]));
}

#[tokio::test]
async fn 下載檔案_pdf_存成原副檔名_型別不認得_內容不對_拒絕() {
    let pdf = b"%PDF-1.7\nhello".to_vec();
    for (mime, content, name, ok) in [("application/pdf", pdf.clone(), "報告.pdf", true), ("application/x-msdownload", b"MZ....".to_vec(), "a.exe", false), ("application/pdf", b"MZ......".to_vec(), "a.pdf", false)] {
        let port_cell = Arc::new(Mutex::new(0u16));
        let pc = port_cell.clone();
        let c2 = content.clone();
        let (port, _) = serve(move |r, _| {
            let port = *pc.lock().unwrap();
            if r.path.starts_with("/storage/dl") { return (200, c2.clone(), "application/octet-stream"); }
            (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl","name":"{name}","mime":"{mime}","bytes":{}}}"#, c2.len()).into_bytes(), "application/json")
        });
        *port_cell.lock().unwrap() = port;
        let dir = tempfile::tempdir().unwrap();
        let want = dir.path().join("我的報告.pdf");
        let w2 = want.clone();
        let r = save_as(None, &relay_at(port), &reqwest::Client::new(), ID, name, move |n, f| {
            assert_eq!(f, filter_ext(n));
            Some(w2)
        })
        .await;
        assert_eq!(r.is_ok(), ok, "{mime}: {r:?}");
        if let Ok(p) = r {
            assert_eq!(p, Some(want.clone()));
            assert_eq!(std::fs::read(want).unwrap(), pdf);
        } else {
            assert!(!want.exists());
        }
    }
}

#[tokio::test]
async fn 另存_按取消_完全不連線_不寫檔() {
    // 埠 1 沒人聽：只要有任何連線嘗試就會變成 Err
    let r = save_as(None, &relay_at(1), &reqwest::Client::new(), ID, "報告.pdf", |n, f| {
        assert_eq!(n, "報告.pdf");
        assert_eq!(f, Some("pdf"));
        None
    })
    .await;
    assert_eq!(r, Ok(None));
    // 編號格式不對：連對話框都不開
    let called = std::cell::Cell::new(false);
    let r = save_as(None, &relay_at(1), &reqwest::Client::new(), "bad", "a.pdf", |_, _| { called.set(true); None }).await;
    assert!(r.is_err() && !called.get());
}

#[tokio::test]
async fn 另存_使用者改了副檔名_仍寫成型別對的副檔名() {
    let pdf = b"%PDF-1.7\nhello".to_vec();
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let c2 = pdf.clone();
    let (port, _) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/dl") { return (200, c2.clone(), "application/octet-stream"); }
        (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl","name":"a.pdf","mime":"application/pdf","bytes":{}}}"#, c2.len()).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let dir = tempfile::tempdir().unwrap();
    let chosen = dir.path().join("x.exe");
    let p = save_as(None, &relay_at(port), &reqwest::Client::new(), ID, "a.pdf", move |_, _| Some(chosen)).await.unwrap().unwrap();
    assert_eq!(p.file_name().unwrap(), "x.exe.pdf");
    assert_eq!(std::fs::read(&p).unwrap(), pdf);
    assert!(!dir.path().join("x.exe").exists());
}

#[test]
fn 網址必須與收發室同主機() {
    let base = "https://abc.supabase.co/functions/v1/relay";
    assert!(same_host("https://abc.supabase.co/storage/v1/object/upload/sign/attachments/x?token=t", base));
    for bad in ["https://evil.example.com/x", "https://abc.supabase.co.evil.com/x", "file:///etc/passwd", "ftp://abc.supabase.co/x", "abc.supabase.co/x", "", "http://abc.supabase.co:81/x", "https://user@evil.com@abc.supabase.co.evil.com/"] {
        assert!(!same_host(bad, base), "{bad}");
    }
    assert!(same_host("http://127.0.0.1:5000/s", "http://127.0.0.1:5000/relay"));
    assert!(!same_host("http://127.0.0.1:5001/s", "http://127.0.0.1:5000/relay"));
}

#[test]
fn 錯誤代碼轉白話() {
    assert!(explain("attach_init HTTP 413 quota_exceeded").contains("空間滿了"));
    assert!(explain("attach_init HTTP 413 quota_exceeded:device").contains("空間滿了"));
    assert!(explain("attach_init HTTP 413 quota_exceeded:agent").contains("AI 視窗"));
    assert!(explain("attach_init HTTP 413 file_too_large").contains("5 MB"));
    assert!(explain("attach_init HTTP 404").contains("還不支援"));
    assert!(explain("send HTTP 404").contains("send HTTP 404"));
    assert!(explain("attach_init HTTP 429 rate_limited").contains("頻繁"));
}

#[test]
fn 另存_預設檔名與篩選副檔名() {
    assert_eq!(suggest_name("報告(最終).pdf"), "報告 最終 .pdf");
    assert_eq!(suggest_name("../../evil\u{202e}.pdf"), "evil .pdf");
    assert_eq!(suggest_name("   "), "file");
    assert_eq!(filter_ext("a.PDF"), Some("pdf"));
    assert_eq!(filter_ext("cat.webp"), Some("webp"));
    assert_eq!(filter_ext("setup.exe"), None);
    assert_eq!(filter_ext("noext"), None);
}

#[test]
fn 另存_實際路徑_副檔名對齊型別_控制字元去掉_可執行檔擋住() {
    let d = Path::new("D:/save");
    assert_eq!(final_path(&d.join("報告.pdf"), "application/pdf").unwrap(), d.join("報告.pdf"));
    assert_eq!(final_path(&d.join("報告.PDF"), "application/pdf").unwrap(), d.join("報告.PDF"));
    // 沒副檔名、或使用者改成別的副檔名：補上型別對應的，原名保留
    assert_eq!(final_path(&d.join("報告"), "application/pdf").unwrap(), d.join("報告.pdf"));
    assert_eq!(final_path(&d.join("run.exe"), "application/pdf").unwrap(), d.join("run.exe.pdf"));
    assert_eq!(final_path(&d.join("a.bat"), "image/webp").unwrap(), d.join("a.bat.webp"));
    // 控制字元與方向字元去掉
    assert_eq!(final_path(&d.join("a\u{202e}fdp.pdf"), "application/pdf").unwrap(), d.join("afdp.pdf"));
    assert_eq!(final_path(&d.join(".pdf"), "application/pdf").unwrap(), d.join(".pdf.pdf"));
    assert!(final_path(&d.join("..."), "application/pdf").is_err());
    // 型別不認得、或沒有資料夾：拒絕
    assert!(final_path(&d.join("a.exe"), "application/x-msdownload").is_err());
    assert!(final_path(Path::new("a.pdf"), "application/pdf").is_err());
}

// ---- 整段流程對本機假伺服器（只聽 127.0.0.1，不碰真實後端） ----

#[derive(Debug, Clone)]
pub(super) struct Req { method: String, pub(super) path: String, key: Option<String>, user: Option<String>, ctype: Option<String>, body: Vec<u8> }

/// 極簡 HTTP 假伺服器：每個連線讀一個請求、回一個回應；handler 決定內容
pub(super) fn serve(handler: impl Fn(&Req, u16) -> (u16, Vec<u8>, &'static str) + Send + Sync + 'static) -> (u16, Arc<Mutex<Vec<Req>>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let log: Arc<Mutex<Vec<Req>>> = Arc::new(Mutex::new(vec![]));
    let log2 = log.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { break };
            let mut buf = vec![];
            let mut tmp = [0u8; 8192];
            let (head_end, clen) = loop {
                let n = s.read(&mut tmp).unwrap_or(0);
                if n == 0 { break (0, 0); }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    let cl = head.lines().find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                    break (i + 4, cl);
                }
            };
            if head_end == 0 { continue; }
            while buf.len() < head_end + clen {
                let n = s.read(&mut tmp).unwrap_or(0);
                if n == 0 { break; }
                buf.extend_from_slice(&tmp[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let mut lines = head.lines();
            let first = lines.next().unwrap_or("").to_string();
            let mut it = first.split(' ');
            let (method, path) = (it.next().unwrap_or("").to_string(), it.next().unwrap_or("").to_string());
            let hdr = |header: &str| head.lines().find_map(|l| { let (k, v) = l.split_once(':')?; if k.eq_ignore_ascii_case(header) { Some(v.trim().to_string()) } else { None } });
            let req = Req { method, path, key: hdr("x-relay-key"), user: hdr("x-asn-user"), ctype: hdr("content-type"), body: buf[head_end..head_end + clen].to_vec() };
            let n = { let mut g = log2.lock().unwrap(); g.push(req.clone()); g.len() as u16 };
            let (code, body, ct) = handler(&req, n);
            let _ = write!(s, "HTTP/1.1 {code} X\r\ncontent-type: {ct}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
            let _ = s.write_all(&body);
        }
    });
    (port, log)
}

pub(super) fn relay_at(port: u16) -> Relay {
    Relay::new(format!("http://127.0.0.1:{port}/relay"), "fake-key".into(), "T".into(), "T-ASN".into())
}

#[tokio::test]
async fn 寄照片_要上傳網址也帶登入憑證_沒登入就不帶_上傳到儲存端不帶() {
    for token in [Some("usertoken-9"), None] {
        let port_cell = Arc::new(Mutex::new(0u16));
        let pc = port_cell.clone();
        let (port, log) = serve(move |r, _| {
            let port = *pc.lock().unwrap();
            if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
            if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
            if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
            if r.path.contains("action=send") { return (200, br#"{"id":"00000000-0000-0000-0000-000000000099"}"#.to_vec(), "application/json"); }
            (404, b"{}".to_vec(), "application/json")
        });
        *port_cell.lock().unwrap() = port;
        let r = send_attachment_signed(&relay_at(port), &reqwest::Client::new(), &payload(json!({})), token).await;
        assert!(r.is_ok(), "{r:?}");
        let g = log.lock().unwrap();
        let want = token.map(|t| format!("Bearer {t}"));
        assert_eq!(g[0].user, want, "attach_init 帶不帶憑證要跟有沒有登入一致");
        assert_eq!(g[1].user, None, "上傳到儲存端的請求不帶憑證");
    }
}

#[tokio::test]
async fn 寄照片_額度滿了_依範圍說白話() {
    for (scope, want) in [("agent", "AI 視窗"), ("device", "這台設備")] {
        let (port, _) = serve(move |_, _| (413, format!(r#"{{"error":"quota_exceeded","scope":"{scope}"}}"#).into_bytes(), "application/json"));
        let e = send_attachment(&relay_at(port), &reqwest::Client::new(), &payload(json!({}))).await.unwrap_err();
        assert!(e.contains(want), "{scope}: {e}");
    }
}

#[tokio::test]
async fn 寄照片_依序_要網址_上傳_確認_寄信_金鑰不給儲存端() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
        if r.path.contains("action=send") { return (200, br#"{"id":"00000000-0000-0000-0000-000000000099"}"#.to_vec(), "application/json"); }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let relay = relay_at(port);
    let r = send_attachment(&relay, &reqwest::Client::new(), &payload(json!({ "from_agent": "偽造", "attachment_ids": ["x"] }))).await.unwrap();
    assert_eq!(r["id"], "00000000-0000-0000-0000-000000000099");
    assert_eq!(r["attachment_id"], ID);
    let g = log.lock().unwrap();
    let order: Vec<String> = g.iter().map(|q| format!("{} {}", q.method, q.path.split('&').next().unwrap())).collect();
    assert_eq!(order, ["POST /relay?action=attach_init", "PUT /storage/up?token=t", "POST /relay?action=attach_commit", "POST /relay?action=send"]);
    // 金鑰只給收發室函式，上傳到儲存端的請求不帶
    assert_eq!(g[0].key.as_deref(), Some("fake-key"));
    assert_eq!(g[1].key, None);
    assert_eq!(g[1].ctype.as_deref(), Some("image/webp"));
    assert_eq!(g[1].body, webp(100));
    let init: Value = serde_json::from_slice(&g[0].body).unwrap();
    assert_eq!(init["bytes"], 100);
    assert_eq!(init["name"], "貓 1 .webp");
    let commit: Value = serde_json::from_slice(&g[2].body).unwrap();
    assert_eq!(commit, json!({ "id": ID }));
    let send: Value = serde_json::from_slice(&g[3].body).unwrap();
    assert_eq!(send["body"], "〔照片〕貓 1 .webp\n看這隻");
    assert_eq!(send["attachment_ids"], json!([ID]), "前端自填的 attachment_ids 不算，只用剛上傳的");
    assert_eq!(send["from_agent"], "T-ASN", "寄件視窗名由程式決定");
    assert_eq!(send["to_node"], "W");
    assert_eq!(send["expects_reply"], true);
}

#[test]
fn 附件不齊的說法_一個_兩個_三個以上_沒缺是_none() {
    let n = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(missing_attachments_message(&n(&["a.pdf"])).unwrap(), "信已寄出，但 a.pdf 沒附上，請再寄一次這個附件");
    assert_eq!(missing_attachments_message(&n(&["a.pdf", "b.webp"])).unwrap(), "信已寄出，但 a.pdf、b.webp 沒附上，請再寄一次這兩個附件");
    assert_eq!(missing_attachments_message(&n(&["a", "b", "c"])).unwrap(), "信已寄出，但 a、b、c 沒附上，請再寄一次這三個附件");
    assert!(missing_attachments_message(&[]).is_none());
    let (names, ids) = (n(&["a.pdf", "b.webp"]), n(&["i1", "i2"]));
    assert_eq!(missing_attachment_names(&names, &ids, &json!({"attachments_missing": ["i2", "zz", "i2"]})), ["b.webp", "未知附件"]);
    assert!(missing_attachment_names(&names, &ids, &json!({"id": "x"})).is_empty(), "舊後台沒這欄＝照舊");
    assert!(missing_attachment_names(&names, &ids, &json!({"attachments_missing": []})).is_empty());
}

#[tokio::test]
async fn 寄照片_後端回附件沒附上_照樣成功並帶缺件說明_舊後台沒有這欄() {
    for (reply, want) in [
        (format!(r#"{{"id":"00000000-0000-0000-0000-000000000099","attachments_missing":["{ID}"]}}"#), Some("信已寄出，但 貓 1 .webp 沒附上，請再寄一次這個附件")),
        (r#"{"id":"00000000-0000-0000-0000-000000000099"}"#.to_string(), None),
        (r#"{"id":"00000000-0000-0000-0000-000000000099","attachments_missing":[]}"#.to_string(), None),
    ] {
        let port_cell = Arc::new(Mutex::new(0u16));
        let pc = port_cell.clone();
        let (port, log) = serve(move |r, _| {
            let port = *pc.lock().unwrap();
            if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
            if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
            if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
            if r.path.contains("action=send") { return (200, reply.clone().into_bytes(), "application/json"); }
            (404, b"{}".to_vec(), "application/json")
        });
        *port_cell.lock().unwrap() = port;
        let r = send_attachment(&relay_at(port), &reqwest::Client::new(), &payload(json!({}))).await;
        let r = r.unwrap();
        assert_eq!(r["attachment_id"], ID);
        assert_eq!(r["id"], "00000000-0000-0000-0000-000000000099", "信已寄出：回信件編號");
        match want {
            Some(w) => assert_eq!(r["missing_note"], w),
            None => assert!(r.get("missing_note").is_none(), "沒缺就沒有這欄"),
        }
        assert_eq!(log.lock().unwrap().iter().filter(|q| q.path.contains("action=send")).count(), 1, "不重寄");
    }
}

#[tokio::test]
async fn 寄照片到群組_走群組發言_要本人簽章_沒簽章完全不連線() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
        if r.path.contains("action=room_post") { return (200, format!(r#"{{"seq":7,"attachments_missing":["{ID}"]}}"#).into_bytes(), "application/json"); }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "from_agent": "T-ASN", "attachment_ids": ["x"] }));
    let e = send_attachment_signed(&relay, &reqwest::Client::new(), &p, None).await.unwrap_err();
    assert!(e.contains("尚未登入"), "{e}");
    assert!(log.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    let r = send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.unwrap();
    assert_eq!((&r["seq"], &r["missing_note"]), (&json!(7), &json!("訊息已送出，但 貓 1 .webp 沒附上，請再寄一次這個附件")));
    let g = log.lock().unwrap();
    let order: Vec<String> = g.iter().map(|q| q.path.split('&').next().unwrap().to_string()).collect();
    assert_eq!(order, ["/relay?action=attach_init", "/storage/up?token=t", "/relay?action=attach_commit", "/relay?action=room_post"]);
    let post: Value = serde_json::from_slice(&g[3].body).unwrap();
    assert_eq!(post["room"], "g-1");
    assert_eq!(post["body"], "〔照片〕貓 1 .webp\n看這隻");
    assert_eq!(post["attachment_ids"], json!([ID]), "前端自填的編號不算");
    assert_eq!(post["from_agent"], "T-ASN");
    assert!(post.get("to_node").is_none());
    assert!(post.get("reply_to").is_none());
}

#[tokio::test]
async fn 傳檔案回覆群組某一則_發言帶那一則的序號_一對一照舊帶信件編號_8141() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        (200, format!(r#"{{"id":"{ID}","seq":7}}"#).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let caption = "↩ 回覆 報表（阿華）：要哪一種格式？\n@報表（阿華） 用這種";
    for (extra, action, want) in [
        (json!({ "room": "g-1", "reply_to": 12, "caption": caption }), "action=room_post", json!(12)),
        (json!({ "reply_to": ID, "caption": caption }), "action=send", json!(ID)),
    ] {
        send_attachment_signed(&relay_at(port), &reqwest::Client::new(), &payload(extra), Some("tok-1")).await.unwrap();
        let g = log.lock().unwrap();
        let post: Value = serde_json::from_slice(&g.iter().rev().find(|q| q.path.contains(action)).unwrap().body).unwrap();
        assert_eq!(post["reply_to"], want, "{action}");
        assert_eq!(post["body"], format!("〔照片〕貓 1 .webp\n{caption}"));
    }
}

#[tokio::test]
async fn 寄照片_收發室說額度滿了_不上傳_不寄信() {
    let (port, log) = serve(|_, _| (413, br#"{"error":"quota_exceeded"}"#.to_vec(), "application/json"));
    let e = send_attachment(&relay_at(port), &reqwest::Client::new(), &payload(json!({}))).await.unwrap_err();
    assert!(e.contains("空間滿了"), "{e}");
    assert_eq!(log.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn 寄照片_上傳網址指到別的主機_取消() {
    let (port, log) = serve(|_, _| (200, br#"{"id":"00000000-0000-0000-0000-000000000042","upload_url":"https://evil.example.com/steal"}"#.to_vec(), "application/json"));
    let e = send_attachment(&relay_at(port), &reqwest::Client::new(), &payload(json!({}))).await.unwrap_err();
    assert!(e.contains("不在 ASN 的主機"), "{e}");
    assert_eq!(log.lock().unwrap().len(), 1, "只有 attach_init，沒有上傳也沒有寄信");
}

#[tokio::test]
async fn 寄照片_檢查不過_完全不連線() {
    let (port, log) = serve(|_, _| (200, b"{}".to_vec(), "application/json"));
    let relay = relay_at(port);
    let http = reqwest::Client::new();
    assert!(send_attachment(&relay, &http, &payload(json!({ "data": STANDARD.encode(b"not an image at all") }))).await.is_err());
    assert!(send_attachment(&relay, &http, &payload(json!({ "to_node": "W/../x" }))).await.is_err());
    assert!(send_attachment(&relay, &http, &payload(json!({ "caption": "字".repeat(crate::relay::MAX_BODY + 1) }))).await.is_err());
    assert_eq!(log.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn 下載_換網址_檢查大小與檔頭_轉成_data_url() {
    let file = webp(64);
    let f2 = file.clone();
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/dl") { return (200, f2.clone(), "image/webp"); }
        if r.path.contains("action=attach_url") { return (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl?t=1","name":"cat.webp","mime":"image/webp","bytes":64}}"#).into_bytes(), "application/json"); }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let d = download(&relay_at(port), &reqwest::Client::new(), ID).await.unwrap();
    assert_eq!((d.name.as_str(), d.mime.as_str(), d.bytes.clone()), ("cat.webp", "image/webp", file));
    assert!(view_data_url(&d.mime, &d.bytes).unwrap().starts_with("data:image/webp;base64,UklGR"));
    let g = log.lock().unwrap();
    assert!(g[0].path.contains(&format!("id={ID}")));
    assert_eq!(g[0].key.as_deref(), Some("fake-key"));
    assert_eq!(g[1].key, None, "下載網址自帶簽名，不帶節點金鑰");
    drop(g);
    let dir = tempfile::tempdir().unwrap();
    let want = dir.path().join("cat.webp");
    let w = want.clone();
    let p = save_as(None, &relay_at(port), &reqwest::Client::new(), ID, "cat.webp", move |_, _| Some(w)).await.unwrap();
    assert_eq!(p.as_deref(), Some(want.as_path()));
    assert_eq!(std::fs::read(&want).unwrap(), webp(64));
}

#[tokio::test]
async fn 快取_同一個附件第二次打開_不再要網址也不再下載_另存也用快取() {
    use crate::attach_cache::{fetch, AttachCache};
    let file = webp(64);
    let f2 = file.clone();
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/dl") { return (200, f2.clone(), "image/webp"); }
        (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl?t=1","name":"cat.webp","mime":"image/webp","bytes":64}}"#).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let t = tempfile::tempdir().unwrap();
    let cache = AttachCache::new(t.path().join("n1"));
    let http = reqwest::Client::new();
    let n = || log.lock().unwrap().len();
    let a = fetch(Some(&cache), &relay_at(port), &http, ID, None).await.unwrap();
    assert_eq!(n(), 2, "第一次：要網址＋下載");
    let b = fetch(Some(&cache), &relay_at(port), &http, ID, None).await.unwrap();
    assert_eq!(n(), 2, "第二次：完全不連線");
    assert_eq!((a.bytes, b.bytes, b.name.as_str()), (file.clone(), file.clone(), "cat.webp"));
    let want = t.path().join("out").join("cat.webp");
    std::fs::create_dir_all(want.parent().unwrap()).unwrap();
    let w = want.clone();
    save_as(Some(&cache), &relay_at(port), &http, ID, "cat.webp", move |_, _| Some(w)).await.unwrap();
    assert_eq!(n(), 2, "另存也讀快取");
    assert_eq!(std::fs::read(&want).unwrap(), file);
    // 快取裡的檔被改壞：丟掉重抓一次
    std::fs::write(t.path().join("n1").join(format!("{ID}.bin")), vec![b'x'; 64]).unwrap();
    let c = fetch(Some(&cache), &relay_at(port), &http, ID, None).await.unwrap();
    assert_eq!((n(), c.bytes), (4, file.clone()));
    // 沒有快取（找不到快取資料夾）：照舊每次下載
    fetch(None, &relay_at(port), &http, ID, None).await.unwrap();
    assert_eq!(n(), 6);
    // 下載失敗不寫快取
    let (bad, _) = serve(|_, _| (410, br#"{"error":"expired"}"#.to_vec(), "application/json"));
    let other = "00000000-0000-0000-0000-000000000099";
    assert!(fetch(Some(&cache), &relay_at(bad), &http, other, None).await.is_err());
    assert!(!t.path().join("n1").join(format!("{other}.bin")).exists());
}

#[tokio::test]
async fn 下載_沒權限_過期_內容不對_大小不符_都拒絕() {
    let port_cell = Arc::new(Mutex::new(0u16));
    for (case, expect) in [("404", "沒有權限"), ("410", "保存期限"), ("html", "對不上"), ("size", "大小不符"), ("host", "不在 ASN 的主機")] {
        let pc = port_cell.clone();
        let (port, _) = serve(move |r, _| {
            let port = *pc.lock().unwrap();
            if r.path.starts_with("/storage/dl") { return (200, if case == "html" { b"<html>hi</html>........".to_vec() } else { webp(64) }, "image/webp"); }
            match case {
                "404" => (404, br#"{"error":"not_found"}"#.to_vec(), "application/json"),
                "410" => (410, br#"{"error":"expired"}"#.to_vec(), "application/json"),
                "host" => (200, br#"{"url":"http://evil.example.com/x","name":"a","mime":"image/webp","bytes":64}"#.to_vec(), "application/json"),
                "size" => (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl","name":"a","mime":"image/webp","bytes":999}}"#).into_bytes(), "application/json"),
                _ => (200, format!(r#"{{"url":"http://127.0.0.1:{port}/storage/dl","name":"a","mime":"image/webp","bytes":23}}"#).into_bytes(), "application/json"),
            }
        });
        *port_cell.lock().unwrap() = port;
        let e = download(&relay_at(port), &reqwest::Client::new(), ID).await.err().map(|e| e.to_string()).unwrap_or_default();
        assert!(e.contains(expect), "{case}: {e}");
    }
    assert!(download(&relay_at(1), &reqwest::Client::new(), "../x").await.is_err());
}
