use super::pi_letters::{letter_seen, reports_letters, spool_letter};
use super::{BoxFut, Engine, EngineCtx, EngineEvent, LetterSeen};
use crate::bridge::roster::{valid_sid, Window, QUIET_MS};
use crate::names::PARTNER_NAME_MAX;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// 視窗登記檔多久內算有效（擴充每 60 秒寫一次；5 分鐘沒更新＝擴充停了或 pi 卡死）
pub const WINDOW_MAX_AGE_MS: u64 = 5 * 60 * 1000;
const WINDOW_MAX_BYTES: u64 = 16 * 1024;
/// 單封信內文上限（超過直接拒收，留在信箱）
pub const MAIL_MAX_BYTES: usize = 256 * 1024;
/// 一個視窗收件匣最多積幾封未處理（pi 沒在處理時不無限堆）
pub const INBOX_MAX_PENDING: usize = 200;
/// 離線視窗的收件匣保留多久（毫秒）
const SPOOL_KEEP_MS: u64 = 7 * 24 * 3600 * 1000;
/// 登記檔的 pid 已死多久後清掉（毫秒）
const DEAD_WINDOW_KEEP_MS: u64 = 24 * 3600 * 1000;

pub fn windows_dir(home: &Path) -> PathBuf {
    home.join(".asn").join("pi-windows")
}
pub fn inbox_dir(home: &Path) -> PathBuf {
    home.join(".asn").join("pi-inbox")
}

pub const STATE_SOURCE: &str = "pi-registry";
pub const USAGE_EXT: u64 = 3;
const ASKED_MAX: usize = 60;
pub const OLD_EXT_DETAIL: &str = "ASN 的 pi 擴充較舊，請更新";

fn clean_name(s: &str) -> String {
    let t: String = s.chars().map(|c| if c.is_control() { ' ' } else if c == '/' || c == '\\' { '-' } else { c }).collect();
    t.trim().chars().take(PARTNER_NAME_MAX).collect::<String>().trim().to_string()
}

