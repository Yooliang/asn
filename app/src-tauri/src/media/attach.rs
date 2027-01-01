//! 傳照片：格式與大小在 Rust 端檢查（金鑰也只在這裡），通過才向收發室要上傳網址、上傳、確認、寄信。
//! 規則與 ui/lib/photo/photo.mjs、supabase/functions/_shared/attachments.ts 一致：只收 webp（檔頭 RIFF….WEBP）、≤ 5 MB，
//! 縮圖是 `data:image/webp;base64,…` ≤ 12000 字，檔名清掉控制字元與括號。設計見 docs/ATTACHMENTS.md。
use crate::relay::{encode_component, Relay};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const MAX_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_FILE_BYTES: usize = 25 * 1024 * 1024;
pub const THUMB_MAX_CHARS: usize = 12_000;
pub const NAME_MAX: usize = 80;
pub const DIM_MAX: u64 = 20_000;
const THUMB_PREFIX: &str = "data:image/webp;base64,";
/// 內文最前面給舊版用戶端看的替代文字（新版用戶端有結構化的附件，不重複顯示）
pub const PHOTO_LABEL: &str = "〔照片〕";
pub const FILE_LABEL: &str = "〔檔案〕";

/// 一般檔案的白名單：副檔名 → 型別（同 supabase/functions/_shared/attachments.ts 的 FILE_TYPES）。可執行檔、腳本、安裝檔一律不在裡面。
pub const FILE_TYPES: [(&str, &str); 9] = [
    ("pdf", "application/pdf"),
    ("txt", "text/plain"),
    ("md", "text/markdown"),
    ("json", "application/json"),
    ("csv", "text/csv"),
    ("zip", "application/zip"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
];

/// 檔名的副檔名在白名單內才回型別
pub fn file_mime(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    FILE_TYPES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

/// 型別 → 副檔名（含照片）；不認得回 None
pub fn ext_of(mime: &str) -> Option<&'static str> {
    if mime == "image/webp" { return Some("webp"); }
    FILE_TYPES.iter().find(|(_, m)| *m == mime).map(|(e, _)| *e)
}

fn text_ok(b: &[u8]) -> bool {
    let head = &b[..b.len().min(8192)];
    match head {
        [0xFF, 0xFE, ..] | [0xFE, 0xFF, ..] => b.len() % 2 == 0 && !head.chunks_exact(2).any(|c| c == [0, 0]),
        _ => !head.contains(&0),
    }
}

pub fn content_ok(mime: &str, b: &[u8]) -> bool {
    match mime {
        "image/webp" => is_webp(b),
        "application/pdf" => b.starts_with(b"%PDF-"),
        "text/plain" | "text/markdown" | "application/json" | "text/csv" => text_ok(b),
        m if ext_of(m).is_some() => b.len() >= 4 && b[0] == 0x50 && b[1] == 0x4b && (b[2] == 3 || b[2] == 5),
        _ => false,
    }
}

pub fn mismatch_text(mime: &str, b: &[u8]) -> &'static str {
    let text = matches!(mime, "text/plain" | "text/markdown" | "application/json" | "text/csv");
    if b.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) && mime.contains(".openxmlformats-") {
        "這個檔案有加密碼，或其實是舊版的 Word、Excel，傳不了。請拿掉密碼另存一份，或先壓縮成 zip 再傳"
    } else if text && (b.starts_with(&[0xff, 0xfe]) || b.starts_with(&[0xfe, 0xff])) {
        "這個檔案存成 Unicode（UTF-16），傳不了。請另存成 UTF-8，或先壓縮成 zip 再傳"
    } else {
        "檔案內容跟副檔名對不上，已取消"
    }
}

pub fn limit_of(mime: &str) -> usize {
    if mime == "image/webp" { MAX_BYTES } else { MAX_FILE_BYTES }
}

