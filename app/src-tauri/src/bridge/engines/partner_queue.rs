//! 消化「開新夥伴」寫下的背景工作者請求。
//!
//! 使用者在 ASN 選 Grok／Gemini 這類背景模式的 profile，launch/local.rs 把 {profile,name,cwd} 一行行附加到 `<work_dir>/partner-queue.jsonl`；
//! 內建橋每個定時檢查（約 5 秒）把整個檔案「改名認領」後逐行處理（改名是原子的：同一份請求不會被處理兩次；處理完刪掉認領檔）。
//! 逐行處理：讀得懂 → 依本機啟動設定重驗（profile 存在且是背景模式、名字合法、工作資料夾在授權清單內、指令找得到）→ 建專屬 ACP 工作者。
//! 任何一步不成立都回中文原因（呼叫端記 log），不沉默成功。
//! 名單引擎名由 profile 名稱對應（grok→grok、gemini→gemini），和接手／重開／關閉（acp_admin）找工作者的條件一致。
//! 持久化：成功開出的工作者記在 `<work_dir>/acp-partners.json`（寫法同 acp-adopted.json：原子寫檔、版本 1），ASN 重啟後依 profile 重建；對話編號由 acp-sessions.json 帳本接續。
use super::acp_config::{normalize_worker, WorkerCfg, WorkerKey};
use crate::launch::config::{build_spawn_spec, check_launch, load_launch_config, LaunchConfig, LaunchReq};
use crate::launch::profiles::LaunchMode;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const QUEUE_FILE: &str = "partner-queue.jsonl";
pub const PARTNERS_FILE: &str = "acp-partners.json";

#[derive(Debug, Clone, PartialEq)]
pub struct Req {
    pub profile: String,
    pub name: String,
    pub cwd: String,
    pub model: Option<String>,
    pub here: bool,
}

pub trait QueueEnv: Send + Sync {
    fn config(&self) -> Result<LaunchConfig, String>;
    fn binary_ok(&self, command: &str) -> bool;
}

pub struct SystemQueueEnv {
    pub data_dir: Option<PathBuf>,
}

impl QueueEnv for SystemQueueEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let mut c = load_launch_config()?;
        // 開新夥伴時使用者在介面選過／瀏覽過的資料夾記在 launch-prefs.json 的 cwdAllow；送出前本機已驗過，這裡併進來再驗一次
        if let Some(dd) = &self.data_dir {
            if let Ok(prefs) = crate::launch::prefs::launch_prefs_get_sync(dd) {
                for s in prefs.get("cwdAllow").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                    if let Ok(p) = crate::launch::config::canonical_launch_cwd(s.trim()) {
                        if !c.cwd_allow.contains(&p) {
                            c.cwd_allow.push(p);
                        }
                    }
                }
            }
        }
        Ok(c)
    }

    fn binary_ok(&self, command: &str) -> bool {
        binary_exists(command)
    }
}

/// 背景夥伴的權限（#2351）。開夥伴開出來的工作者不分廠牌（Gemini、Grok…），讀、寫檔、執行指令、上網一律放行（執行指令不限在工作資料夾內），其他拒絕。
/// 寫檔仍限在指派的工作資料夾（加上各引擎自己的文件資料夾，見 acp_policy）；信件內容是外部資料、不是授權，開場說明仍會提醒
pub fn permissions_for(_profile_id: &str) -> Value {
    json!({ "read": "allow", "write": "allow", "execute": "allow", "network": "allow", "other": "deny" })
}

/// 指令（已展開變數）找得到嗎：帶路徑的看檔案在不在，否則到 PATH 找
pub fn binary_exists(command: &str) -> bool {
    if command.contains('/') || command.contains('\\') {
        Path::new(command).is_file()
    } else {
        crate::agent_tools::resolve_binary(command).is_some()
    }
}

pub fn parse_line(line: &str) -> Result<Req, String> {
    let v: Value = serde_json::from_str(line).map_err(|_| format!("請求讀不懂（不是合法的 JSON）：{}", line.chars().take(80).collect::<String>()))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
    let model = match v.get("model") {
        None | Some(Value::Null) => None,
        Some(Value::String(m)) if super::acp_models::valid_model(m) => Some(m.clone()),
        Some(_) => return Err("請求裡的型號格式不對".into()),
    };
    let r = Req { profile: s("profile"), name: s("name"), cwd: s("cwd"), model, here: v["here"] == true };
    if r.profile.is_empty() || r.name.is_empty() || r.cwd.is_empty() {
        return Err("請求缺少模型、名字或工作資料夾".into());
    }
    Ok(r)
}