pub(in crate::bridge) fn read_record(path: &Path) -> Option<Value> {
    if std::fs::metadata(path).ok()?.len() > WINDOW_MAX_BYTES {
        return None;
    }
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn parse_window(path: &Path, stem: &str, now_ms: u64, alive: &impl Fn(u32) -> bool) -> Option<Window> {
    let v = read_record(path)?;
    if v.get("sessionId").and_then(Value::as_str) != Some(stem) || v.get("engine").and_then(Value::as_str) != Some("pi") {
        return None;
    }
    let at = v.get("at").and_then(Value::as_u64)?;
    if now_ms.abs_diff(at) > WINDOW_MAX_AGE_MS {
        return None;
    }
    let pid = u32::try_from(v.get("pid").and_then(Value::as_u64)?).ok().filter(|p| *p != 0)?;
    if !alive(pid) {
        return None;
    }
    let name = clean_name(v.get("name").and_then(Value::as_str)?);
    if name.is_empty() {
        return None;
    }
    let asking = v.get("asking").filter(|a| a.is_object());
    let status = if asking.is_some() { "waiting" } else if v.get("state").and_then(Value::as_str) == Some("busy") { "busy" } else { super::pi_fail::status_of(&v).unwrap_or("idle") };
    let cwd = v.get("cwd").and_then(Value::as_str).unwrap_or("");
    let (context_pct, context_used, context_limit) = context_fields(&v);
    Some(Window {
        name,
        status: Some(status.into()),
        cwd: cwd.into(),
        pid,
        updated_at: at,
        session_id: Some(stem.to_string()),
        engine: "pi".into(),
        engine_label: None,
        no_fallback: false,
        cwd_label_override: None,
        detail: asking.map(asked).or_else(|| (v.get("ext").and_then(Value::as_u64).unwrap_or(0) < USAGE_EXT).then(|| OLD_EXT_DETAIL.to_string())),
        context_pct, context_used, context_limit, progress_at: v.get("progressAt").and_then(Value::as_u64).filter(|p| status == "busy" && now_ms.saturating_sub(*p) > QUIET_MS),
        mod_loaded: true,
        model: model_label(&v),
        hidden: None,
        kind: None,
        elevated: false,
        partner_id: None,
        worker_id: None,
    })
}

pub(crate) fn in_a_window(record: &Value) -> bool {
    record["mode"].as_str().is_none_or(|m| m == "tui")
}

pub(crate) fn running_tasks(home: &Path, sid: &str, now_ms: u64) -> Option<Vec<crate::launch::subagents::Running>> {
    let v = read_record(&windows_dir(home).join(format!("{sid}.json"))).filter(|v| v["sessionId"] == sid && v["ext"].as_u64().unwrap_or(0) >= super::pi_control::SELF_OPS_EXT && v["at"].as_u64().is_some_and(|at| now_ms.abs_diff(at) <= WINDOW_MAX_AGE_MS))?;
    let text = |t: &Value, k: &str| t[k].as_str().unwrap_or_default().to_string();
    Some(v["subagents"].as_array().into_iter().flatten().map(|t| crate::launch::subagents::Running { id: text(t, "id"), description: clean_line(&text(t, "name"), ASKED_MAX), kind: String::new() }).collect())
}

fn asked(asking: &Value) -> String {
    let title = clean_line(asking.get("title").and_then(Value::as_str).unwrap_or_default(), ASKED_MAX);
    if title.is_empty() { crate::i18n::text("zh-Hant", "pi.waits", &[]) } else { crate::i18n::text("zh-Hant", "pi.waits_for", &[("title", &title)]) }
}

fn clean_line(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(max).collect()
}

fn reads_tips(home: &Path, sid: &str) -> bool {
    read_record(&windows_dir(home).join(format!("{sid}.json"))).is_some_and(|v| v["tips"] == 1)
}

fn context_fields(v: &Value) -> (Option<u8>, Option<u64>, Option<u64>) {
    let used = v.get("contextUsed").and_then(Value::as_u64).filter(|n| *n > 0);
    let limit = v.get("contextLimit").and_then(Value::as_u64).filter(|n| *n > 0);
    match (used, limit) {
        (Some(used), Some(limit)) => (crate::bridge::roster::usage_pct(used, limit), Some(used), Some(limit)),
        _ => (None, None, None),
    }
}

fn usage_total(v: &Value) -> Option<crate::usage::FileTokens> {
    let o = v.get("usageTotal")?;
    let n = |k: &str| o.get(k).and_then(Value::as_u64);
    let t = crate::usage::FileTokens { input: n("input")?, output: n("output")?, cache_creation: n("cacheWrite")?, cache_read: n("cacheRead")? };
    (t.total() > 0 || t.cache_read > 0).then_some(t)
}

pub fn usage_totals(dir: &Path, windows: &[Window]) -> Vec<(String, Option<crate::usage::FileTokens>)> {
    windows
        .iter()
        .filter_map(|w| w.session_id.clone())
        .map(|sid| {
            let total = read_record(&dir.join(format!("{sid}.json"))).as_ref().and_then(usage_total);
            (sid, total)
        })
        .collect()
}

fn model_label(v: &Value) -> Option<String> {
    let clean = |k: &str| v.get(k).and_then(Value::as_str).map(|s| s.trim().chars().filter(|c| !c.is_control()).collect::<String>()).filter(|s| !s.is_empty());
    let model = clean("model")?;
    Some(match clean("provider") {
        Some(p) if p.chars().count() + 1 + model.chars().count() <= 60 => format!("{p}/{model}"),
        _ => model.chars().take(60).collect(),
    })
}

pub fn read_windows(dir: &Path, now_ms: u64, alive: impl Fn(u32) -> bool) -> Vec<Window> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<Window> = vec![];
    for e in rd.flatten() {
        let fname = e.file_name().to_string_lossy().to_string();
        let Some(stem) = fname.strip_suffix(".json") else { continue };
        if !valid_sid(stem) {
            continue;
        }
        if let Some(w) = parse_window(&e.path(), stem, now_ms, &alive) {
            out.push(w);
        }
    }
    out.sort_by(|a, b| a.session_id.cmp(&b.session_id));
    let mut taken: Vec<String> = vec![];
    for w in out.iter_mut() {
        if taken.contains(&w.name) {
            let renamed = clean_name(&format!("{}-{}", w.name, w.pid));
            w.name = renamed;
        }
        taken.push(w.name.clone());
    }
    out.sort_by(|a, b| a.name.cmp(&b.name).then(a.pid.cmp(&b.pid)));
    out
}

