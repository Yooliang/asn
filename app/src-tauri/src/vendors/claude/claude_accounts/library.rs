//! 帳號庫本身：搬舊資料夾、讀已存帳號、列出、存目前登入、刪除。
use super::*;

/// 舊版以「名字」當資料夾名：讀到就自動改名成 email 資料夾。目標已存在就不動（列表時會去重）。失敗略過，下次再試。
pub fn migrate_legacy(home: &Path) {
    let root = store_root(home);
    let Ok(rd) = std::fs::read_dir(&root) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let Some(email) = email_of_fragment(&frag) else { continue };
        let want = email_dir_name(&email);
        if name != want && !root.join(&want).exists() {
            let _ = std::fs::rename(e.path(), root.join(&want));
        }
    }
}

pub(super) fn saved_accounts(home: &Path) -> Vec<Saved> {
    migrate_legacy(home);
    let mut v: Vec<Saved> = vec![];
    let Ok(rd) = std::fs::read_dir(store_root(home)) else { return v };
    for e in rd.flatten() {
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let (Some(uuid), Some(email)) = (uuid_of_fragment(&frag), email_of_fragment(&frag)) else { continue };
        // 同一個 email 只留資料夾名正確的那份（舊名字資料夾沒搬成時，不重複列出）
        let canonical = e.file_name().to_string_lossy() == email_dir_name(&email).as_str();
        if let Some(i) = v.iter().position(|s| s.email == email) {
            if canonical {
                v[i] = Saved { email, dir: e.path(), uuid, frag };
            }
            continue;
        }
        v.push(Saved { email, dir: e.path(), uuid, frag });
    }
    v.sort_by(|a, b| a.email.cmp(&b.email));
    v
}

/// 目前登入的 email（只看 .claude.json 裡的 oauthAccount.emailAddress，不碰任何權杖檔）；沒登入回 None
pub fn current_email(home: &Path) -> Option<String> {
    let (frag, _) = current_fragment(home).ok().flatten()?;
    email_of_fragment(&frag)
}

/// 目前登入帳號的身分：(正規化 email, accountUuid)，只看 .claude.json 的 oauthAccount，不碰任何權杖檔；沒登入回 None（#1184）
pub fn current_identity(home: &Path) -> Option<(String, String)> {
    let (frag, uuid) = current_fragment(home).ok().flatten()?;
    Some((email_of_fragment(&frag)?, uuid))
}

/// 一份 `.claude.json` 文字裡 oauthAccount 的 (accountUuid, 正規化 email)：只取這兩個欄位，兩個都要有才算；沒登入、壞掉、缺 email 都是 None。
/// 兩個值來自同一份文字（同一份 oauthAccount）。額度歸屬用它（#1185 之後不再拿 uuid 去查帳號庫）。
pub fn identity_in_text(text: &str) -> Option<(String, String)> {
    let frag = extract_fragment(text).ok().flatten()?;
    Some((uuid_of_fragment(&frag)?, email_of_fragment(&frag)?))
}

/// 帳號庫有沒有存錯的警示（唯讀檢查，只給 log 用；不影響額度記到哪個帳號、也不影響切換與帳號庫的寫入）。
/// 給「現在這個視窗登入的」(email, uuid)，數帳號庫（`claude-accounts`）裡有幾個資料夾「uuid 一樣但 email 不一樣」或「email 一樣但 uuid 不一樣」
/// （同一個 uuid 出現在多個資料夾，除了正確的那個以外的都算）。沒有可疑的回 None。只讀每個資料夾的 account.json（只取 accountUuid 與 emailAddress）。
pub fn library_suspect(home: &Path, email: &str, uuid: &str) -> Option<usize> {
    let rd = std::fs::read_dir(store_root(home)).ok()?;
    let mut n = 0usize;
    for e in rd.flatten() {
        let Ok(frag) = std::fs::read_to_string(e.path().join(FRAG)) else { continue };
        let (Some(u), Some(m)) = (uuid_of_fragment(&frag), email_of_fragment(&frag)) else { continue };
        if (u == uuid) != (m == email) {
            n += 1;
        }
    }
    (n > 0).then_some(n)
}

pub fn current_login_in(home: &Path, cfg_env: Option<std::ffi::OsString>) -> Option<AccountInfo> {
    let path = crate::claude_login::live_json_path(home, cfg_env.clone());
    let (frag, uuid) = fragment_at(&path).ok().flatten()?;
    let email = email_of_fragment(&frag)?;
    let saved = saved_accounts(home).into_iter().any(|s| s.uuid == uuid || s.email == email);
    let cred = match crate::claude_login::live_config_dir(cfg_env) {
        Some(dir) => cred_path_in(&dir),
        None => cred_path(home),
    };
    let mut info = info_of(&frag, &email, &cred, true);
    info.saved = saved;
    Some(info)
}