/// 檔名來自使用者的檔案系統或寄件人，視為外部資料：控制字元、括號、引號、路徑與 shell 符號都換成空白
#[cfg(test)]
pub fn clean_name(s: &str) -> String {
    clean_name_or(s, "photo.webp")
}

pub fn clean_name_or(s: &str, fallback: &str) -> String {
    const BAD: &str = "〔〕［］【】「」『』()（）[]{}<>《》`'\"“”‘’\\/|:*?;&$%!#^~=,";
    let spaced: String = s
        .chars()
        .map(|c| {
            let u = c as u32;
            let ctrl = c.is_control() || matches!(u, 0x2028 | 0x2029 | 0x200b..=0x200f | 0x202a..=0x202e | 0x2066..=0x2069);
            if ctrl || BAD.contains(c) { ' ' } else { c }
        })
        .collect();
    let joined = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = joined.trim_start_matches(|c: char| c == '.' || c.is_whitespace());
    let cut: String = trimmed.chars().take(NAME_MAX).collect();
    let cut = cut.trim().to_string();
    if cut.is_empty() { fallback.to_string() } else { cut }
}

/// webp 檔頭：RIFF 四個位元組、長度、WEBP
pub fn is_webp(b: &[u8]) -> bool {
    b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP"
}

pub fn validate_thumb(s: &str) -> Result<(), String> {
    let rest = s.strip_prefix(THUMB_PREFIX).ok_or("縮圖只接受 webp")?;
    if s.len() > THUMB_MAX_CHARS {
        return Err("縮圖太大了".into());
    }
    let bytes = STANDARD.decode(rest).map_err(|_| "縮圖的內容不是有效的圖片資料")?;
    if !is_webp(&bytes) {
        return Err("縮圖內容跟格式對不上".into());
    }
    Ok(())
}

/// 前端交來的要傳的東西：照片（kind=image，已壓縮、已轉 webp）或一般檔案（kind=file，原檔不動）
#[derive(Debug, PartialEq)]
pub struct Photo {
    /// "image" 或 "file"
    pub kind: &'static str,
    pub mime: &'static str,
    pub name: String,
    pub bytes: Vec<u8>,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub thumb: Option<String>,
}

fn dim(v: Option<&Value>, label: &str) -> Result<Option<u64>, String> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(x) => match x.as_u64() {
            Some(n) if (1..=DIM_MAX).contains(&n) => Ok(Some(n)),
            _ => Err(format!("照片的{label}不合理")),
        },
    }
}

/// payload：{kind（image｜file，預設 image）, name, data（base64）, width, height, thumb（選填，僅照片）}。
/// 照片必須是 webp；檔案的副檔名必須在白名單、內容要跟型別對得上，上限 25 MB。不合格回給人看的中文原因，不碰網路。
pub fn parse_photo(payload: &Value) -> Result<Photo, String> {
    let o = payload.as_object().ok_or("內容格式不對")?;
    let kind = match o.get("kind").and_then(Value::as_str).unwrap_or("image") {
        "image" => "image",
        "file" => "file",
        _ => return Err("不認得的附件種類".into()),
    };
    let is_file = kind == "file";
    let max = if is_file { MAX_FILE_BYTES } else { MAX_BYTES };
    let too_big = if is_file { "檔案太大了（上限 25 MB）" } else { "照片太大了（壓縮後上限 5 MB）" };
    let data = o.get("data").and_then(Value::as_str).ok_or("沒有資料")?;
    // 先用長度擋，免得白白解碼一個超大的字串
    if data.len() > max / 3 * 4 + 8 {
        return Err(too_big.into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "內容不是有效的資料")?;
    if bytes.is_empty() {
        return Err("內容是空的".into());
    }
    if bytes.len() > max {
        return Err(too_big.into());
    }
    let name = clean_name_or(o.get("name").and_then(Value::as_str).unwrap_or(""), if is_file { "file" } else { "photo.webp" });
    let mime = if is_file {
        let m = file_mime(&name).ok_or("這種檔案不能傳（可傳：pdf、txt、md、json、csv、zip、docx、xlsx、pptx）")?;
        if !content_ok(m, &bytes) {
            return Err(mismatch_text(m, &bytes).into());
        }
        m
    } else {
        if !is_webp(&bytes) {
            return Err("照片內容不是 webp，請重新選圖".into());
        }
        "image/webp"
    };
    if is_file && (o.get("thumb").map_or(false, |v| !v.is_null()) || o.get("width").map_or(false, |v| !v.is_null()) || o.get("height").map_or(false, |v| !v.is_null())) {
        return Err("檔案不帶縮圖與尺寸".into());
    }
    let thumb = match o.get("thumb") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let t = v.as_str().ok_or("縮圖格式不對")?;
            validate_thumb(t)?;
            Some(t.to_string())
        }
    };
    Ok(Photo {
        kind,
        mime,
        name,
        bytes,
        width: dim(o.get("width"), "寬度")?,
        height: dim(o.get("height"), "高度")?,
        thumb,
    })
}