pub(super) fn valid_mail_id(id: &str) -> bool {
    valid_sid(id)
}

pub fn write_inbox(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    if valid_sid(sid) && valid_mail_id(id) && text.len() <= MAIL_MAX_BYTES && inbox_dir(home).join(sid).join("done").join(format!("{id}.json")).exists() {
        return Ok(());
    }
    write_inbox_file(home, sid, id, text.len(), plain(id, to, text, now_ms))
}

pub(super) fn write_inbox_file(home: &Path, sid: &str, id: &str, size: usize, entry: Value) -> Result<(), String> {
    if !valid_sid(sid) || !valid_mail_id(id) {
        return Err(crate::i18n::text("zh-Hant", "mail.letter_incomplete", &[]));
    }
    if size > MAIL_MAX_BYTES {
        return Err("信太大，pi 收件匣不收".into());
    }
    let dir = inbox_dir(home).join(sid);
    let held = held_now();
    let place = if held.contains(&dir) { dir.join(HELD_DIR) } else { dir };
    spool(&place, id, &entry)
}

fn plain(id: &str, to: &str, text: &str, now_ms: u64) -> Value {
    json!({ "v": 1, "id": id, "to": to, "text": text, "at": now_ms })
}

pub fn write_past_hold(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    spool(&inbox_dir(home).join(sid), id, &plain(id, to, text, now_ms))
}

fn spool(dir: &Path, id: &str, entry: &Value) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("建立收件匣失敗：{e}"))?;
    let pending = waiting_mail(dir).map_or(0, |m| m.len());
    let target = dir.join(format!("{id}.json"));
    if pending >= INBOX_MAX_PENDING && !target.exists() {
        return Err(format!("pi 收件匣已積 {pending} 封未處理"));
    }
    crate::settings::atomic::write(&target, entry.to_string().as_bytes(), crate::settings::atomic::QUEUE).map_err(|e| format!("寫入收件匣失敗：{e}"))
}

static HELD: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());
const HELD_DIR: &str = "held";
const NEXT_FILE: &str = "next";
const MOVED_FILE: &str = "moved";
const MOVES_MAX: usize = 8;

fn held_now() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    HELD.lock().unwrap_or_else(|e| e.into_inner())
}

fn waiting_mail(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    match std::fs::read_dir(dir) {
        Ok(rd) => Ok(rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "json")).collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}

fn move_mail(from: &Path, to: &Path) -> std::io::Result<usize> {
    let mail = waiting_mail(from)?;
    if !mail.is_empty() {
        std::fs::create_dir_all(to)?;
    }
    for m in &mail {
        std::fs::rename(m, to.join(m.file_name().unwrap_or_default()))?;
    }
    Ok(mail.len())
}

pub fn hold_inbox(home: &Path, sid: &str) -> std::io::Result<usize> {
    let dir = inbox_dir(home).join(sid);
    let mut held = held_now();
    if !held.contains(&dir) {
        held.push(dir.clone());
    }
    move_mail(&dir, &dir.join(HELD_DIR))
}

pub fn release_inbox(home: &Path, sid: &str) {
    let dir = inbox_dir(home).join(sid);
    held_now().retain(|h| *h != dir);
}

pub fn mail_goes_to(home: &Path, sid: &str, next: Option<&str>) -> std::io::Result<()> {
    let file = inbox_dir(home).join(sid).join(NEXT_FILE);
    match next {
        Some(next) => crate::settings::atomic::write(&file, next.as_bytes(), crate::settings::atomic::STATE).map_err(|e| std::io::Error::other(e.to_string())),
        None => crate::settings::atomic::remove(&file),
    }
}

pub fn drop_mail(home: &Path, sid: &str, id: &str) -> std::io::Result<()> {
    crate::settings::atomic::remove(&inbox_dir(home).join(sid).join(format!("{id}.json")))
}

