//! 切換帳號：驗證、換回、切換主流程、還原上一次、切換序號與鎖。
use super::*;

pub fn switch_to(home: &Path, email: &str) -> R<SwitchOutcome> {
    // 只看家目錄，不讀真實環境變數（紅線：函式吃路徑參數）；真正入口 `local_switch` 會明確傳環境變數
    switch_verified(home, email, None, std::time::Duration::ZERO)
}

/// 切換，並在寫完後讀回實際登入的帳號比對（#1880）：對不上就把這次寫過的檔還原成切換前，再回失敗，不報成功。
/// 只信讀回來的帳號，不信「剛寫過」。呼叫端要自己持有 `LOCK`。
pub fn switch_verified(home: &Path, email: &str, cfg_env: Option<std::ffi::OsString>, settle: std::time::Duration) -> R<SwitchOutcome> {
    let out = switch_impl(home, email, Fault::None, &profile_lookup)?;
    let retry = std::time::Duration::from_millis(150);
    let check = check_switched(home, &out.email, &cfg_env, retry);
    let seq = switch_seq(home);
    let out = finish_switch(home, out, check)?; // 立即讀回對不上：照舊回滾
    if settle.is_zero() {
        return Ok(out);
    }
    std::thread::sleep(settle);
    recheck_switched(home, out, seq, &cfg_env, retry)
}

/// 切換成功後隔一下的「再讀一次」。這時才發現被寫回舊帳號，**不還原**：開著的 Claude 視窗可能已經換發新權杖，
/// 拿切換前的舊備份蓋回去會讓登入失效；只回報「切換沒有成功」並寫 log（#1927 二審）。
/// `seq`＝切換當下的序號；之後又有別次切換（備份已是那一次的）就什麼都不做，那一次自己會讀回確認。呼叫端要持有 `LOCK`
pub fn recheck_switched(home: &Path, out: SwitchOutcome, seq: u64, cfg_env: &Option<std::ffi::OsString>, retry: std::time::Duration) -> R<SwitchOutcome> {
    if switch_seq(home) != seq {
        crate::claude_login::log(&format!("切換到 {} 之後又有另一次切換，這次不再重讀", out.email));
        return Ok(out);
    }
    match check_switched(home, &out.email, cfg_env, retry) {
        Ok(()) => Ok(out),
        Err(why) => {
            crate::claude_login::log(&format!("切換到 {} 後又變回別的帳號：{}；登入檔不動（開著的視窗可能已換發新權杖）", out.email, why_text(why)));
            Err(AccErr::NotSwitched)
        }
    }
}

pub(super) fn why_text(why: crate::claude_login::NotSwitched) -> String {
    match why {
        crate::claude_login::NotSwitched::Other(Some(e)) => format!("實際登入的是 {e}"),
        crate::claude_login::NotSwitched::Other(None) => "讀回來沒有登入的帳號".to_string(),
        crate::claude_login::NotSwitched::Unreadable(r) => format!("讀不到登入的帳號：{r}"),
    }
}

/// 讀回實際登入的帳號（不改任何檔）
pub fn check_switched(home: &Path, email: &str, cfg_env: &Option<std::ffi::OsString>, retry: std::time::Duration) -> Result<(), crate::claude_login::NotSwitched> {
    crate::claude_login::verify_switched(&crate::claude_login::live_json_path(home, cfg_env.clone()), email, retry)
}

/// 讀回結果出來之後收尾：對得上就通知額度重查；對不上就還原檔案（只動切換本來就會寫的兩個檔）、寫 log、回失敗
pub fn finish_switch(home: &Path, out: SwitchOutcome, check: Result<(), crate::claude_login::NotSwitched>) -> R<SwitchOutcome> {
    let Err(why) = check else {
        crate::claude_quota::kick(); // 切換之後額度要立刻查一次（claude_quota.rs）
        return Ok(out);
    };
    // 原因只進 log：實際讀到的帳號（或讀不到的原因）；不放檔案內容
    let what = why_text(why);
    match undo_last_switch(home) {
        Ok(_) => {
            crate::claude_login::log(&format!("切換到 {} 沒有成功：{what}；登入檔已還原成切換前", out.email));
            Err(AccErr::NotSwitched)
        }
        Err(e) => {
            crate::claude_login::log(&format!("切換到 {} 沒有成功：{what}；還原登入檔也失敗：{e}", out.email));
            Err(AccErr::NotSwitchedRollbackFailed)
        }
    }
}

