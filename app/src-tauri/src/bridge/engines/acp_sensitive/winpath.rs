//! Windows 路徑的整理：磁碟機代號、UNC、裝置路徑與相對磁碟機路徑。
// ---- ③ Windows 路徑形式 ----

pub(super) fn is_drive(seg: &str) -> bool {
    let b = seg.as_bytes();
    b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Windows 路徑的寫法變體：逐段正規化成一般寫法，並把磁碟機前綴與指向本機的網路路徑轉回一般盤符路徑。
/// 純字串處理，任何平台都能測
pub fn win_clean(s: &str) -> String {
    win_clean_with(s, &["localhost", "127.0.0.1"])
}

/// 兩個 `/` 開頭的路徑（網路路徑）：回傳（主機, 其餘）
pub(super) fn split_unc(t: &str) -> Option<(&str, &str)> {
    let rest = t.strip_prefix("//")?;
    Some(rest.split_once('/').unwrap_or((rest, "")))
}

/// 這個路徑是不是「看不出實際指向哪裡」的寫法：磁碟機以外的裝置前綴，或指向別台（或無法確認是本機）管理共用的網路路徑。
/// 這類一律當解析不了。純字串判斷，任何平台都能測
pub fn opaque_device_path(s: &str, local_names: &[String]) -> bool {
    let t = s.replace('\\', "/");
    let drive_after = |rest: &str| {
        let b = rest.as_bytes();
        b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'/')
    };
    if let Some(rest) = t.strip_prefix("//?/") {
        return !drive_after(rest);
    }
    if let Some(rest) = t.strip_prefix("//./") {
        return !drive_after(rest);
    }
    if let Some((host, rest)) = split_unc(&t) {
        let share = rest.split('/').next().unwrap_or("");
        let admin_share = share.len() == 2 && share.as_bytes()[0].is_ascii_alphabetic() && share.ends_with('$');
        let host_l = host.to_lowercase();
        return admin_share && !local_names.iter().any(|n| *n == host_l);
    }
    false
}

/// 磁碟機字母加冒號、後面接的不是分隔符（`C:xxx`）：這種寫法的意思取決於各程序自己的目前資料夾，沒辦法在這裡確定。
/// `C:`、`C:\`、`C:/` 本身不算。裝置前綴後面的磁碟機同樣看。純字串判斷，任何平台都能測
pub fn drive_relative(s: &str) -> bool {
    let t = s.replace('\\', "/");
    let t = t.strip_prefix("//?/").or_else(|| t.strip_prefix("//./")).unwrap_or(&t);
    let b = t.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] != b'/'
}

pub(super) fn win_clean_with(s: &str, hosts: &[&str]) -> String {
    let mut t = s.replace('\\', "/");
    for p in ["//?/", "//./"] {
        if let Some(rest) = t.strip_prefix(p) {
            t = match rest.get(..4).filter(|h| h.eq_ignore_ascii_case("unc/")) {
                Some(_) => format!("//{}", &rest[4..]),
                None => rest.to_string(),
            };
            break;
        }
    }
    if let Some((host, rest)) = split_unc(&t) {
        if hosts.iter().any(|h| h.eq_ignore_ascii_case(host)) {
            let (first, tail) = rest.split_once('/').unwrap_or((rest, ""));
            if first.len() == 2 && first.as_bytes()[0].is_ascii_alphabetic() && first.ends_with('$') {
                t = format!("{}:/{}", &first[..1], tail);
            }
        }
    }
    let mut segs: Vec<String> = vec![];
    for (i, seg) in t.split('/').enumerate() {
        if i == 0 && is_drive(seg) {
            segs.push(seg.to_string());
            continue;
        }
        if seg.is_empty() || seg == "." || seg == ".." {
            segs.push(seg.to_string());
            continue;
        }
        let name = seg.split(':').next().unwrap_or("");
        let name = name.trim_end_matches(['.', ' ']);
        if !name.is_empty() {
            segs.push(name.to_string());
        }
    }
    segs.join("/")
}
