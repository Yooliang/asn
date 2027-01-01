use super::slash_wait::{dialog_text, moved_text, MODEL_UNSURE};
use super::*;
use crate::letter_post::{post_letter, Way};

const LOCAL_MOD_WAIT_MS: u64 = 100_000;
pub(super) const LATE_RESTORE_POLL_MS: u64 = 500;
pub(super) const LATE_RESTORE_MAX_MS: u64 = 60 * 60 * 1000;

pub(crate) fn local_wait_ms(env_wait_ms: u64) -> u64 {
    env_wait_ms.min(LOCAL_MOD_WAIT_MS)
}

pub(crate) fn ask_id(mail_id: &str, given: u64) -> String {
    format!("{mail_id}@{given}")
}

fn mail_of_ask(ask: &str) -> &str {
    ask.split_once('@').map_or(ask, |(mail_id, _)| mail_id)
}

pub(super) fn model_wait_text(wait_ms: u64) -> String {
    format!("等了 {} 還沒收到回報，模型可能還沒換。Claude 可能正在問你要不要切換，請到那個視窗回答；按了同意之後仍會換。沒看到確認框，就是視窗還在忙，這次沒換。", wait_text(wait_ms))
}

const EFFORT_MIN_WAIT_MS: u64 = 10_000;

fn effort_no_reply() -> String {
    crate::i18n::text("zh-Hant", "partner.effort_no_reply", &[])
}

pub(super) fn effort_left_text(model: Option<&str>, why: &str) -> String {
    model.map_or_else(|| why.to_string(), |m| format!("模型已換成 {m}，但是{why}"))
}

pub(super) fn switched_result(mut window: Value, model: Option<&str>, effort: Option<&str>) -> Value {
    for (key, value) in [("model", model), ("effort", effort)] {
        if let Some(v) = value {
            window[key] = json!(v);
        }
    }
    window
}

pub(super) fn effort_verdict(level: &str, said: &str) -> Result<(), String> {
    let flat = said.split_whitespace().collect::<Vec<_>>().join(" ");
    let low = flat.to_lowercase();
    if ["not applied", "overrides", "couldn't set effort", "isn't used on"].iter().any(|no| low.contains(no)) {
        return Err(format!("思考強度沒換：{}", clean(&flat, 200)));
    }
    let set_to = low.split("set effort level to ").nth(1).map(|rest| rest.chars().take_while(char::is_ascii_alphanumeric).collect::<String>());
    if set_to.as_deref() == Some(level) {
        return Ok(());
    }
    Err(format!("看不出思考強度有沒有換成，Claude 說：{}", clean(&flat, 200)))
}

pub(crate) const LOCAL_BUSY_MODEL: &str = "這位夥伴還有別的操作在做（遠端操作、斜線指令或喚醒），模型沒換；等它做完再切換";

type SettingsObj = serde_json::Map<String, Value>;

#[derive(Clone, Copy, PartialEq)]
enum DefaultKind {
    Model,
    Effort,
}

impl DefaultKind {
    fn keys(self) -> &'static [&'static str] {
        match self {
            DefaultKind::Model => &["model"],
            DefaultKind::Effort => &["effortLevel", "modelSettings"],
        }
    }

    fn label(self) -> &'static str {
        match self {
            DefaultKind::Model => "整台預設模型",
            DefaultKind::Effort => "整台預設思考強度",
        }
    }

    fn put_back(self, now: &mut SettingsObj, before: &SettingsObj) {
        match self {
            DefaultKind::Model => put_back_key(now, before, "model"),
            DefaultKind::Effort => {
                put_back_key(now, before, "effortLevel");
                put_back_model_efforts(now, before);
            }
        }
    }
}

#[derive(Clone)]
pub(super) struct KeptDefaults {
    kind: DefaultKind,
    files: Vec<(std::path::PathBuf, bool, SettingsObj)>,
}

fn put_back_key(now: &mut SettingsObj, before: &SettingsObj, key: &str) {
    match before.get(key) {
        Some(v) => { now.insert(key.into(), v.clone()); }
        None => { now.remove(key); }
    }
}