/// 帳號正在切換、加入、刪除（或背景同步正在動登入檔）：額度查詢這一輪不查，免得把「切到一半」的登入記到錯的帳號。
/// 只看一眼，不佔著鎖。
pub(crate) fn switch_busy() -> bool {
    busy_of(LOCK.try_lock())
}

/// 只有「真的被別人佔著」（WouldBlock）才算忙。鎖被毒化（持有者 panic）時 try_lock 其實已經拿到鎖了，
/// 沒有人佔著，不能當成忙碌（否則額度每一輪都被略過、永遠不會好）；只記一行，不重複洗版（#3197）
pub(super) fn busy_of<T>(r: Result<std::sync::MutexGuard<'_, T>, std::sync::TryLockError<std::sync::MutexGuard<'_, T>>>) -> bool {
    static POISON_LOGGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    match r {
        Ok(_) => false,
        Err(std::sync::TryLockError::WouldBlock) => true,
        Err(std::sync::TryLockError::Poisoned(_)) => {
            if !POISON_LOGGED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                crate::claude_login::log("帳號鎖的持有者曾經異常結束（鎖被毒化），額度讀取不把它當成忙碌");
            }
            false
        }
    }
}

// ---------- 誰佔著 LOCK（只給 log 看，#3197） ----------
/// 鎖現在是誰、什麼時候拿的。`who` 是固定字串（呼叫點的名字），`seq` 每次取得加一，用來分辨「同一次佔用」
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct HoldInfo {
    pub who: &'static str,
    pub age: std::time::Duration,
    pub seq: u64,
}

struct Hold {
    who: &'static str,
    at: std::time::Instant,
    seq: u64,
}

static HOLDER: std::sync::Mutex<Option<Hold>> = std::sync::Mutex::new(None);
static HOLD_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 佔著 `LOCK` 的人與已佔多久；沒人佔著回 None。只看一眼，不拿 `LOCK`
pub(crate) fn lock_holder() -> Option<HoldInfo> {
    let h = HOLDER.lock().unwrap_or_else(|e| e.into_inner());
    h.as_ref().map(|h| HoldInfo { who: h.who, age: h.at.elapsed(), seq: h.seq })
}

/// 拿著鎖的憑證：放掉時一併清掉「誰佔著」的記錄（先清記錄、再放鎖）
pub(crate) struct LockGuard<'a> {
    _g: std::sync::MutexGuard<'a, ()>,
    mine: bool,
    #[cfg(test)]
    _q: Option<std::sync::MutexGuard<'static, ()>>,
}

impl Drop for LockGuard<'_> {
    fn drop(&mut self) {
        if self.mine {
            *HOLDER.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }
}

pub(super) fn lock_on<'a>(lock: &'a std::sync::Mutex<()>, who: &'static str) -> LockGuard<'a> {
    lock_on_queued(lock, who, false)
}

fn lock_on_queued<'a>(lock: &'a std::sync::Mutex<()>, who: &'static str, queued: bool) -> LockGuard<'a> {
    let mine = std::ptr::eq(lock, &LOCK);
    #[cfg(test)]
    let _q = (mine && !queued).then(queue_for_test);
    #[cfg(not(test))]
    let _ = queued;
    let g = lock.lock().unwrap_or_else(|e| e.into_inner());
    if mine {
        let seq = HOLD_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        *HOLDER.lock().unwrap_or_else(|e| e.into_inner()) = Some(Hold { who, at: std::time::Instant::now(), seq });
    }
    LockGuard {
        _g: g,
        mine,
        #[cfg(test)]
        _q,
    }
}

