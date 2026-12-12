//! 自動同步與外部異動監看：登入被外部換掉時自動收進帳號庫。
use super::*;

// ---------- 自動加入／回存（背景每分鐘一次） ----------
/// 自動同步的結果（前端只拿得到 email，沒有權杖）
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(tag = "kind", content = "email", rename_all = "lowercase")]
pub enum AutoOutcome {
    /// 沒有登入、已是最新、或讀不全：什麼都沒做
    Nothing,
    /// 目前登入的帳號原本不在帳號庫，已加入
    Added(String),
    /// 已在帳號庫，但權杖自動換新過：已回存最新一份（Claude 不再每分鐘回存，只剩 Grok 用）
    Updated(String),
    /// 登入檔被別的程式（不是 ASN）換成另一個帳號：內容是權杖實際所屬的帳號（認不出來就用 .claude.json 寫的）
    External(String),
}

/// 做一次：目前登入不在庫就加入；已在庫就什麼都不做；沒登入什麼都不動。
/// 不再每分鐘回存：權杖和 .claude.json 可能被別的程式各換一半，配錯對存進庫裡會把別人的權杖存在這個帳號名下；
/// 回存只在切走那一刻、先核對過才做（見 `switch_impl`）。
/// 呼叫端要自己持有 `LOCK`（見 `auto_tick`），避免和切換同時寫檔。只比對與寫入檔案，權杖不進 log。
pub fn auto_sync(home: &Path) -> R<AutoOutcome> {
    let Some(_) = read_cred(home)? else { return Ok(AutoOutcome::Nothing) };
    let Some((frag, uuid)) = current_fragment(home)? else { return Ok(AutoOutcome::Nothing) };
    let Some(email) = email_of_fragment(&frag) else { return Ok(AutoOutcome::Nothing) };
    if saved_accounts(home).into_iter().any(|s| s.uuid == uuid || s.email == email) {
        return Ok(AutoOutcome::Nothing);
    }
    if cred_owner(home).is_some() {
        return Ok(AutoOutcome::Nothing);
    }
    save_current(home)?;
    Ok(AutoOutcome::Added(email))
}

// ---------- 登入檔被別的程式改寫（像 Orca）：回報實際是哪個帳號 ----------
pub(super) fn fingerprint(home: &Path) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    std::fs::read(cred_path(home)).ok().hash(&mut h);
    std::fs::read(cj_path(home)).ok().hash(&mut h);
    h.finish()
}

/// ASN 自己（切換、還原）寫進登入檔的是哪個帳號（以家目錄分開記）。不記指紋：Claude 開著時常改寫 .claude.json，
/// 切完到下一次背景檢查之間檔案多半已經不一樣了；只要帳號是 ASN 寫的那個、權杖也沒對到別的帳號，就不是別的程式換的
pub(super) static OWN_WRITE: std::sync::Mutex<Vec<(PathBuf, Option<String>)>> = std::sync::Mutex::new(Vec::new());

pub(super) fn mark_own_write(home: &Path) {
    let email = current_email(home);
    let mut v = OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    v.retain(|(p, _)| p != home);
    v.push((home.to_path_buf(), email));
}

/// 這次看到的帳號是不是 ASN 剛寫進去的那個；是就消掉這筆紀錄（只抵銷一次帳號變動）
pub(super) fn take_own_write(home: &Path, claimed: &Option<String>) -> bool {
    let mut v = OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(i) = v.iter().position(|(p, e)| p == home && e == claimed) else { return false };
    v.remove(i);
    true
}

/// 目前的權杖檔和庫裡哪一個帳號存的那份一模一樣（只在本機比對位元組，不連外）
pub(super) fn cred_owner(home: &Path) -> Option<String> {
    let cur = std::fs::read(cred_path(home)).ok()?;
    saved_accounts(home).into_iter().find(|s| std::fs::read(s.dir.join(CRED)).map(|b| b == cur).unwrap_or(false)).map(|s| s.email)
}

/// 外部改寫的偵測結果（只有 email，沒有權杖）
#[derive(Debug, PartialEq, Clone)]
pub struct ExternalChange {
    /// 權杖實際所屬的帳號（和庫裡某份權杖一模一樣才認得出來）
    pub actual: Option<String>,
    /// .claude.json 寫的帳號
    pub claimed: Option<String>,
}

/// 記著上一次看到的登入檔。只在本機比對檔案，不連外、不寫檔
#[derive(Default)]
pub struct Watch {
    pub(super) fp: Option<u64>,
    pub(super) email: Option<String>,
}