fn put_back_model_efforts(now: &mut SettingsObj, before: &SettingsObj) {
    let empty = SettingsObj::new();
    let old = before.get("modelSettings").and_then(Value::as_object).unwrap_or(&empty);
    let Some(models) = now.get_mut("modelSettings").and_then(Value::as_object_mut) else { return };
    models.retain(|name, entry| {
        let Some(entry) = entry.as_object_mut() else { return true };
        let was = old.get(name).and_then(Value::as_object);
        put_back_key(entry, was.unwrap_or(&empty), "effortLevel");
        was.is_some() || !entry.is_empty()
    });
    if models.is_empty() && !before.contains_key("modelSettings") {
        now.remove("modelSettings");
    }
}

fn read_settings_obj(file: &std::path::Path) -> Result<Option<SettingsObj>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("讀不到設定檔 {}：{e}", file.display())),
    };
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Ok(Some(SettingsObj::new()));
    }
    let v: Value = serde_json::from_str(text).map_err(|e| format!("設定檔不是完整 JSON {}：{e}", file.display()))?;
    match v {
        Value::Object(obj) => Ok(Some(obj)),
        _ => Err(format!("設定檔不是物件 {}", file.display())),
    }
}

pub(super) fn keep_default_model(files: &crate::claude_dirs::Dirs, log: &BridgeLog) -> KeptDefaults {
    keep_defaults(DefaultKind::Model, files, log)
}

pub(super) fn keep_default_effort(files: &crate::claude_dirs::Dirs, log: &BridgeLog) -> KeptDefaults {
    keep_defaults(DefaultKind::Effort, files, log)
}

fn keep_defaults(kind: DefaultKind, files: &crate::claude_dirs::Dirs, log: &BridgeLog) -> KeptDefaults {
    let files = files.iter().filter_map(|f| match read_settings_obj(f) {
        Ok(None) => Some((f.clone(), false, SettingsObj::new())),
        Ok(Some(mut v)) => { v.retain(|k, _| kind.keys().contains(&k.as_str())); Some((f.clone(), true, v)) }
        Err(e) => { log.line(&format!("model: {}這次不還原，{e}", kind.label())); None }
    }).collect();
    KeptDefaults { kind, files }
}

pub(super) fn restore_when_late_result(status: std::path::PathBuf, sid: String, id: String, kept: KeptDefaults, log: Arc<BridgeLog>, poll: std::time::Duration, max: std::time::Duration) {
    let started = std::time::Instant::now();
    while started.elapsed() < max {
        std::thread::sleep(poll);
        let Ok(text) = std::fs::read_to_string(&status) else {
            if !status.exists() {
                return;
            }
            continue;
        };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        if v.get("sessionId").and_then(Value::as_str) != Some(sid.as_str()) || v.get("detail").and_then(Value::as_str).map(str::trim) == Some(roster::MOD_ENDED_DETAIL) {
            return;
        }
        if let Some(c) = v.get("control").filter(|c| c.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            let said_no = c.get("ok").and_then(Value::as_bool) == Some(false) && c.get("detail").and_then(Value::as_str).is_some_and(|d| d.contains("沒有切換模型") && !d.contains("無法確認"));
            if said_no {
                log.line(&format!("model: 等不到回報之後外掛說 {id} 沒有切換，不再動{}", kept.kind.label()));
                return;
            }
            log.line(&format!("model: 等不到回報之後外掛才回報 {id}，再把{}還原一次", kept.kind.label()));
            kept.restore(&log);
            return;
        }
    }
}

impl KeptDefaults {
    pub(super) fn restore(self, log: &BridgeLog) {
        let label = self.kind.label();
        for (file, existed, before) in self.files {
            let mut obj = match read_settings_obj(&file) {
                Ok(Some(obj)) => obj,
                Ok(None) if !existed => continue,
                Ok(None) => { log.line(&format!("model: 還原{label}時設定檔不見了 {}，不動它", file.display())); continue; }
                Err(e) => { log.line(&format!("model: 還原{label}時{e}，不動它")); continue; }
            };
            let now = obj.clone();
            self.kind.put_back(&mut obj, &before);
            if obj == now {
                continue;
            }
            let body = match serde_json::to_string_pretty(&Value::Object(obj)) {
                Ok(body) => body,
                Err(e) => { log.line(&format!("model: 還原{label}時組不出設定內容 {}：{e}", file.display())); continue; }
            };
            if let Err(e) = crate::settings::atomic::write(&file, body.as_bytes(), crate::settings::atomic::SETTINGS) {
                log.line(&format!("model: {label}寫不回設定檔 {}：{e}", file.display()));
            }
        }
    }
}