pub(super) fn info_of(frag: &str, email: &str, cred_file: &Path, current: bool) -> AccountInfo {
    let a: serde_json::Value = serde_json::from_str(frag).unwrap_or_default();
    let (plan, plan_from) = PLAN_KEYS.iter().map(|k| (field(&a, k), *k)).find(|(p, _)| !p.is_empty()).unwrap_or_else(|| {
        // 方案也可能只在權杖檔的 subscriptionType；只取這一個字串欄位，其餘不讀出來
        let p = std::fs::read_to_string(cred_file)
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|v| v.pointer("/claudeAiOauth/subscriptionType").and_then(|x| x.as_str().map(String::from)))
            .unwrap_or_default();
        let from = if p.is_empty() { PLAN_FROM_NONE } else { PLAN_FROM_CRED };
        (p, from)
    });
    let login_incomplete = !std::fs::read(cred_file).map(|b| has_refresh_token(&b)).unwrap_or(false);
    AccountInfo { email: email.to_string(), plan, org: field(&a, "organizationName"), current, saved: true, login_incomplete, usable_at_ms: None, plan_from }
}

/// 帳號庫裡這個帳號的「上次確認可用」：只讀那個小檔，內容要是合理的毫秒數（1 到 13 位數字）才算
pub(super) fn read_usable_at(dir: &Path) -> Option<i64> {
    let t = std::fs::read_to_string(dir.join(USABLE_AT)).ok()?;
    let t = t.trim();
    if t.is_empty() || t.len() > 13 || !t.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    t.parse::<i64>().ok().filter(|v| *v > 0)
}

/// 記下「上次確認可用」：只寫時間。寫不成功不影響任何事（呼叫端不看結果）
pub(super) fn write_usable_at(dir: &Path, now_ms: i64) -> std::io::Result<()> {
    atomic::write(&dir.join(USABLE_AT), now_ms.to_string().as_bytes(), atomic::SETTINGS)
}

fn remove_or_log(p: &Path) {
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => elog!("帳號庫裡留著待核對的登入刪不掉：{e}"),
        _ => {}
    }
}

pub(super) fn clear_unverified(dir: &Path) {
    remove_or_log(&dir.join(QUAR));
    remove_or_log(&dir.join(QUAR_IN_USE));
}

pub(super) fn keep_unverified(dir: &Path, cred: &[u8]) -> std::io::Result<()> {
    atomic::write(&dir.join(QUAR), cred, atomic::SECRET_SETTINGS)?;
    unverified_in_use(dir, false);
    Ok(())
}

pub(super) fn unverified_in_use(dir: &Path, on: bool) {
    if !on {
        return remove_or_log(&dir.join(QUAR_IN_USE));
    }
    if let Err(e) = atomic::write(&dir.join(QUAR_IN_USE), b"", atomic::SETTINGS) {
        elog!("帳號庫裡記不下正在用待核對的登入：{e}");
    }
}

pub(super) fn drop_unverified_in_use(dir: &Path) {
    if dir.join(QUAR_IN_USE).exists() {
        clear_unverified(dir);
    }
}

pub(super) fn mark_verified(dir: &Path, cred: &[u8]) {
    if !std::fs::read(dir.join(QUAR)).is_ok_and(|kept| super::switching::newer(&kept, cred)) {
        clear_unverified(dir);
    }
    if let Err(e) = write_usable_at(dir, crate::auth::now_ms() as i64) {
        elog!("帳號庫裡記不下上次確認可用的時間：{e}");
    }
}

pub fn list_in(home: &Path, cfg_env: Option<std::ffi::OsString>) -> Vec<AccountInfo> {
    let cur = fragment_at(&crate::claude_login::live_json_path(home, cfg_env)).ok().flatten();
    saved_accounts(home)
        .into_iter()
        .map(|s| {
            let is_cur = cur.as_ref().is_some_and(|(f, u)| *u == s.uuid || email_of_fragment(f).as_deref() == Some(s.email.as_str()));
            let mut info = info_of(&s.frag, &s.email, &s.dir.join(CRED), is_cur);
            info.usable_at_ms = read_usable_at(&s.dir);
            info
        })
        .collect()
}

pub(super) fn read_cred(home: &Path) -> R<Option<Vec<u8>>> {
    match std::fs::read(cred_path(home)) {
        Ok(b) => {
            serde_json::from_slice::<serde_json::Value>(&b).map_err(|_| AccErr::Corrupt("目前的 .credentials.json 不是合法的 JSON"))?;
            Ok(Some(b))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// 把目前登入加入帳號庫（以 email 識別；已經在庫裡就用最新的權杖更新那一份）
pub fn save_current(home: &Path) -> R<AccountInfo> {
    let cred = read_cred(home)?.ok_or(AccErr::NoLogin)?;
    let (frag, _) = current_fragment(home)?.ok_or(AccErr::NoLogin)?;
    let email = email_of_fragment(&frag).ok_or(AccErr::Corrupt("目前登入的帳號資訊裡沒有 email，無法加入"))?;
    let dir = account_dir(home, &email)?;
    ensure_store(home);
    migrate_legacy(home);
    std::fs::create_dir_all(&dir)?;
    atomic::write(&dir.join(CRED), &cred, atomic::SECRET_SETTINGS)?;
    atomic::write(&dir.join(FRAG), frag.as_bytes(), atomic::SETTINGS)?;
    clear_unverified(&dir);
    list_in(home, None).into_iter().find(|a| a.email == email).ok_or(AccErr::NotFound)
}

pub fn delete(home: &Path, email: &str) -> R<()> {
    let e = normalize_email(email).ok_or(AccErr::BadEmail)?;
    migrate_legacy(home);
    let dir = account_dir(home, &e)?;
    if !dir.is_dir() {
        return Err(AccErr::NotFound);
    }
    std::fs::remove_dir_all(dir)?;
    Ok(())
}