impl Watch {
    /// 登入檔和上次不同、不是 ASN 自己寫的，而且換了帳號（.claude.json 的帳號變了，或權杖其實是另一個帳號）才回報；
    /// Claude 自己換新權杖（帳號沒變、權杖認不出來）不算。第一次看到只記下來
    pub fn check(&mut self, home: &Path) -> Option<ExternalChange> {
        let fp = fingerprint(home);
        let claimed = current_email(home);
        let prev = self.fp.replace(fp);
        let prev_email = std::mem::replace(&mut self.email, claimed.clone());
        if prev.is_none() {
            // 第一次看到：ASN 在這之前切過的紀錄已經沒有可抵銷的對象，清掉免得之後少報一次
            OWN_WRITE.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| p != home);
            return None;
        }
        if prev == Some(fp) {
            return None;
        }
        let actual = cred_owner(home);
        let mismatch = actual.is_some() && actual != claimed;
        if !mismatch && prev_email != claimed && take_own_write(home, &claimed) {
            return None; // ASN 自己切的（之後 Claude 又改寫過 .claude.json 也一樣）
        }
        (prev_email != claimed || mismatch).then_some(ExternalChange { actual, claimed })
    }
}

impl ExternalChange {
    /// log 用的一句話（只有 email）
    pub fn line(&self) -> String {
        let c = self.claimed.as_deref().unwrap_or("（沒有帳號資訊）");
        match &self.actual {
            Some(a) if Some(a) == self.claimed.as_ref() => format!("登入檔被其他程式換過：現在是 {a}"),
            Some(a) => format!("登入檔被其他程式換過：權杖其實是 {a}，.claude.json 寫的是 {c}"),
            None => format!("登入檔被其他程式換過：.claude.json 寫的是 {c}，權杖認不出是哪個帳號"),
        }
    }
    pub fn outcome(&self) -> AutoOutcome {
        AutoOutcome::External(self.actual.clone().or_else(|| self.claimed.clone()).unwrap_or_default())
    }
}

/// 拿著 `lock` 做一次 `auto_sync`（背景工作傳進和切換、加入、刪除共用的那把 `LOCK`）
pub fn auto_tick(lock: &std::sync::Mutex<()>, home: &Path) -> R<AutoOutcome> {
    let _g = lock_on(lock, "auto_tick");
    auto_sync(home)
}

/// 防「登入到一半」誤存：Claude 登入新帳號時權杖檔和 .claude.json 不是同時寫好的，
/// 只在連續兩次檢查看到完全相同的內容時才動作（指紋只留在記憶體）。
#[derive(Default)]
pub struct Steady(pub(super) Option<u64>);

impl Steady {
    pub fn settled(&mut self, home: &Path) -> bool {
        let now = Some(fingerprint(home));
        let ok = self.0 == now;
        self.0 = now;
        ok
    }
}

pub const AUTO_FIRST: std::time::Duration = std::time::Duration::from_secs(15);

pub fn auto_every() -> std::time::Duration {
    std::time::Duration::from_millis(crate::env_ms("ASN_CLAUDE_AUTO_MS", 60_000))
}

/// 背景工作：先等 `first`，之後每 `every` 看一次 asn-me.json 的開關，開著就同步一次；有動作就叫 `on_event`
pub async fn auto_loop(data_dir: PathBuf, first: std::time::Duration, every: std::time::Duration, on_event: impl Fn(&AutoOutcome) + Send + 'static) {
    auto_loop_with(data_dir, first, every, claude_home, on_event, |l| elog!("{l}")).await
}

pub async fn auto_loop_with(
    data_dir: PathBuf,
    first: std::time::Duration,
    every: std::time::Duration,
    home_of: impl Fn() -> PathBuf + Clone + Send + 'static,
    on_event: impl Fn(&AutoOutcome) + Send + 'static,
    on_line: impl Fn(String) + Send + Sync + 'static,
) {
    tokio::time::sleep(first).await;
    let mut state = (Steady::default(), Watch::default());
    let mut last_err: Option<String> = None;
    let on_line = std::sync::Arc::new(on_line);
    loop {
        let dd = data_dir.clone();
        let home_of = home_of.clone();
        let line = on_line.clone();
        let (mut steady_in, mut watch_in) = std::mem::take(&mut state);
        let r = tokio::task::spawn_blocking(move || {
            // 固定開啟（擁有者 10-24：不再有開關，asn-me.json 寫什麼都當開）；經共用層唯讀讀取，不搬檔
            let on = crate::settings::me_flags(&dd).auto_add_claude;
            if !on {
                return (vec![], None, (steady_in, watch_in));
            }
            let home = home_of();
            let mut outs = vec![];
            let mut err = None;
            if steady_in.settled(&home) {
                let _g = lock_as("auto_loop");
                if let Some(x) = watch_in.check(&home) {
                    line(x.line());
                    outs.push(x.outcome());
                }
                drop(_g);
                match auto_tick(&LOCK, &home) {
                    Ok(AutoOutcome::Nothing) => {}
                    Err(e) => err = Some(e.to_string()),
                    Ok(o) => outs.push(o),
                }
            }
            (outs, err, (steady_in, watch_in))
        })
        .await;
        if let Ok((outs, err, st)) = r {
            state = st;
            if err != last_err {
                if let Some(e) = &err {
                    on_line(format!("帳號自動加入沒成功：{e}"));
                }
                last_err = err;
            }
            for out in &outs {
                if let AutoOutcome::Added(e) = out {
                    on_line(format!("已自動加入 {e}"));
                }
                on_event(out);
            }
        }
        tokio::time::sleep(every).await;
    }
}