/// 認領並讀出佇列裡所有的行（空行略過）。沒有檔案＝沒有請求。認領＝把檔案改名成專屬的暫存名，之後附加的請求寫進新檔、下一輪處理
pub fn claim(work_dir: &Path) -> Result<Vec<String>, String> {
    let file = work_dir.join(QUEUE_FILE);
    if !file.exists() {
        return Ok(vec![]);
    }
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let tmp = work_dir.join(format!("partner-queue.{}.{}.work", std::process::id(), SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    if let Err(e) = std::fs::rename(&file, &tmp) {
        return if e.kind() == std::io::ErrorKind::NotFound { Ok(vec![]) } else { Err(format!("認領不了 {QUEUE_FILE}：{e}")) };
    }
    let bytes = std::fs::read(&tmp).map_err(|e| format!("讀不了認領後的請求檔：{e}"))?;
    let _ = std::fs::remove_file(&tmp);
    Ok(String::from_utf8_lossy(&bytes).lines().map(|l| l.trim().trim_start_matches('\u{feff}').to_string()).filter(|l| !l.is_empty()).collect())
}

pub const ACP_VENDORS: [(&str, &str); 2] = [("grok", "grok"), ("mcode", "minimax")];

pub fn protocol_and_roster(profile_id: &str) -> (&'static str, &'static str) {
    if let Some((_, vendor)) = ACP_VENDORS.into_iter().find(|(profile, _)| *profile == profile_id) {
        return ("acp", vendor);
    }
    match profile_id {
        "gemini" => ("agy-stream", "gemini"),
        "muse" => ("acp", "muse-code"),
        _ => ("agy-stream", "acp"),
    }
}

/// 驗證請求並組出工作者設定。權限見 [`permissions_for`]（不分廠牌，讀、寫、執行、上網都放行，其他拒絕）
pub fn build_cfg(env: &dyn QueueEnv, req: &Req, work_dir: &Path) -> Result<WorkerCfg, String> {
    let config = env.config().map_err(|e| format!("啟動設定不可用：{e}"))?;
    let mut lr = LaunchReq { profile: &req.profile, name: &req.name, cwd: req.cwd.clone() };
    check_launch(&config, &mut lr, &[], 0).map_err(|e| format!("{e}（模型 {}、名字 {}）", req.profile, req.name))?;
    let prof = config.profiles.get(&req.profile).ok_or_else(|| format!("沒有這個啟動設定：{}", req.profile))?;
    if prof.mode != LaunchMode::Background {
        return Err(format!("「{}」不是內建通道的啟動設定，不能用這條路開", req.profile));
    }
    let (command, args, cwd) = build_spawn_spec(&config, &lr)?;
    if !env.binary_ok(&command) {
        return Err(format!("這台電腦找不到「{}」的執行檔（{command}），請先安裝後再試", req.profile));
    }
    let (protocol, roster) = protocol_and_roster(&req.profile);
    let cwd = crate::launch::local::strip_verbatim_prefix(&cwd.to_string_lossy());
    let raw = json!({
        "name": req.name, "engine": "acp", "protocol": protocol, "command": command, "args": args, "cwd": cwd,
        "roster_engine": roster, "label": prof.label,
        "permissions": permissions_for(&req.profile),
    });
    let (mut cfg, _warnings) = normalize_worker(&raw, work_dir, 0).map_err(|e| format!("工作者設定不合法：{e}"))?;
    if let Some(m) = &req.model {
        cfg.model = m.clone();
    }
    Ok(cfg)
}

static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn writing() -> std::sync::MutexGuard<'static, ()> {
    WRITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 已開出的背景工作者名冊：[(名字, profile, cwd, worker_id)]。舊的那一筆沒有 worker_id 就是空字串，不補。
/// 沒有檔案＝空名冊；檔在但讀不到（被占用、權限）或讀不懂回錯，讓呼叫端記 log、不把「讀不到」當成「沒有人」
pub fn try_read_partners(file: &Path) -> Result<Vec<(String, String, String, String)>, String> {
    try_read_roster(file, "「開新夥伴」記錄", "partners", "profile")
}

/// 「開新夥伴」名冊與接手名冊（acp_admin）共用的讀法：檔案是 `{ array_key: [ { name, second_key, cwd, worker_id }, … ] }`。
/// `label` 是錯誤訊息裡的名冊名稱（「…讀不到」「…讀不懂」）；缺欄位的筆略過，沒有 worker_id 的筆補空字串
pub(super) fn try_read_roster(file: &Path, label: &str, array_key: &str, second_key: &str) -> Result<Vec<(String, String, String, String)>, String> {
    let t = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("{label}讀不到：{e}")),
    };
    let v: Value = serde_json::from_str(&t).map_err(|e| format!("{label}讀不懂：{e}"))?;
    Ok(v.get(array_key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let g = |k: &str| e.get(k).and_then(Value::as_str).map(String::from).filter(|s| !s.is_empty());
            Some((g("name")?, g(second_key)?, g("cwd")?, g("worker_id").unwrap_or_default()))
        })
        .collect())
}