pub fn settle_held(home: &Path, online: impl Fn(&str) -> bool) -> std::io::Result<usize> {
    let Ok(rd) = std::fs::read_dir(inbox_dir(home)) else { return Ok(0) };
    let held = held_now();
    let mut moved = 0;
    for dir in rd.flatten().map(|e| e.path()).filter(|d| d.join(HELD_DIR).is_dir() && !held.contains(d)) {
        let own = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
        let next = std::fs::read_to_string(dir.join(NEXT_FILE)).ok().filter(|n| valid_sid(n));
        let Some(to) = next.into_iter().chain([own.clone()]).find(|s| online(s)) else { continue };
        if to != own {
            crate::settings::atomic::write(&dir.join(MOVED_FILE), to.as_bytes(), crate::settings::atomic::STATE).map_err(|e| std::io::Error::other(e.to_string()))?;
        }
        moved += move_mail(&dir.join(HELD_DIR), &inbox_dir(home).join(to))?;
        std::fs::remove_dir_all(dir.join(HELD_DIR))?;
        crate::settings::atomic::remove(&dir.join(NEXT_FILE))?;
    }
    Ok(moved)
}

pub(super) fn where_letter<T>(home: &Path, sid: &str, id: &str, look: impl FnOnce(&str, PathBuf, bool) -> T) -> T {
    let held = held_now();
    let name = format!("{id}.json");
    let mut at = sid.to_string();
    for _ in 0..MOVES_MAX {
        let dir = inbox_dir(home).join(&at);
        let aside = dir.join(HELD_DIR).join(&name);
        if aside.exists() {
            return look(&at, aside, held.contains(&dir));
        }
        let next = std::fs::read_to_string(dir.join(MOVED_FILE)).ok().filter(|n| valid_sid(n));
        match next.filter(|_| !dir.join(&name).exists() && !dir.join("done").join(&name).exists()) {
            Some(next) => at = next,
            None => break,
        }
    }
    let spool = inbox_dir(home).join(&at).join(&name);
    look(&at, spool, false)
}

fn settle_online(home: &Path, now_ms: u64) {
    static FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let online = |sid: &str| read_windows(&windows_dir(home), now_ms, crate::heartbeat::pid_alive).iter().any(|w| w.session_id.as_deref() == Some(sid));
    let moved = settle_held(home, online);
    let before = FAILED.swap(moved.is_err(), std::sync::atomic::Ordering::SeqCst);
    match moved {
        Ok(0) => {}
        Ok(n) => elog!("[pi] 換班時先留著的 {n} 封信放回收件匣了"),
        Err(e) if !before => elog!("[pi] 換班時先留著的信還搬不回收件匣，會一直再試：{e}"),
        Err(_) => {}
    }
}