/// 向收發室要上傳網址的內容（attach_init）
pub fn init_body(p: &Photo) -> Value {
    let mut m = Map::new();
    m.insert("kind".into(), json!(p.kind));
    m.insert("mime".into(), json!(p.mime));
    m.insert("name".into(), json!(p.name));
    m.insert("bytes".into(), json!(p.bytes.len()));
    if let Some(w) = p.width { m.insert("width".into(), json!(w)); }
    if let Some(h) = p.height { m.insert("height".into(), json!(h)); }
    if let Some(t) = &p.thumb { m.insert("thumb".into(), json!(t)); }
    Value::Object(m)
}

/// 信的內文：第一行是替代文字「〔照片〕檔名」（舊版用戶端看得到），有說明文字接在後面
pub fn photo_text(kind: &str, name: &str, caption: &str) -> String {
    let label = if kind == "file" { FILE_LABEL } else { PHOTO_LABEL };
    let cap = caption.trim_end();
    if cap.is_empty() { format!("{label}{name}") } else { format!("{label}{name}\n{cap}") }
}

pub fn same_host(url: &str, base: &str) -> bool {
    match (reqwest::Url::parse(url), reqwest::Url::parse(base)) {
        (Ok(u), Ok(b)) => {
            let (uh, bh) = (u.host_str().unwrap_or(""), b.host_str().unwrap_or(""));
            let same = !uh.is_empty() && uh == bh;
            let official = { let hosts = crate::identity::official_hosts(); hosts.iter().any(|h| h == uh) && hosts.iter().any(|h| h == bh) && u.scheme() == "https" && b.scheme() == "https" };
            matches!(u.scheme(), "http" | "https") && (same || official) && u.port_or_known_default() == b.port_or_known_default()
        }
        _ => false,
    }
}