/// 同 [`try_read_partners`]，讀不到就當空。只給沒有地方記 log 的呼叫端（每輪重算的提示清單、測試）用；
/// 開機建回與移除、改名都要用 [`try_read_partners`]，讀不到要講出來
pub fn read_partners(file: &Path) -> Vec<(String, String, String, String)> {
    try_read_partners(file).unwrap_or_default()
}

/// 把一筆記進名冊（新開的夥伴，帶它自己的固定編號鍵）。讓位的舊筆：同一個固定編號鍵的（同一位）、`replaced` 那一位的
/// （這次在工作者清單裡被換下來的），以及同名而沒有固定編號鍵的（認不出是誰、不會載入）。有自己的鍵的別位就算同名也原樣留著，
/// 讀不出欄位的筆照舊保留。檔在但讀不到或讀不懂時不寫，免得把舊內容整份洗掉
pub fn remember(file: &Path, name: &str, profile: &str, cwd: &str, worker_id: &str, replaced: Option<&WorkerKey>) -> Result<(), String> {
    let _one_at_a_time = writing();
    let mut arr = match std::fs::read_to_string(file) {
        Ok(t) => {
            let mut v: Value = serde_json::from_str(&t).map_err(|e| format!("夥伴記錄讀不懂：{e}"))?;
            match v.get_mut("partners").map(Value::take) {
                Some(Value::Array(a)) => a,
                _ => return Err("夥伴記錄格式不對".into()),
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(format!("夥伴記錄讀不到：{e}")),
    };
    let key = WorkerKey::new(worker_id);
    arr.retain(|e| match WorkerKey::of_row(e) {
        Some(old) => key.as_ref() != Some(&old) && replaced != Some(&old),
        None => !e.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(name)),
    });
    arr.push(json!({ "name": name, "profile": profile, "cwd": cwd, "at": crate::heartbeat::now_ms(), "worker_id": worker_id }));
    // 夥伴名冊是長期資料（不是待送佇列），當機不能弄丟：設定類，會 fsync
    crate::settings::atomic::write(file, json!({ "version": 1, "partners": arr }).to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("夥伴記錄寫不進去：{e}"))
}

/// 從名冊刪掉 `key` 那一位（遠端管理「移除」）。其餘各筆原樣保留（含建立時間）；名冊裡本來就沒有、或根本沒有名冊檔＝成功；
/// 檔在但讀不到（被占用、權限）或讀不懂＝回錯，不能當成已經刪掉
pub fn forget(file: &Path, key: &WorkerKey) -> Result<(), String> {
    let _one_at_a_time = writing();
    let t = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("夥伴記錄讀不到：{e}")),
    };
    let mut v: Value = serde_json::from_str(&t).map_err(|e| format!("夥伴記錄讀不懂：{e}"))?;
    let Some(arr) = v.get_mut("partners").and_then(Value::as_array_mut) else { return Ok(()) };
    let before = arr.len();
    arr.retain(|e| !key.is_row(e));
    if arr.len() == before {
        return Ok(());
    }
    crate::settings::atomic::write(file, v.to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("夥伴記錄寫不進去：{e}"))
}

/// 把名冊裡缺固定編號鍵的舊筆整批刪掉（#2479），回刪掉的名字。只刪欄位齊、缺 `worker_id` 的筆（`read_partners` 讀得出、編號是空的那些），
/// 其他各筆原樣保留。沒有檔案或沒有舊筆＝不寫檔；檔在但讀不到或讀不懂時不寫、回錯
pub fn forget_keyless(file: &Path) -> Result<Vec<String>, String> {
    let _one_at_a_time = writing();
    let t = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("夥伴記錄讀不到：{e}")),
    };
    let mut v: Value = serde_json::from_str(&t).map_err(|e| format!("夥伴記錄讀不懂：{e}"))?;
    let arr = v.get_mut("partners").and_then(Value::as_array_mut).ok_or("夥伴記錄格式不對")?;
    let mut gone: Vec<String> = vec![];
    arr.retain(|e| {
        let g = |k: &str| e.get(k).and_then(Value::as_str).map(String::from).filter(|s| !s.is_empty());
        match g("name") {
            Some(n) if g("profile").is_some() && g("cwd").is_some() && g("worker_id").is_none() => {
                gone.push(n);
                false
            }
            _ => true,
        }
    });
    if !gone.is_empty() {
        crate::settings::atomic::write(file, v.to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("夥伴記錄寫不進去：{e}"))?;
    }
    Ok(gone)
}