pub fn cleanup(home: &Path, now_ms: u64, alive: impl Fn(u32) -> bool) -> usize {
    let (wd, ib) = (windows_dir(home), inbox_dir(home));
    let mut n = 0;
    let mut live: Vec<String> = vec![];
    if let Ok(rd) = std::fs::read_dir(&wd) {
        for e in rd.flatten() {
            let fname = e.file_name().to_string_lossy().to_string();
            let Some(stem) = fname.strip_suffix(".json") else { continue };
            if !valid_sid(stem) {
                continue;
            }
            let v: Option<Value> = std::fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str(&t).ok());
            let (at, pid) = v.as_ref().map(|v| (v.get("at").and_then(Value::as_u64).unwrap_or(0), v.get("pid").and_then(Value::as_u64).unwrap_or(0) as u32)).unwrap_or((0, 0));
            if v.is_some() && (alive(pid) || now_ms.saturating_sub(at) <= DEAD_WINDOW_KEEP_MS) {
                live.push(stem.to_string());
            } else if v.is_some() && std::fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    if let Ok(rd) = std::fs::read_dir(&ib) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !valid_sid(&name) || live.contains(&name) || !e.path().is_dir() {
                continue;
            }
            let age = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
            if age > SPOOL_KEEP_MS && std::fs::remove_dir_all(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    n
}

pub struct PiEngine {
    ctx: EngineCtx,
    home: PathBuf,
    told: std::sync::Mutex<std::collections::HashSet<crate::bridge::mail_id::MailId>>,
}

impl PiEngine {
    pub fn new(ctx: EngineCtx) -> PiEngine {
        let home = ctx.home.clone();
        PiEngine { ctx, home, told: Default::default() }
    }
    fn now() -> u64 {
        crate::heartbeat::now_ms()
    }
    fn named_window(&self, to: &str) -> Result<(String, u32), String> {
        let ws = read_windows(&windows_dir(&self.home), PiEngine::now(), crate::heartbeat::pid_alive);
        let w = ws.iter().find(|w| w.name == to).ok_or_else(|| format!("pi 視窗「{to}」不在線"))?;
        Ok((w.session_id.clone().ok_or("pi 視窗還沒準備好收信")?, w.pid))
    }
    fn readable<'a>(&self, sid: &str, text: &'a str) -> std::borrow::Cow<'a, str> {
        let old = (!reads_tips(&self.home, sid)).then(|| crate::bridge::mail::tips::for_old_pi(text)).flatten();
        old.map_or(text.into(), Into::into)
    }
    fn handed(&self, id: &str, to: &str) {
        self.ctx.log(format!("pi: mail id={id} spooled for {to}"));
        if self.ctx.events.send(EngineEvent::Sent(id.to_string())).is_err() {
            self.ctx.log(format!("pi: mail id={id} spooled, but nobody is listening for it"));
        }
    }
}

pub(super) fn wrote_it(pid: u32, at: u64) -> bool {
    crate::heartbeat::pid_alive(pid) && crate::heartbeat::process_started_ms(pid).is_none_or(|born| born <= at.saturating_add(2_000))
}

pub fn owner_ask_note() -> Option<&'static str> {
    Some("要請擁有者決定時可以用選項框（電腦與手機都會顯示；沒人按時你會一直停在那一步），")
}

impl Engine for PiEngine {
    fn id(&self) -> &'static str {
        "pi"
    }
    fn start(&self) {}
    fn stop(&self) {}
    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        let home = self.home.clone();
        Box::pin(async move {
            let ws = tokio::task::spawn_blocking(move || {
                let now = PiEngine::now();
                cleanup(&home, now, crate::heartbeat::pid_alive);
                settle_online(&home, now);
                let ws = read_windows(&windows_dir(&home), now, crate::heartbeat::pid_alive);
                crate::bridge::usage_totals::pi::set_totals(usage_totals(&windows_dir(&home), &ws));
                ws
            })
            .await
            .ok()?;
            let dir = windows_dir(&self.home);
            let failed = super::pi_fail::fresh(&ws, |w| read_record(&dir.join(format!("{}.json", w.session_id.as_deref()?))), &mut self.told.lock().unwrap());
            for (id, why) in failed {
                self.ctx.log(format!("pi: turn failed for mail id={id}"));
                if self.ctx.events.send(EngineEvent::Fail(id, why)).is_err() {
                    break;
                }
            }
            Some(ws)
        })
    }
    fn deliver(&self, id: &str, to: &str, text: &str) -> Result<(), String> {
        let sid = self.named_window(to)?.0;
        write_inbox(&self.home, &sid, id, to, &self.readable(&sid, text), PiEngine::now())?;
        self.handed(id, to);
        Ok(())
    }
    fn deliver_followed(&self, id: &str, to: &str, text: &str) -> Option<Result<(String, u32), String>> {
        let (sid, pid) = self.named_window(to).ok().filter(|(sid, _)| reports_letters(&self.home, sid))?;
        if matches!(self.letter_seen(&sid, id), None | Some(LetterSeen::Cut)) {
            if let Err(why) = spool_letter(&self.home, &sid, id, to, &self.readable(&sid, text), PiEngine::now()) {
                return Some(Err(why));
            }
        }
        self.handed(id, to);
        Some(Ok((sid, pid)))
    }
    fn letter_seen(&self, sid: &str, id: &str) -> Option<LetterSeen> {
        let ws = read_windows(&windows_dir(&self.home), PiEngine::now(), crate::heartbeat::pid_alive);
        letter_seen(&self.home, sid, id, |sid| ws.iter().any(|w| w.session_id.as_deref() == Some(sid)), wrote_it)
    }
}