impl PartnerOps {
    pub(super) fn mod_status(&self, sid: &str) -> Option<Value> {
        if !roster::valid_sid(sid) {
            return None;
        }
        let path = self.dirs.status.join(format!("{sid}.json"));
        if std::fs::metadata(&path).ok()?.len() > 16 * 1024 {
            return None;
        }
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
        if v.get("sessionId").and_then(Value::as_str) != Some(sid) {
            return None;
        }
        let at = v.get("at").and_then(Value::as_u64)?;
        if self.env.now_ms().abs_diff(at) > roster::MOD_STATUS_MAX_AGE_MS {
            return None;
        }
        if v.get("detail").and_then(Value::as_str).map(str::trim) == Some(roster::MOD_ENDED_DETAIL) {
            return None;
        }
        Some(v)
    }

    /// 控制用途的外掛判斷：狀態檔存在、完整、sessionId 相符、沒標結束；新鮮度不設限，
    /// 但過期的必須該視窗的程序還活著（pid 為 0 或已死＝不算）。
    pub(super) fn mod_live(&self, sid: &str, pid: u32) -> Option<ModLive> {
        match self.read_status(sid, pid) {
            StatusRead::Live(l) => Some(l),
            StatusRead::Torn | StatusRead::Gone => None,
        }
    }