/// 寄出後附件不齊（#1205）：後端在 send 回 { id, attachments_missing: [附件編號…] }＝信已寄出，但這幾個附件沒附上。
/// 用上傳時的順序（names[i] 對 ids[i]）把缺的編號對回檔名；對不上的給「未知附件」。舊後台沒有這欄、或是空的＝空陣列（照舊，不提示）。
pub fn missing_attachment_names(names: &[String], ids: &[String], reply: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for m in reply.get("attachments_missing").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        let name = ids.iter().position(|i| i == m).and_then(|k| names.get(k)).cloned().unwrap_or_else(|| "未知附件".to_string());
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

/// 給人看的一句話（信已寄出，不要重寄整封信）；沒缺回 None。
pub fn missing_attachments_message(names: &[String]) -> Option<String> {
    let which = match names.len() {
        0 => return None,
        1 => "這個附件".to_string(),
        2 => "這兩個附件".to_string(),
        3 => "這三個附件".to_string(),
        4 => "這四個附件".to_string(),
        n => format!("這 {n} 個附件"),
    };
    Some(format!("信已寄出，但 {} 沒附上，請再寄一次{which}", names.join("、")))
}

pub fn room_missing_message(names: &[String]) -> Option<String> {
    missing_attachments_message(names).map(|m| m.replacen("信已寄出", "訊息已送出", 1))
}

pub fn is_uuid(s: &str) -> bool {
    let p: Vec<&str> = s.split('-').collect();
    p.len() == 5 && [8, 4, 4, 4, 12].iter().zip(&p).all(|(n, x)| x.len() == *n && x.chars().all(|c| c.is_ascii_hexdigit()))
}

/// 寄照片：檢查 → attach_init → PUT 上傳 → attach_commit → send（帶 attachment_ids）。
/// payload 另需 to_node／to_agent／reply_to／caption（說明文字）；寄件視窗名一律由 Relay 決定。
pub async fn send_attachment(relay: &Relay, http: &reqwest::Client, payload: &Value) -> Result<Value, String> {
    send_attachment_signed(relay, http, payload, None).await
}

pub async fn send_attachment_signed(relay: &Relay, http: &reqwest::Client, payload: &Value, token: Option<&str>) -> Result<Value, String> {
    send_attachment_fresh(relay, http, payload, || std::future::ready(token.map(String::from))).await
}

pub const LAPSED_AFTER_UPLOAD: &str = "登入過期了，這則沒有送出。請重新登入後再按一次重送，已經傳好的檔案不用重傳";

fn pair_closed(e: &str) -> bool {
    ["room_post HTTP 403", "room_post HTTP 404", "room_post HTTP 400 bad_attachment"].iter().any(|s| e.starts_with(s))
}

fn lapsed(e: &str) -> bool {
    e.contains("HTTP 401") && !crate::relay::is_tenant_inactive(e)
}

pub async fn send_attachment_fresh<F, Fut>(relay: &Relay, http: &reqwest::Client, payload: &Value, token_now: F) -> Result<Value, String>
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = Option<String>>,
{
    let first = token_now().await;
    let token = first.as_deref();
    let photo = parse_photo(payload)?;
    let caption = payload.get("caption").and_then(Value::as_str).unwrap_or("");
    let text = photo_text(photo.kind, &photo.name, caption);
    let room = payload.get("room").and_then(Value::as_str).filter(|r| !r.is_empty()).map(String::from);
    let pair = room.as_deref().is_some_and(crate::relay::valid_pair_room);
    let signed = token.map_or(false, |t| !t.is_empty());
    let mut body = if room.is_some() {
        if !signed {
            return Err(crate::err_code::signed_out("無法在群組傳照片或檔案"));
        }
        let mut rp = json!({ "room": room, "body": text });
        if let Some(g) = payload.get("from_agent") {
            rp["from_agent"] = g.clone();
        }
        if let Some(n) = payload.get("reply_to") {
            rp["reply_to"] = n.clone();
        }
        if pair {
            rp["expects_reply"] = json!(true);
            crate::relay::build_pair_body("room_post", &rp, &relay.window_name())?
        } else {
            crate::relay::build_room_post_body(&rp)?
        }
    } else {
        let mut send = payload.as_object().cloned().unwrap_or_default();
        send.insert("body".into(), json!(text));
        send.insert("expects_reply".into(), json!(true));
        crate::relay::build_send_body(&Value::Object(send), &relay.window_name())?
    };

    let cid = payload.get("client_id").and_then(Value::as_str).filter(|c| is_uuid(c));
    let key = cid.map(|c| format!("{}\n{c}", relay.node));
    let id = match key.as_deref().and_then(uploaded_of) {
        Some(id) => id,
        None => upload_one(relay, http, init_body(&photo), photo.mime, &photo.bytes, token).await.map_err(|f| f.text(explain, "照片上傳"))?,
    };
    if let Some(k) = &key {
        keep_upload(k, &id);
    }
    if let Value::Object(m) = &mut body {
        m.insert("attachment_ids".into(), json!([id]));
        if let Some(c) = cid {
            m.insert("client_id".into(), json!(c));
        }
    }
    let fresh = if signed { token_now().await.filter(|t| !t.is_empty()).or(first.clone()) } else { None };
    let token = fresh.as_deref();
    let sent = if room.is_some() {
        relay.signed_optional("room_post", Some(body), token).await
    } else {
        let body = if signed { body } else { crate::relay::without_person(body) };
        relay.signed_optional("send", Some(body), token).await
    };
    if let Some(k) = &key {
        if !sent.as_ref().is_err_and(|e| crate::relay::is_transient_api_err(e) || crate::relay::is_tenant_inactive(e) || lapsed(e) || (pair && pair_closed(e))) {
            forget_upload(k);
        }
    }
    let sent = sent.map_err(|e| if room.is_some() && lapsed(&e) { LAPSED_AFTER_UPLOAD.to_string() } else { explain(&e) })?;
    if room.is_some() {
        let mut out = room_sent(&sent, &id, &photo);
        if pair {
            out["id"] = json!(sent.get("id"));
            out["duplicate"] = json!(sent.get("duplicate").and_then(Value::as_bool) == Some(true));
        }
        if let Some(msg) = room_missing_message(&missing_attachment_names(&[photo.name.clone()], &[id.clone()], &sent)) {
            out["missing_note"] = json!(msg);
        }
        return Ok(out);
    }
    let mut out = json!({ "id": sent.get("id"), "attachment_id": id, "name": photo.name, "bytes": photo.bytes.len() });
    if let Some(msg) = missing_attachments_message(&missing_attachment_names(&[photo.name.clone()], &[id.clone()], &sent)) {
        out["missing_note"] = json!(msg);
    }
    Ok(out)
}

fn room_sent(sent: &Value, id: &str, photo: &Photo) -> Value {
    let mut out = json!({ "seq": sent.get("seq"), "attachment_id": id, "name": photo.name, "bytes": photo.bytes.len() });
    for key in ["unmatched", "over_limit", "out_of_cards"] {
        if let Some(names) = sent.get(key) {
            out[key] = names.clone();
        }
    }
    out
}

pub fn explain(e: &str) -> String {
    let pick = |code: &str, msg: &str| if e.contains(code) { Some(msg.to_string()) } else { None };
    pick("quota_exceeded:agent", "AI 視窗傳的附件已經佔滿它的空間（保存 30 天後自動清掉），先等舊的過期或請它少傳一些")
        .or_else(|| pick("quota_exceeded", "這台設備的附件空間滿了（保存 30 天後自動清掉），晚點再傳"))
        .or_else(|| pick("file_too_large", "檔案太大了（照片上限 5 MB、檔案上限 25 MB）"))
        .or_else(|| pick("unsupported_type", "ASN 不收這種檔案"))
        .or_else(|| pick("rate_limited", "傳得太頻繁了，請稍後再試"))
        .or_else(|| if e.contains("HTTP 404") && (e.starts_with("attach_") ) { Some("這個 ASN 服務還不支援傳照片".to_string()) } else { None })
        .or_else(|| pick("not_uploaded", "照片還沒傳完，請再試一次"))
        .or_else(|| pick("has_metadata", "這張照片帶著拍攝資訊（可能含拍攝位置），沒有寄出；請換一張照片再傳"))
        .or_else(|| pick("storage_unavailable", "ASN 暫時讀不到這個附件，請再試一次"))
        .or_else(|| crate::relay::is_tenant_inactive(e).then(|| crate::relay::TENANT_INACTIVE_TEXT.to_string()))
        .unwrap_or_else(|| e.to_string())
}

pub struct Downloaded {
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// 換短效下載網址、下載、檢查（主機、大小、檔頭）。沒權限（404）與過期（410）給白話訊息。
pub async fn download(relay: &Relay, http: &reqwest::Client, id: &str) -> Result<Downloaded, String> {
    if !is_uuid(id) {
        return Err("附件編號格式不對".into());
    }
    let info = relay.api(&format!("attach_url&id={}", encode_component(id)), None).await.map_err(|e| {
        if e.contains("HTTP 404") { "找不到這個附件，或你沒有權限下載".to_string() }
        else if e.contains("HTTP 410") { "這個附件已超過保存期限，檔案已刪除".to_string() }
        else { explain(&e) }
    })?;
    let url = info.get("url").and_then(Value::as_str).ok_or("ASN 沒有給下載網址")?;
    if !same_host(url, relay.base()) {
        return Err("下載網址不在 ASN 的主機上，已取消".into());
    }
    let mime = info.get("mime").and_then(Value::as_str).unwrap_or("").to_string();
    if ext_of(&mime).is_none() {
        return Err("不認得的檔案型別，已取消".into());
    }
    let size = info.get("bytes").and_then(Value::as_u64);
    let res = http.get(url).timeout(transfer_time(size.unwrap_or(0))).send().await.map_err(|e| format!("下載失敗：{}", e.without_url()))?;
    if !res.status().is_success() {
        return Err(format!("下載失敗（HTTP {}）", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|e| format!("下載失敗：{}", e.without_url()))?.to_vec();
    if bytes.len() > limit_of(&mime) {
        return Err(format!("檔案超過 {} MB 上限，已取消", limit_of(&mime) / 1024 / 1024));
    }
    if let Some(n) = size {
        if n as usize != bytes.len() {
            return Err("檔案大小不符，已取消".into());
        }
    }
    if !content_ok(&mime, &bytes) {
        return Err("檔案內容跟型別對不上，已取消".into());
    }
    Ok(Downloaded { name: clean_name_or(info.get("name").and_then(Value::as_str).unwrap_or(""), "file"), mime, bytes })
}

/// 對話框的預設檔名：前端給的原檔名（外部資料）清理過；清完沒東西就用 file。字元與長度限制同 clean_name_or
pub fn suggest_name(hint: &str) -> String {
    clean_name_or(hint, "file")
}

/// 對話框的篩選副檔名：只取白名單內的（可執行檔等一律不出現）；不認得就回 None，對話框只顯示「所有檔案」
pub fn filter_ext(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    if ext == "webp" { return Some("webp"); }
    FILE_TYPES.iter().find(|(e, _)| *e == ext).map(|(e, _)| *e)
}

/// 使用者在對話框選的路徑 → 實際寫入的路徑：
/// 檔名去控制字元與方向字元；副檔名一律對齊「伺服器回報、已驗過內容的型別」——不一致就補上正確副檔名，
/// 所以不論使用者或寄件人怎麼取名，都寫不出 .exe／.bat 之類（白名單外的型別早在 download 就被擋）。
/// 資料夾部分照使用者選的，不改。
pub fn final_path(chosen: &Path, mime: &str) -> Result<PathBuf, String> {
    let ext = ext_of(mime).ok_or("不認得的檔案型別，已取消")?;
    let dir = chosen.parent().filter(|d| !d.as_os_str().is_empty()).ok_or("存檔位置不正確，已取消")?;
    let raw = chosen.file_name().and_then(|n| n.to_str()).ok_or("檔名不正確，已取消")?;
    let name: String = raw
        .chars()
        .filter(|c| {
            let u = *c as u32;
            !(c.is_control() || matches!(u, 0x2028 | 0x2029 | 0x200b..=0x200f | 0x202a..=0x202e | 0x2066..=0x2069))
        })
        .collect();
    let name = name.trim().trim_end_matches('.').trim().to_string();
    if name.is_empty() {
        return Err("檔名不正確，已取消".into());
    }
    let has_ext = name.rsplit_once('.').map(|(stem, e)| !stem.is_empty() && e.eq_ignore_ascii_case(ext)).unwrap_or(false);
    let name = if has_ext { name } else { format!("{name}.{ext}") };
    Ok(dir.join(name))
}

const SAVED: crate::settings::atomic::Opts = crate::settings::atomic::Opts { fsync: false, private: false, create_dirs: false };

fn save_failed(kind: std::io::ErrorKind) -> &'static str {
    match kind {
        std::io::ErrorKind::StorageFull => "存檔失敗：空間不夠，清出空間或換一個位置再存",
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => "存檔失敗：這個位置不能存，換一個位置再試",
        _ => "存檔失敗：請換一個位置再試一次",
    }
}

pub async fn save_as(
    cache: Option<&crate::attach_cache::AttachCache>,
    relay: &Relay,
    http: &reqwest::Client,
    id: &str,
    hint: &str,
    pick: impl FnOnce(&str, Option<&'static str>) -> Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    if !is_uuid(id) {
        return Err("附件編號格式不對".into());
    }
    let name = suggest_name(hint);
    let Some(chosen) = pick(&name, filter_ext(&name)) else { return Ok(None) };
    let d = crate::attach_cache::fetch(cache, relay, http, id, None).await?;
    let path = final_path(&chosen, &d.mime)?;
    crate::settings::atomic::write(&path, &d.bytes, SAVED).map_err(|e| {
        elog!("save as: write failed: {e}");
        save_failed(e.kind()).to_string()
    })?;
    crate::download_mark::mark_after_save(&path, &|m| elog!("{m}"));
    Ok(Some(path))
}

/// 在 ASN 裡看的附件（看大圖、文件預覽 #3000）→ 前端直接用的 data URL。只放行這幾種型別，其他的請使用者另存
pub fn view_data_url(mime: &str, bytes: &[u8]) -> Result<String, String> {
    match mime {
        "image/webp" | "text/markdown" => Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes))),
        _ => Err("這種檔案不能在這裡看，請另存後開啟".into()),
    }
}