#[cfg(test)]
#[path = "pi/reading_1917_tests.rs"]
mod reading_1917_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    fn put_window(home: &Path, sid: &str, name: &str, pid: u32, state: &str, at: u64) {
        let d = windows_dir(home);
        std::fs::create_dir_all(&d).unwrap();
        let v = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": name, "pid": pid, "cwd": "D:/g/x", "state": state, "at": at });
        std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
    }
    fn home() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }
    const ID: &str = "11111111-1111-4111-8111-111111111111";

    #[test]
    fn 名單_登記檔的_provider_加_model_合成提供者斜線模型_放進_model() {
        let h = home();
        let d = windows_dir(h.path());
        std::fs::create_dir_all(&d).unwrap();
        let w = |sid: &str, extra: serde_json::Value| {
            let mut v = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": sid, "pid": 7, "cwd": "D:/g/x", "state": "idle", "at": NOW });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
        };
        let s = |n: u8| format!("{n:08}-1111-4111-8111-111111111111");
        w(&s(1), json!({ "model": "claude-sonnet-4", "provider": "anthropic" }));
        w(&s(2), json!({ "model": "gpt-5" }));
        w(&s(3), json!({ "model": "m".repeat(70), "provider": "p" }));
        w(&s(4), json!({}));
        let ws = read_windows(&windows_dir(h.path()), NOW, |_| true);
        let by = |sid: String| ws.iter().find(|x| x.session_id.as_deref() == Some(sid.as_str())).unwrap().model.clone();
        assert_eq!(by(s(1)).as_deref(), Some("anthropic/claude-sonnet-4"));
        assert_eq!(by(s(2)).as_deref(), Some("gpt-5"), "沒有提供者就只放模型");
        assert_eq!(by(s(3)).unwrap().chars().count(), 60, "太長就只留模型並截到 60 字");
        assert_eq!(by(s(4)), None, "沒有模型就不帶");
    }

    #[test]
    fn pi_名單帶內容用量_2760_登記檔的_contextUsed_contextLimit_進共用欄位_讀不到維持沒有() {
        let h = home();
        let d = windows_dir(h.path());
        std::fs::create_dir_all(&d).unwrap();
        let w = |sid: &str, extra: serde_json::Value| {
            let mut v = json!({ "v": 1, "engine": "pi", "ext": 2, "sessionId": sid, "name": sid, "pid": 7, "cwd": "D:/g/x", "state": "idle", "at": NOW });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
        };
        w("used", json!({ "ext": 3, "contextUsed": 100000, "contextLimit": 200000 }));
        w("over", json!({ "contextUsed": 250000, "contextLimit": 200000 }));
        w("none", json!({}));
        w("zero", json!({ "contextUsed": 0, "contextLimit": 200000 }));
        w("nolimit", json!({ "contextUsed": 100000, "contextLimit": 0 }));
        let ws = read_windows(&windows_dir(h.path()), NOW, |_| true);
        let by = |sid: &str| ws.iter().find(|x| x.session_id.as_deref() == Some(sid)).unwrap();
        assert_eq!((by("used").context_pct, by("used").context_used, by("used").context_limit), (Some(50), Some(100000), Some(200000)));
        assert_eq!(by("over").context_pct, Some(100), "超過上限夾在 100");
        assert_eq!(by("used").detail, None, "ext 3 不提醒更新");
        assert_eq!(by("none").detail.as_deref(), Some(OLD_EXT_DETAIL), "ext 2 提醒更新，用量欄才不會靜靜空著");
        for sid in ["none", "zero", "nolimit"] {
            assert_eq!((by(sid).context_pct, by(sid).context_used, by(sid).context_limit), (None, None, None), "{sid} 讀不到維持沒有、不放 0");
        }
        let agents = crate::bridge::roster::roster_body(&ws, None, Value::Null)["agents"].as_array().unwrap().clone();
        assert_eq!(agents.iter().filter(|a| a["context_pct"] == 50 && a["context_used"] == 100000 && a["context_limit"] == 200000).count(), 1, "{agents:?}");
        assert_eq!(agents.iter().filter(|a| a.get("context_pct").is_none() && a.get("context_used").is_none() && a.get("context_limit").is_none()).count(), 3, "{agents:?}");
    }

    #[test]
    fn pi_內容用量壞值_2760_字串_null_浮點_負數_只給一欄都維持沒有_整數照算() {
        assert_eq!(context_fields(&json!({ "contextUsed": 50000, "contextLimit": 200000 })), (Some(25), Some(50000), Some(200000)));
        assert_eq!(context_fields(&json!({ "contextUsed": 1000, "contextLimit": 200000 })), (Some(1), Some(1000), Some(200000)), "0.5% 四捨五入成 1%");
        assert_eq!(context_fields(&json!({ "contextUsed": 1, "contextLimit": 200000 })), (Some(0), Some(1), Some(200000)), "真的接近 0% 就是 0%，數字照給，不是讀不到");
        for bad in [
            json!({ "contextUsed": "100000", "contextLimit": 200000 }),
            json!({ "contextUsed": 100000, "contextLimit": "200000" }),
            json!({ "contextUsed": null, "contextLimit": 200000 }),
            json!({ "contextUsed": 100000, "contextLimit": null }),
            json!({ "contextUsed": 100000.0, "contextLimit": 200000 }),
            json!({ "contextUsed": 100000, "contextLimit": 200000.5 }),
            json!({ "contextUsed": -1, "contextLimit": 200000 }),
            json!({ "contextUsed": 100000, "contextLimit": -200000 }),
            json!({ "contextUsed": true, "contextLimit": 200000 }),
            json!({ "contextUsed": [100000], "contextLimit": 200000 }),
            json!({ "contextUsed": 100000 }),
            json!({ "contextLimit": 200000 }),
            json!({ "contextUsed": 1e300, "contextLimit": 200000 }),
        ] {
            assert_eq!(context_fields(&bad), (None, None, None), "{bad} 讀不到維持沒有、不放 0");
        }
    }

    #[test]
    fn 名單_有效的登記檔變成_pi_視窗_忙碌閒置照狀態() {
        let h = home();
        put_window(h.path(), "s1", "pi-a", 100, "idle", NOW - 1000);
        put_window(h.path(), "s2", "pi-b", 200, "busy", NOW);
        let ws = read_windows(&windows_dir(h.path()), NOW, |_| true);
        assert_eq!(ws.len(), 2);
        assert_eq!((ws[0].name.as_str(), ws[0].engine.as_str(), ws[0].status.as_deref(), ws[0].pid), ("pi-a", "pi", Some("idle"), 100));
        assert_eq!(ws[1].status.as_deref(), Some("busy"));
        assert_eq!(ws[0].session_id.as_deref(), Some("s1"));
    }

    #[test]
    fn 名單_過期_程序已死_壞檔_檔名不符_引擎不符_一律不收() {
        let h = home();
        put_window(h.path(), "old", "pi-old", 1, "idle", NOW - WINDOW_MAX_AGE_MS - 1);
        put_window(h.path(), "dead", "pi-dead", 2, "idle", NOW);
        put_window(h.path(), "ok", "pi-ok", 3, "idle", NOW);
        let d = windows_dir(h.path());
        std::fs::write(d.join("bad.json"), "{壞").unwrap();
        std::fs::write(d.join("liar.json"), json!({"engine":"pi","sessionId":"other","name":"x","pid":3,"at":NOW}).to_string()).unwrap();
        std::fs::write(d.join("claude.json"), json!({"engine":"claude","sessionId":"claude","name":"x","pid":3,"at":NOW}).to_string()).unwrap();
        std::fs::write(d.join("big.json"), "x".repeat(20 * 1024)).unwrap();
        let ws = read_windows(&d, NOW, |p| p != 2);
        assert_eq!(ws.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), vec!["pi-ok"]);
        assert!(read_windows(&h.path().join("nope"), NOW, |_| true).is_empty(), "資料夾不存在＝沒有視窗");
    }

    #[test]
    fn 名單_名字重複的後者加_pid_不會一名對兩人() {
        let h = home();
        put_window(h.path(), "a", "同名", 10, "idle", NOW);
        put_window(h.path(), "b", "同名", 20, "idle", NOW);
        put_window(h.path(), "c", "含/斜線\n", 30, "idle", NOW);
        let ws = read_windows(&windows_dir(h.path()), NOW, |_| true);
        let names: Vec<&str> = ws.iter().map(|w| w.name.as_str()).collect();
        assert!(names.contains(&"同名") && names.contains(&"同名-20"), "{names:?}");
        assert!(names.contains(&"含-斜線"), "{names:?}");
    }

    #[test]
    fn 投遞_原子寫入收件檔_內容完整_同編號覆蓋不變兩封() {
        let h = home();
        write_inbox(h.path(), "s1", ID, "pi-a", "[RELAY 來信] id=1\n內文", NOW).unwrap();
        write_inbox(h.path(), "s1", ID, "pi-a", "[RELAY 來信] id=1\n內文v2", NOW + 1).unwrap();
        let dir = inbox_dir(h.path()).join("s1");
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert_eq!(names, vec![format!("{ID}.json")], "沒有暫存檔殘留、沒有重複");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{ID}.json"))).unwrap()).unwrap();
        assert_eq!((v["id"].as_str(), v["to"].as_str(), v["text"].as_str(), v["v"].as_u64()), (Some(ID), Some("pi-a"), Some("[RELAY 來信] id=1\n內文v2"), Some(1)));
    }

    #[test]
    fn 投遞_已處理過done的編號不再寫_壞編號_過大_積壓過多都拒絕() {
        let h = home();
        let done = inbox_dir(h.path()).join("s1").join("done");
        std::fs::create_dir_all(&done).unwrap();
        std::fs::write(done.join(format!("{ID}.json")), "{}").unwrap();
        write_inbox(h.path(), "s1", ID, "pi-a", "x", NOW).unwrap();
        assert!(!inbox_dir(h.path()).join("s1").join(format!("{ID}.json")).exists(), "已處理過的不重寫");
        assert!(write_inbox(h.path(), "../s", ID, "p", "x", NOW).is_err());
        assert!(write_inbox(h.path(), "s1", "../x", "p", "x", NOW).is_err());
        assert!(write_inbox(h.path(), "s1", "a.b", "p", "x", NOW).is_err());
        assert!(write_inbox(h.path(), "s1", "big", "p", &"x".repeat(MAIL_MAX_BYTES + 1), NOW).is_err());
        for i in 0..INBOX_MAX_PENDING {
            write_inbox(h.path(), "s2", &format!("m{i}"), "p", "x", NOW).unwrap();
        }
        assert!(write_inbox(h.path(), "s2", "extra", "p", "x", NOW).is_err(), "積壓過多拒收");
        write_inbox(h.path(), "s2", "m0", "p", "改寫", NOW).unwrap(); // 已存在的編號仍可覆蓋
    }

    #[test]
    fn 清理_死掉超過一天的登記檔與沒人用的舊收件匣被刪_活的不動() {
        let h = home();
        put_window(h.path(), "live", "pi-live", 1, "idle", NOW);
        put_window(h.path(), "deadold", "pi-x", 2, "idle", NOW - DEAD_WINDOW_KEEP_MS - 1);
        put_window(h.path(), "deadnew", "pi-y", 2, "idle", NOW - 1000);
        write_inbox(h.path(), "live", ID, "p", "x", NOW).unwrap();
        write_inbox(h.path(), "orphan", ID, "p", "x", NOW).unwrap();
        // 孤兒收件匣不夠舊：不刪
        assert_eq!(cleanup(h.path(), NOW, |p| p == 1), 1, "只刪 deadold");
        assert!(windows_dir(h.path()).join("live.json").exists() && windows_dir(h.path()).join("deadnew.json").exists());
        assert!(!windows_dir(h.path()).join("deadold.json").exists());
        assert!(inbox_dir(h.path()).join("orphan").exists(), "新的孤兒收件匣先留著");
    }
}