    /// 讀一次狀態檔就判斷完。「外掛在不在」和「是不是寫到一半」不能分兩次讀：
    /// 第一次讀到半份、第二次讀到已寫完的完整內容時，會把正常的外掛誤判成沒了（#735）
    pub(super) fn read_status(&self, sid: &str, pid: u32) -> StatusRead {
        if !roster::valid_sid(sid) {
            return StatusRead::Gone;
        }
        let path = self.dirs.status.join(format!("{sid}.json"));
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(_) => return if path.exists() { StatusRead::Torn } else { StatusRead::Gone }, // Windows 上寫入中可能讀不到
        };
        if text.len() > 16 * 1024 {
            return StatusRead::Gone;
        }
        let Ok(v) = serde_json::from_str::<Value>(&text) else {
            return StatusRead::Torn;
        };
        if v.get("sessionId").and_then(Value::as_str) != Some(sid) {
            return StatusRead::Gone;
        }
        let Some(at) = v.get("at").and_then(Value::as_u64) else {
            return StatusRead::Gone;
        };
        if v.get("detail").and_then(Value::as_str).map(str::trim) == Some(roster::MOD_ENDED_DETAIL) {
            return StatusRead::Gone;
        }
        let fresh = self.env.now_ms().abs_diff(at) <= roster::MOD_STATUS_MAX_AGE_MS;
        if !fresh && (pid == 0 || !self.env.os().alive(pid)) {
            return StatusRead::Gone;
        }
        StatusRead::Live(ModLive { status: v, fresh })
    }

    pub(super) fn await_control(&self, sid: &str, pid: u32, id: &str, probe_at: Option<u64>, stop: &mut dyn FnMut() -> bool) -> Awaited {
        self.await_control_until(self.env.mod_wait_ms(), false, sid, pid, id, probe_at, &mut || {}, stop)
    }

    pub(super) fn await_control_within(&self, wait_ms: u64, keep_on_timeout: bool, sid: &str, pid: u32, id: &str, probe_at: Option<u64>, on_slow: &mut dyn FnMut()) -> Awaited {
        self.await_control_until(wait_ms, keep_on_timeout, sid, pid, id, probe_at, on_slow, &mut || false)
    }

    #[allow(clippy::too_many_arguments)]
    fn await_control_until(&self, wait_ms: u64, keep_on_timeout: bool, sid: &str, pid: u32, id: &str, probe_at: Option<u64>, on_slow: &mut dyn FnMut(), stop: &mut dyn FnMut() -> bool) -> Awaited {
        let file = self.dirs.control.join(format!("{sid}.json"));
        let mut res: Option<Awaited> = None;
        let mut polls = 0u32;
        // 探測中（狀態檔已過期的閒置視窗）：外掛有任何動靜（狀態檔 at 變了）就解除探測，照常等；一直沒動靜到時間就當外掛不在
        let mut probing = probe_at;
        let t0 = std::time::Instant::now();
        let probe_ms = self.env.mod_probe_ms();
        // 外掛寫狀態檔不一定是原子的：剛好讀到寫到一半（空檔、JSON 不完整）時先當作「正在寫」，下一輪再讀；
        // 一直是半份超過 TORN_READ_GRACE_MS 才算外掛沒了（#472：全套平行跑時這個時間差被放大，誤判成 Lost）
        let mut torn_since: Option<std::time::Instant> = None;
        switch::wait_until(self.env.os(), wait_ms, 500, || {
            let live = match self.read_status(sid, pid) {
                StatusRead::Live(l) => l,
                StatusRead::Torn if torn_since.get_or_insert_with(std::time::Instant::now).elapsed() < std::time::Duration::from_millis(TORN_READ_GRACE_MS) => return false,
                StatusRead::Torn | StatusRead::Gone => {
                    res = Some(Awaited::Lost);
                    return true;
                }
            };
            torn_since = None;
            let st = live.status;
            if let Some(c) = st.get("control").filter(|c| c.get("id").and_then(Value::as_str) == Some(id)) {
                let detail = keep_text(c.get("detail").and_then(Value::as_str).unwrap_or(""), COMMAND_DETAIL_MAX);
                res = Some(Awaited::Got(c.get("ok").and_then(Value::as_bool).unwrap_or(false), detail));
                return true;
            }
            if let Some(at0) = probing {
                if st.get("at").and_then(Value::as_u64) != Some(at0) {
                    probing = None;
                } else if t0.elapsed() >= std::time::Duration::from_millis(probe_ms) {
                    res = Some(Awaited::Lost);
                    return true;
                }
            }
            polls += 1;
            if polls == 4 {
                on_slow();
            }
            if stop() {
                res = Some(Awaited::Dialog);
                return true;
            }
            false
        });
        if !(keep_on_timeout && res.is_none()) {
            let _ = std::fs::remove_file(&file);
        }
        res.unwrap_or(Awaited::Timeout)
    }

    pub(super) fn write_control(&self, sid: &str, body: &Value) -> bool {
        crate::settings::atomic::write(&self.dirs.control.join(format!("{sid}.json")), body.to_string().as_bytes(), crate::settings::atomic::STATE).is_ok()
    }

    pub(super) fn via_mod(&self, op: &Op, t: &switch::Target, arg: &str) -> ModRes {
        self.via_mod_with(&op.id, &op.op, t, arg, self.env.mod_wait_ms(), &mut || self.stage(op, "queued"))
    }

    pub(super) fn via_mod_with(&self, id: &str, action: &str, t: &switch::Target, arg: &str, wait_ms: u64, on_slow: &mut dyn FnMut()) -> ModRes {
        let Some(live) = self.mod_live(&t.session_id, t.pid) else {
            return ModRes::Fallback;
        };
        let body = json!({ "id": id, "op": action, "arg": arg, "at": self.env.now_ms() });
        let kept = (action == "model").then(|| keep_default_model(&self.dirs.sessions.sibling("settings.json"), &self.log));
        if !self.write_control(&t.session_id, &body) {
            return ModRes::Fallback;
        }
        let mut timed_out = false;
        let done = match self.await_control_within(wait_ms, false, &t.session_id, t.pid, id, live.probe_baseline(), on_slow) {
            Awaited::Lost => ModRes::Fallback,
            Awaited::Timeout | Awaited::Dialog => {
                timed_out = true;
                self.log.line(&format!("control timeout id={id} op={action} sid={} waited_ms={wait_ms}", t.session_id));
                ModRes::Done(failed(if action == "model" { model_wait_text(wait_ms) } else { format!("等了 {} 視窗還在忙，沒有改名", wait_text(wait_ms)) }))
            }
            Awaited::Got(good, detail) => ModRes::Done(if good {
                ok(if detail.is_empty() { "已由視窗內的外掛完成".to_string() } else { clean(&detail, 200) }, Some(json!({ "pid": t.pid, "via": "mod" })))
            } else {
                failed(if detail.is_empty() { "視窗內的外掛回報失敗".to_string() } else { clean(&detail, 200) })
            }),
        };
        self.settle_default_model(kept, timed_out, &t.session_id, id);
        done
    }

    pub(super) fn settle_default_model(&self, kept: Option<KeptDefaults>, timed_out: bool, sid: &str, id: &str) {
        let Some(kept) = kept else { return };
        if timed_out {
            let (status, sid, id, log) = (self.dirs.status.join(format!("{sid}.json")), sid.to_string(), id.to_string(), self.log.clone());
            let later = kept.clone();
            let spawned = std::thread::Builder::new().name("asn-model-late-restore".into()).spawn(move || {
                restore_when_late_result(status, sid, id, later, log, std::time::Duration::from_millis(LATE_RESTORE_POLL_MS), std::time::Duration::from_millis(LATE_RESTORE_MAX_MS));
            });
            if let Err(e) = spawned {
                self.log.line(&format!("model: 等不到回報之後的還原開不了背景工作：{e}"));
            }
        }
        kept.restore(&self.log);
    }

    pub(crate) fn plugin_model(&self, sid: &str, pid: u32) -> Option<Option<String>> {
        let live = self.mod_live(sid, pid).filter(|l| l.fresh)?;
        Some(live.status.get("model").and_then(Value::as_str).filter(|m| switch::valid_model(m)).map(String::from))
    }

    pub(crate) fn local_model_guard(self: &Arc<Self>, partner: &PartnerId) -> Result<super::window_find::TurnGuard, Value> {
        self.turn_guard(partner.to_string()).ok_or_else(|| json!({ "ok": false, "stage": "check", "reason": LOCAL_BUSY_MODEL, "manual": "", "closed": false }))
    }

    pub(crate) fn model_via_plugin(&self, t: &switch::Target, model: &str) -> Option<Value> {
        let id = format!("local-model-{}-{}", t.pid, self.env.now_ms());
        match self.via_mod_with(&id, "model", t, model, local_wait_ms(self.env.mod_wait_ms()), &mut || {}) {
            ModRes::Fallback => None,
            ModRes::Done(r) if r.status == "ok" => Some(json!({ "ok": true, "newPid": t.pid, "sessionId": t.session_id, "model": model, "manual": "", "via": "plugin" })),
            ModRes::Done(r) => Some(json!({ "ok": false, "stage": "plugin", "reason": r.detail, "manual": "", "closed": false })),
        }
    }

    pub(crate) fn plugin_effort(&self, sid: &str, pid: u32) -> Option<String> {
        let live = self.mod_live(sid, pid).filter(|l| l.fresh)?;
        live.status.get("effort").and_then(Value::as_str).filter(|e| switch::valid_effort(e)).map(String::from)
    }

    pub(crate) fn switch_via_plugin(&self, t: &switch::Target, model: Option<&str>, effort: Option<&str>) -> Option<Value> {
        let started = std::time::Instant::now();
        let switched = match model {
            Some(m) => Some(self.model_via_plugin(t, m)?),
            None => None,
        };
        let Some(level) = effort.filter(|_| switched.as_ref().map_or(true, |v| v["ok"] == true)) else {
            return switched;
        };
        let spent = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let wait_ms = local_wait_ms(self.env.mod_wait_ms()).saturating_sub(spent).max(EFFORT_MIN_WAIT_MS.min(self.env.mod_wait_ms()));
        let id = format!("local-effort-{}-{}", t.pid, self.env.now_ms());
        let why = match self.effort_via_plugin(&id, t, level, wait_ms, &mut || {}) {
            Some(Ok(())) => return Some(json!({ "ok": true, "newPid": t.pid, "sessionId": t.session_id, "model": model.unwrap_or(""), "effort": level, "manual": "", "via": "plugin" })),
            Some(Err(why)) => why,
            None if model.is_none() => return None,
            None => effort_no_reply(),
        };
        Some(json!({ "ok": false, "stage": "effort", "reason": effort_left_text(model, &why), "model": model.unwrap_or(""), "manual": "", "closed": false }))
    }

    pub(super) fn switch_via_mod(&self, op: &Op, t: &switch::Target, model: Option<&str>, effort: Option<&str>) -> ModRes {
        let started = std::time::Instant::now();
        if let Some(m) = model {
            match self.via_mod(op, t, m) {
                ModRes::Done(r) if r.status == "ok" && effort.is_some() => {}
                other => return other,
            }
        }
        let Some(level) = effort else { return ModRes::Fallback };
        let spent = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let wait_ms = self.env.mod_wait_ms().saturating_sub(spent).max(EFFORT_MIN_WAIT_MS.min(self.env.mod_wait_ms()));
        let why = match self.effort_via_plugin(&format!("{}-effort", op.id), t, level, wait_ms, &mut || self.stage(op, "queued")) {
            Some(Ok(())) => return ModRes::Done(ok("已由視窗內的外掛完成", Some(switched_result(json!({ "pid": t.pid, "via": "mod" }), model, effort)))),
            Some(Err(why)) => why,
            None if model.is_none() => return ModRes::Fallback,
            None => effort_no_reply(),
        };
        ModRes::Done(failed(effort_left_text(model, &why)))
    }

    fn effort_via_plugin(&self, id: &str, t: &switch::Target, level: &str, wait_ms: u64, on_slow: &mut dyn FnMut()) -> Option<Result<(), String>> {
        let live = self.mod_live(&t.session_id, t.pid)?;
        let body = json!({ "id": id, "op": "command", "command": "effort", "args": level, "at": self.env.now_ms() });
        let kept = keep_default_effort(&self.dirs.sessions.sibling("settings.json"), &self.log);
        if !self.write_control(&t.session_id, &body) {
            return None;
        }
        let got = self.await_control_within(wait_ms, false, &t.session_id, t.pid, id, live.probe_baseline(), on_slow);
        self.settle_default_model(Some(kept), matches!(got, Awaited::Timeout), &t.session_id, id);
        match got {
            Awaited::Lost => None,
            Awaited::Timeout | Awaited::Dialog => {
                self.log.line(&format!("control timeout id={id} op=command command=effort sid={} waited_ms={wait_ms}", t.session_id));
                Some(Err(format!("等了 {} 還沒收到回報，思考強度可能還沒換。Claude 可能正在問你要不要換，請到那個視窗回答", wait_text(wait_ms))))
            }
            Awaited::Got(true, said) => Some(effort_verdict(level, &said)),
            Awaited::Got(false, said) => Some(Err(format!("思考強度沒換：{}", if said.is_empty() { "視窗內的外掛回報失敗".to_string() } else { clean(&said, 200) }))),
        }
    }

    pub(crate) fn command_target(&self, partner: &PartnerId) -> Option<String> {
        let hits = self.partner_windows(std::slice::from_ref(partner));
        let [w] = hits.as_slice() else {
            return None;
        };
        if (self.protect)(&w.raw, w.pid) {
            return None;
        }
        self.mod_live(&w.session_id, w.pid).map(|_| w.session_id.clone())
    }

    /// 這封信的 /指令處理到哪：None＝還沒開始；Some(false)＝進行中；Some(true)＝做完了
    pub(crate) fn command_state(&self, mail_id: &str) -> Option<bool> {
        self.cmds.lock().unwrap().get(mail_id).copied()
    }

    /// 把 /指令交給視窗的外掛，放背景執行（不擋收信）：做完回信給寄件人（只告知）、寫往來記錄與 log，最後 ack 原信
    pub(crate) fn start_command(self: &Arc<Self>, job: CommandJob, sid: String) {
        let (j2, fail_prefix) = (job.clone(), format!("沒執行 /{}：", job.command));
        self.spawn_job(job, fail_prefix, move |me| me.command_blocking(&j2, &sid));
    }

    /// 信件來的指令放背景做（不擋收信）的共用骨架：記成進行中，在可阻塞的執行緒裡跑 `work`，做完回信、寫往來記錄與 log、ack 原信。
    /// `fail_prefix`＝背景工作本身掛掉（panic、被取消）時，回給寄件人的句子開頭（後面接「背景工作失敗：…」）
    pub(super) fn spawn_job(self: &Arc<Self>, job: CommandJob, fail_prefix: String, work: impl FnOnce(&PartnerOps) -> (bool, String) + Send + 'static) {
        self.mark_job_started(&job.mail_id);
        let me = self.clone();
        tokio::spawn(async move {
            let m2 = me.clone();
            let (good, text) = tokio::task::spawn_blocking(move || work(&m2)).await.unwrap_or_else(|e| (false, format!("{fail_prefix}背景工作失敗：{e}")));
            me.finish_job(&job, good, &text).await;
        });
    }

    /// 信件來的指令開始處理：記成進行中（之後再看到同一封信不再執行）
    pub(super) fn mark_job_started(&self, mail_id: &str) {
        let mut c = self.cmds.lock().unwrap();
        if c.len() > 2000 {
            c.retain(|_, done| !*done);
        }
        c.insert(mail_id.to_string(), false);
    }

    /// 信件來的指令做完：寫往來記錄與 log、回信給寄件人（只告知），最後 ack 原信
    pub(super) async fn finish_job(&self, job: &CommandJob, good: bool, text: &str) {
        self.record_command(job, good, text);
        let mut b = json!({ "to_node": job.from_node, "body": text, "reply_to": job.mail_id, "from_agent": job.reply_from, "expects_reply": false });
        if !job.from_agent.is_empty() {
            b["to_agent"] = json!(job.from_agent);
        }
        let way = job.seat.clone().filter(|_| self.relay.pairs_on()).map_or(Way::Old, |seat| Way::Back(seat, job.window.clone()));
        if let Err(e) = post_letter(&*self.relay, way, b, &|l: &str| self.log.line(l)).await {
            self.log.line(&format!("slash command reply failed id={}: {e}", job.mail_id));
        }
        if let Err(e) = self.relay.api("ack", Some(json!({ "ids": [job.mail_id] }))).await {
            // 沒 ack 成功：一樣標成做完，下次再看到這封信時由橋重 ack，絕不再執行一次
            self.log.line(&format!("slash command ack failed id={}: {e}", job.mail_id));
        }
        self.cmds.lock().unwrap().insert(job.mail_id.clone(), true);
    }

    /// 等同一位夥伴前面的操作做完（控制檔一次只放一筆），再寫控制檔、等外掛回報。回要寄給寄件人的內文
    pub(super) fn command_blocking(&self, job: &CommandJob, sid: &str) -> (bool, String) {
        let cmd = format!("/{}", job.command);
        let keys = [job.partner.to_string()];
        let got_turn = switch::wait_until(self.env.os(), self.env.mod_wait_ms(), 500, || self.claim(&keys));
        if !got_turn {
            return (false, format!("等了 {} 視窗還在忙，沒執行 {cmd}", wait_text(self.env.mod_wait_ms())));
        }
        let text = self.command_turn(job, sid, &cmd);
        self.release(&keys);
        text
    }

    pub(super) fn command_turn(&self, job: &CommandJob, sid: &str, cmd: &str) -> (bool, String) {
        // 輪到的時候視窗還得是同一個、外掛還在
        if self.command_target(&job.partner).as_deref() != Some(sid) {
            return (false, format!("沒執行 {cmd}：視窗已經關了、換了，或外掛沒有回報"));
        }
        let sets_model = job.command == "model" && !job.args.is_empty();
        let kept = sets_model.then(|| keep_default_model(&self.dirs.sessions.sibling("settings.json"), &self.log));
        let started = self.env.now_ms();
        let body = json!({ "id": job.mail_id, "op": "command", "command": job.command, "args": job.args, "at": started });
        if !self.write_control(sid, &body) {
            return (false, format!("沒執行 {cmd}：寫不出控制檔"));
        }
        let probe = self.session_pid(sid).and_then(|pid| self.mod_live(sid, pid)).and_then(|l| l.probe_baseline());
        let pid = self.session_pid(sid).unwrap_or(0);
        let mut timed_out = false;
        let done = match self.await_control(sid, pid, &job.mail_id, probe, &mut self.opened_dialog(sid, pid, started)) {
            Awaited::Dialog => {
                timed_out = true;
                self.log.line(&format!("control dialog id={} op=command command={} sid={sid}", job.mail_id, job.command));
                (false, dialog_text(cmd, sets_model))
            }
            Awaited::Lost if self.moved_on(sid, pid) => (true, moved_text(cmd, &job.command)),
            Awaited::Got(true, d) => (true, if d.is_empty() { format!("已執行 {cmd}") } else { d }),
            Awaited::Got(false, d) if d.starts_with(MODEL_UNSURE) => (false, d),
            Awaited::Got(false, d) => (false, format!("沒執行 {cmd}：{}", if d.is_empty() { "視窗的外掛回報失敗".to_string() } else { d })),
            Awaited::Lost => (false, format!("沒執行 {cmd}：視窗的外掛已經沒有回應")),
            Awaited::Timeout => {
                timed_out = true;
                let wait_ms = self.env.mod_wait_ms();
                self.log.line(&format!("control timeout id={} op=command command={} sid={sid} waited_ms={wait_ms}", job.mail_id, job.command));
                (false, if sets_model { model_wait_text(wait_ms) } else { format!("等了 {} 視窗還在忙，沒執行 {cmd}", wait_text(wait_ms)) })
            }
        };
        self.settle_default_model(kept, timed_out, sid, &job.mail_id);
        done
    }

    pub(crate) fn submit_owner_mail<'a>(&self, partner: &PartnerId, sid: &str, ask: &str, mail_from: impl Into<MailFrom<'a>>, text: &str, mark: &dyn Fn() -> Result<(), String>) -> SubmitOutcome {
        let keys = [partner.to_string()];
        if !self.claim(&keys) {
            return SubmitOutcome::Skipped("同一個視窗還有別的外掛操作在做，這封信不等它".to_string());
        }
        let out = self.submit_turn(partner, sid, ask, mail_from.into(), text, mark);
        self.release(&keys);
        out
    }

    pub(super) fn submit_wait_for(idle: bool, cap_ms: u64) -> u64 {
        cap_ms.min(if idle { SUBMIT_WAIT_IDLE_MS } else { SUBMIT_WAIT_BUSY_MS })
    }

    pub(super) fn submit_turn(&self, partner: &PartnerId, sid: &str, ask: &str, mail_from: MailFrom<'_>, text: &str, mark: &dyn Fn() -> Result<(), String>) -> SubmitOutcome {
        if self.command_target(partner).as_deref() != Some(sid) {
            return SubmitOutcome::Skipped("視窗已經關了、換了，或外掛沒有回報".to_string());
        }
        if let Err(e) = mark() {
            return SubmitOutcome::Skipped(format!("記不下「已交給外掛」：{e}"));
        }
        let mut body = json!({ "id": ask, "op": "submit", "text": text, "at": self.env.now_ms(), "mail": { "from": mail_from.from, "id": mail_of_ask(ask), "reply": mail_from.reply } });
        if mail_from.track {
            body["mail"]["track"] = json!(true);
        }
        if !self.write_control(sid, &body) {
            return SubmitOutcome::Skipped("寫不出控制檔".to_string());
        }
        let pid = self.session_pid(sid).unwrap_or(0);
        let live = self.session_pid(sid).and_then(|pid| self.mod_live(sid, pid));
        let idle = live.as_ref().is_some_and(|l| l.status.get("state").and_then(Value::as_str) == Some("idle"));
        let probe = live.and_then(|l| l.probe_baseline());
        let wait_ms = Self::submit_wait_for(idle, self.env.mod_wait_ms());
        match self.await_control_within(wait_ms, true, sid, pid, ask, probe, &mut || {}) {
            Awaited::Got(true, _) => SubmitOutcome::Resolved,
            Awaited::Got(false, d) if d.contains(SUBMIT_NO_RESEND) || d.contains(SUBMIT_REMOVED) => SubmitOutcome::Unsure(d),
            Awaited::Got(false, d) => SubmitOutcome::Refused(if d.is_empty() { "視窗的外掛回報失敗".to_string() } else { d }),
            Awaited::Lost => SubmitOutcome::Unsure("視窗的外掛已經沒有回應".to_string()),
            Awaited::Timeout | Awaited::Dialog => SubmitOutcome::Pending(format!("等了 {} 外掛還沒回報送出，先當成已交給外掛，之後再核對", wait_text(wait_ms))),
        }
    }

    /// 往來記錄與 log（照 record 的風格）：誰、何時、什麼指令、結果
    pub(super) fn record_command(&self, job: &CommandJob, ok_: bool, result: &str) {
        self.log.line(&format!("slash_command id={} window={} command={} args_len={} by={} -> {}{}", clean(&job.mail_id, 40), clean(&job.window, PARTNER_NAME_MAX), clean(&job.command, 64), job.args.chars().count(), clean(&job.sender, 40), if ok_ { "ok" } else { "failed" }, if ok_ { String::new() } else { format!(" ({})", clean(result, 120)) }));
        let body = format!("下令：{}（從信件傳來的 /指令）
動作：/{}{}
結果：{}
{}", clean(&job.sender, 40), clean(&job.command, 64), if job.args.is_empty() { String::new() } else { format!(" {}", clean(&job.args, 200)) }, if ok_ { "成功" } else { "失敗" }, keep_text(result, COMMAND_DETAIL_MAX));
        self.corr_op(Some(job.partner.clone()), &job.window, &Entry { ts_ms: self.env.now_ms(), dir: Dir::Op, from: &job.sender, to: &job.window, id: &clean(&job.mail_id, 40), body: &body, attachments: &[] });
    }
}