const UPLOADED_MAX: usize = 20;
static UPLOADED: std::sync::Mutex<std::collections::VecDeque<(String, String)>> = std::sync::Mutex::new(std::collections::VecDeque::new());

fn uploaded_of(key: &str) -> Option<String> {
    UPLOADED.lock().ok()?.iter().find(|(k, _)| k == key).map(|(_, id)| id.clone())
}

fn keep_upload(key: &str, id: &str) {
    if let Ok(mut q) = UPLOADED.lock() {
        q.retain(|(k, _)| k != key);
        q.push_back((key.to_string(), id.to_string()));
        while q.len() > UPLOADED_MAX {
            q.pop_front();
        }
    }
}

fn forget_upload(key: &str) {
    if let Ok(mut q) = UPLOADED.lock() {
        q.retain(|(k, _)| k != key);
    }
}

#[path = "attach/view_tests.rs"]
#[cfg(test)]
mod view_tests;
#[path = "attach/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "attach/utf16_7966_tests.rs"]
#[cfg(test)]
mod utf16_7966_tests;
#[path = "attach/mismatch_tests.rs"]
#[cfg(test)]
mod mismatch_tests;
#[path = "attach/reply_file_8141_tests.rs"]
#[cfg(test)]
mod reply_file_8141_tests;
#[path = "attach/host_tests.rs"]
#[cfg(test)]
mod host_tests;
#[path = "attach/mark_tests.rs"]
#[cfg(test)]
mod mark_tests;
#[path = "attach/upload_tests.rs"]
#[cfg(test)]
mod upload_tests;
#[path = "attach/resend_7944_tests.rs"]
#[cfg(test)]
mod resend_7944_tests;
#[path = "attach/pair_file_9418_tests.rs"]
#[cfg(test)]
mod pair_file_9418_tests;
#[path = "attach/token_expire_8545_tests.rs"]
#[cfg(test)]
mod token_expire_8545_tests;
#[path = "attach/upload.rs"]
mod upload;
pub use upload::upload_one;
#[path = "attach/transfer_time.rs"]
mod transfer_time;
pub use transfer_time::{size_time, transfer_time};