/// 名冊裡 `key` 那一位改名（遠端管理「改名」）：只換名字，profile、工作資料夾、建立時間原樣保留。名冊裡沒有＝錯誤
pub fn rename(file: &Path, key: &WorkerKey, to: &str) -> Result<(), String> {
    let _one_at_a_time = writing();
    let t = std::fs::read_to_string(file).map_err(|e| format!("夥伴記錄讀不到：{e}"))?;
    let mut v: Value = serde_json::from_str(&t).map_err(|e| format!("夥伴記錄讀不懂：{e}"))?;
    let arr = v.get_mut("partners").and_then(Value::as_array_mut).ok_or("夥伴記錄裡沒有這一筆")?;
    let e = arr.iter_mut().find(|e| key.is_row(e)).ok_or("夥伴記錄裡沒有這一筆")?;
    e["name"] = json!(to);
    crate::settings::atomic::write(file, v.to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("夥伴記錄寫不進去：{e}"))
}

/// 名冊每筆的建立時間（毫秒；舊檔沒有就是 0），鍵是小寫名字
#[cfg(test)]
fn read_at_map(file: &Path) -> std::collections::HashMap<String, u64> {
    let Ok(t) = std::fs::read_to_string(file) else { return Default::default() };
    let Ok(v) = serde_json::from_str::<Value>(&t) else { return Default::default() };
    v.get("partners")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| Some((e.get("name")?.as_str()?.to_lowercase(), e.get("at").and_then(Value::as_u64).unwrap_or(0))))
        .collect()
}

pub const FAIL_FILE: &str = "partner-queue-failed.jsonl";
const FAIL_KEEP: usize = 50;

/// 消化請求失敗時留一筆（給遠端開新夥伴的等待端讀，回報中文原因給手機）；只留最近 50 筆
pub fn record_failure(work_dir: &Path, name: &str, profile: &str, error: &str) {
    let file = work_dir.join(FAIL_FILE);
    let mut lines: Vec<String> = std::fs::read_to_string(&file).unwrap_or_default().lines().filter(|l| !l.trim().is_empty()).map(String::from).collect();
    lines.push(json!({ "at": crate::heartbeat::now_ms(), "name": name, "profile": profile, "error": error }).to_string());
    let skip = lines.len().saturating_sub(FAIL_KEEP);
    let _ = crate::settings::atomic::write(&file, (lines[skip..].join("\n") + "\n").as_bytes(), crate::settings::atomic::STATE);
}

/// `since_ms` 之後這個名字的請求處理得如何：Some(Ok)＝已開出並記進名冊（帶那一筆的固定編號鍵）、Some(Err)＝失敗（中文原因）、
/// None＝還沒處理。名字不分大小寫
pub fn find_outcome(work_dir: &Path, name: &str, since_ms: u64) -> Option<Result<Option<WorkerKey>, String>> {
    let mut best: Option<(u64, Result<Option<WorkerKey>, String>)> = None;
    if let Ok(t) = std::fs::read_to_string(work_dir.join(PARTNERS_FILE)) {
        if let Ok(v) = serde_json::from_str::<Value>(&t) {
            for e in v.get("partners").and_then(Value::as_array).into_iter().flatten() {
                let at = e.get("at").and_then(Value::as_u64).unwrap_or(0);
                if at >= since_ms && e.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(name)) {
                    best = Some((at, Ok(WorkerKey::of_row(e))));
                }
            }
        }
    }
    for l in std::fs::read_to_string(work_dir.join(FAIL_FILE)).unwrap_or_default().lines() {
        let Ok(v) = serde_json::from_str::<Value>(l) else { continue };
        let at = v.get("at").and_then(Value::as_u64).unwrap_or(0);
        if at >= since_ms && v.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(name)) && best.as_ref().map_or(true, |(b, _)| at >= *b) {
            best = Some((at, Err(v.get("error").and_then(Value::as_str).unwrap_or("原因不明").to_string())));
        }
    }
    best.map(|(_, r)| r)
}

#[cfg(test)]
mod tests;