#[cfg(test)]
fn queue_for_test() -> std::sync::MutexGuard<'static, ()> {
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn lock_as(who: &'static str) -> LockGuard<'static> {
    lock_on(&LOCK, who)
}

pub(crate) fn try_hold(who: &'static str) -> Option<LockGuard<'static>> {
    let g = match LOCK.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return None,
    };
    let seq = HOLD_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    *HOLDER.lock().unwrap_or_else(|e| e.into_inner()) = Some(Hold { who, at: std::time::Instant::now(), seq });
    Some(LockGuard {
        _g: g,
        mine: true,
        #[cfg(test)]
        _q: None,
    })
}

#[cfg(test)]
pub(crate) fn lock_for_test(who: &'static str) -> (LockGuard<'static>, std::sync::MutexGuard<'static, ()>) {
    let q = queue_for_test();
    (lock_on_queued(&LOCK, who, true), q)
}

fn timed_out(cred: &[u8]) -> bool {
    crate::claude_quota::expires_at_ms(cred).is_some_and(|e| e <= crate::auth::now_ms() as i64)
}

fn unproven(l: &Lookup, cred: &[u8]) -> bool {
    match l {
        Lookup::Account { .. } => false,
        Lookup::Unauthorized => timed_out(cred),
        Lookup::Timeout | Lookup::Failed => true,
    }
}

pub(super) fn newer(a: &[u8], b: &[u8]) -> bool {
    matches!((crate::claude_quota::expires_at_ms(a), crate::claude_quota::expires_at_ms(b)), (Some(a), Some(b)) if a > b)
}

fn give_to_owner(home: &Path, l: &Lookup, cred: &[u8]) -> R<Option<String>> {
    let Lookup::Account { uuid, email } = l else { return Ok(None) };
    let real = saved_accounts(home).into_iter().find(|s| (!uuid.is_empty() && &s.uuid == uuid) || &s.email == email);
    let Some(real) = real.filter(|s| has_refresh_token(cred) && std::fs::read(s.dir.join(CRED)).is_ok_and(|old| newer(cred, &old))) else { return Ok(None) };
    atomic::write(&real.dir.join(CRED), cred, atomic::SECRET_SETTINGS)?;
    mark_verified(&real.dir, cred);
    Ok(Some(real.email))
}

pub(super) fn write_back_current(home: &Path, who: &dyn Fn(&[u8]) -> Lookup, old_cred: &Option<Vec<u8>>, cur: &Option<(String, String)>) -> R<()> {
    match (old_cred, cur) {
        (Some(c), Some((frag, uuid))) => {
            let cur_email = email_of_fragment(frag);
            let owner = saved_accounts(home).into_iter().find(|s| &s.uuid == uuid || Some(&s.email) == cur_email.as_ref()).ok_or(AccErr::CurrentUnsaved)?;
            let l = who(c);
            let (ok, what) = verdict(&l, &owner.uuid, &owner.email);
            if ok {
                atomic::write(&owner.dir.join(CRED), c, atomic::SECRET_SETTINGS)?;
                atomic::write(&owner.dir.join(FRAG), frag.as_bytes(), atomic::SETTINGS)?;
                mark_verified(&owner.dir, c);
                elog!("切走前核對 {}：{what}，已回存", owner.email);
            } else if unproven(&l, c) && std::fs::read(owner.dir.join(CRED)).is_ok_and(|old| &old == c) {
                elog!("切走前核對 {}：{what}，跟存的那份一樣，不用再存", owner.email);
            } else if unproven(&l, c) {
                keep_unverified(&owner.dir, c)?;
                elog!("切走前核對 {}：{what}，先存成隔離檔，切回時再核對", owner.email);
            } else {
                if matches!(l, Lookup::Account { .. }) {
                    drop_unverified_in_use(&owner.dir);
                }
                match give_to_owner(home, &l, c)? {
                    Some(real) => elog!("切走前核對 {}：{what}，存回 {real} 名下", owner.email),
                    None => elog!("切走前核對 {}：{what}，這次不回存", owner.email),
                }
            }
            Ok(())
        }
        (Some(_), None) => Err(AccErr::CurrentUnsaved),
        _ => Ok(()),
    }
}

pub fn switch_impl(home: &Path, email: &str, fault: Fault, who: &dyn Fn(&[u8]) -> Lookup) -> R<SwitchOutcome> {
    let email = normalize_email(email).ok_or(AccErr::BadEmail)?;
    migrate_legacy(home);
    let dir = account_dir(home, &email)?;
    let tgt_cred = std::fs::read(dir.join(CRED)).map_err(|_| AccErr::NotFound)?;
    let tgt_frag = std::fs::read_to_string(dir.join(FRAG)).map_err(|_| AccErr::NotFound)?;
    serde_json::from_slice::<serde_json::Value>(&tgt_cred).map_err(|_| AccErr::Corrupt("帳號庫裡的權杖檔壞了"))?;
    uuid_of_fragment(&tgt_frag).ok_or(AccErr::Corrupt("帳號庫裡的帳號資訊壞了"))?;
    // 0. 存的登入沒有 refreshToken 就在動到任何檔案（回存、備份、換權杖）之前拒絕：
    //    切過去會立刻被撤銷，整台的 Claude 都會失效（10-30 工作機事故）。本機「切換」與遠端切換都經過這裡。
    if !has_refresh_token(&tgt_cred) {
        return Err(AccErr::IncompleteLogin);
    }

    let old_cred = read_cred(home)?;
    let old_cj = std::fs::read_to_string(cj_path(home)).ok();
    let cur = current_fragment(home)?;
    write_back_current(home, who, &old_cred, &cur)?;

    let mut tgt_cred = std::fs::read(dir.join(CRED)).ok().filter(|c| has_refresh_token(c)).unwrap_or(tgt_cred);
    let mut quar_done: Option<bool> = None;
    let mut trying = false;
    if let Ok(q) = std::fs::read(dir.join(QUAR)) {
        let tgt_uuid = uuid_of_fragment(&tgt_frag).unwrap_or_default();
        let whole = has_refresh_token(&q);
        let l = if whole { who(&q) } else { Lookup::Unauthorized };
        let unproven = whole && unproven(&l, &q);
        let (ok, what) = verdict(&l, &tgt_uuid, &email);
        if ok {
            tgt_cred = q;
            quar_done = Some(true);
            elog!("切回 {email} 前核對隔離檔：{what}，改用隔離檔");
        } else if unproven && timed_out(&q) && newer(&q, &tgt_cred) {
            tgt_cred = q;
            trying = true;
            elog!("切回 {email} 前核對隔離檔：{what}，過期了查不出來，但比存的新，先用它，下次切走再核對");
        } else if unproven {
            elog!("切回 {email} 前核對隔離檔：{what}，留著下次再查");
        } else {
            let real = give_to_owner(home, &l, &q)?;
            quar_done = Some(false);
            match real {
                Some(real) => elog!("切回 {email} 前核對隔離檔：{what}，存回 {real} 名下"),
                None => elog!("切回 {email} 前核對隔離檔：{what}，刪掉"),
            }
        }
    }

    // 2. 先算好新的 .claude.json（算不出來就在動手前停下）
    let new_cj = match &old_cj {
        Some(t) => replace_fragment(t, &tgt_frag)?,
        None => format!("{{\n  \"{KEY}\": {}\n}}\n", tgt_frag.split('\n').collect::<Vec<_>>().join("\n  ")),
    };

    ensure_store(home);
    let bk = backup_dir(home);
    ensure_private(&bk);
    for f in ["credentials.json", "claude.json", ABSENT_CRED, ABSENT_CJ] {
        let _ = std::fs::remove_file(bk.join(f));
    }
    // 每個檔各記一個切換前的狀態：本來有就存內容，本來沒有就留一個空的記號（還原時刪掉新寫的那份）
    match &old_cred {
        Some(c) => atomic::write(&bk.join("credentials.json"), c, atomic::SECRET_SETTINGS)?,
        None => atomic::write(&bk.join(ABSENT_CRED), b"", atomic::SETTINGS)?,
    }
    match &old_cj {
        Some(t) => atomic::write(&bk.join("claude.json"), t.as_bytes(), atomic::SETTINGS)?,
        None => atomic::write(&bk.join(ABSENT_CJ), b"", atomic::SETTINGS)?,
    }
    bump_switch_seq(home);

    // 4. 原子寫入；任何一步失敗就還原
    let apply = || -> std::io::Result<()> {
        atomic::write(&cred_path(home), &tgt_cred, atomic::SETTINGS)?;
        if fault == Fault::AfterCredentials {
            return Err(std::io::Error::other("injected"));
        }
        atomic::write(&cj_path(home), new_cj.as_bytes(), atomic::SETTINGS)
    };
    if let Err(e) = apply() {
        let gone_ok = |r: std::io::Result<()>| match r {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
        let r1 = match &old_cred {
            Some(c) => atomic::write(&cred_path(home), c, atomic::SETTINGS),
            None => gone_ok(std::fs::remove_file(cred_path(home))),
        };
        let r2 = match &old_cj {
            Some(t) => atomic::write(&cj_path(home), t.as_bytes(), atomic::SETTINGS),
            None => gone_ok(std::fs::remove_file(cj_path(home))),
        };
        return Err(if r1.is_err() || r2.is_err() {
            AccErr::Corrupt("切換失敗，而且還原也沒成功；備份在 .asn\\claude-backup 資料夾")
        } else {
            AccErr::from(e)
        });
    }
    match quar_done {
        Some(true) => {
            atomic::write(&dir.join(CRED), &tgt_cred, atomic::SECRET_SETTINGS)?;
            clear_unverified(&dir);
        }
        Some(false) => {
            clear_unverified(&dir);
        }
        None => unverified_in_use(&dir, trying),
    }
    mark_own_write(home);
    Ok(SwitchOutcome { email, notice: "切換好了，開著的 Claude 視窗不用重開。".into() })
}

/// 還原到最近一次切換之前：把切換前的備份（`.asn\\claude-backup`，只留最近一次）寫回去。
/// 沒有備份就什麼都不動。只給本機畫面的「還原」按鈕用，遠端指令碰不到這個入口。
pub fn undo_last_switch(home: &Path) -> R<String> {
    let bk = backup_dir(home);
    let no_backup = || AccErr::Corrupt("沒有可以還原的備份（只有切換過才有）");
    let gone_ok = |r: std::io::Result<()>| match r {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(AccErr::from(e)),
        _ => Ok(()),
    };
    // 登入檔：本來有就寫回內容；本來沒有（有「不存在」記號）就刪掉切換新寫的那份，算還原成功
    match std::fs::read(bk.join("credentials.json")) {
        Ok(cred) => atomic::write(&cred_path(home), &cred, atomic::SETTINGS)?,
        Err(_) if bk.join(ABSENT_CRED).exists() => gone_ok(std::fs::remove_file(cred_path(home)))?,
        Err(_) => return Err(no_backup()),
    }
    match std::fs::read(bk.join("claude.json")) {
        Ok(t) => atomic::write(&cj_path(home), &t, atomic::SETTINGS)?,
        Err(_) if bk.join(ABSENT_CJ).exists() => gone_ok(std::fs::remove_file(cj_path(home)))?,
        Err(_) => {}
    }
    mark_own_write(home);
    Ok("已還原到切換前的帳號，開著的 Claude 視窗不用重開。".into())
}

pub(super) static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 切換序號：每次切換寫完備份就加一。「隔一下再讀」期間若又有一次切換，備份已經是那一次的，不能拿來還原這一次（#1927 複審）
/// 以家目錄分開記（不同家目錄的切換互不相干）
pub(super) static SWITCH_SEQ: std::sync::Mutex<Vec<(PathBuf, u64)>> = std::sync::Mutex::new(Vec::new());

pub fn switch_seq(home: &Path) -> u64 {
    SWITCH_SEQ.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(p, _)| p == home).map_or(0, |(_, n)| *n)
}

pub(super) fn bump_switch_seq(home: &Path) {
    let mut v = SWITCH_SEQ.lock().unwrap_or_else(|e| e.into_inner());
    match v.iter_mut().find(|(p, _)| p == home) {
        Some((_, n)) => *n += 1,
        None => v.push((home.to_path_buf(), 1)),
    }
}

/// 切換前本來沒有的檔，在備份資料夾留的空記號
pub(super) const ABSENT_CRED: &str = "credentials.absent";

pub(super) const ABSENT_CJ: &str = "claude.absent";
