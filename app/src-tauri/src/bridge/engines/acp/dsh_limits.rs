use super::super::acp_config::WorkerCfg;
use super::super::acp_sensitive::homes_from;
use super::super::acp_worker::program_name;
use super::super::rpc::RpcError;
use crate::settings::atomic;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const LIMITS: &str = include_str!("dsh_limits.yml");
const LIMITS_FILE: &str = "dsh-limits.yml";
const LET_GO: &str = "這段對話在 DeepSeek 裡設成動手前不先問、不限資料夾，或看不出設成什麼，ASN 擋不住它，所以不接回";

pub(super) struct DshLimits {
    homes: Option<Vec<PathBuf>>,
    patch: Vec<String>,
}

impl DshLimits {
    pub(super) fn prepare(cfg: &WorkerCfg, env: &[(String, String)], work_dir: &Path) -> std::io::Result<DshLimits> {
        if cfg.roster_engine != "deepseek" && program_name(&cfg.command) != "dsh" {
            return Ok(DshLimits { homes: None, patch: vec![] });
        }
        let file = work_dir.join(LIMITS_FILE);
        atomic::write(&file, LIMITS.as_bytes(), atomic::SETTINGS)?;
        let set = env.iter().find(|(k, v)| k.eq_ignore_ascii_case("DSH_HOME") && !v.trim().is_empty());
        let homes = match set {
            Some((_, home)) => vec![PathBuf::from(home)],
            None => homes_from(env, None).into_iter().map(|h| h.join(".dsh")).collect(),
        };
        Ok(DshLimits { homes: Some(homes), patch: vec!["--patch".into(), file.to_string_lossy().into_owned()] })
    }

    pub(super) fn args(&self, own: &[String]) -> Vec<String> {
        own.iter().chain(&self.patch).cloned().collect()
    }

    pub(super) fn may_reopen(&self, sid: &str) -> Result<(), RpcError> {
        let Some(homes) = &self.homes else { return Ok(()) };
        let plain = !sid.is_empty() && sid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if plain && homes.iter().any(|h| still_limited(h, sid)) && homes.iter().all(|h| !record_of(h, sid).exists() || still_limited(h, sid)) {
            return Ok(());
        }
        Err(RpcError { message: LET_GO.into(), code: None })
    }
}

fn record_of(home: &Path, sid: &str) -> PathBuf {
    home.join("storages").join("session_projcache").join("sessions").join(format!("{sid}.json"))
}

fn changed_at(file: &Path) -> Option<SystemTime> {
    file.metadata().ok()?.modified().ok()
}

fn log_changed_at(home: &Path, sid: &str) -> Option<SystemTime> {
    let folders = std::fs::read_dir(home.join("sessions")).ok()?.flatten().map(|d| d.path().join(sid));
    let files = folders.filter_map(|d| std::fs::read_dir(d).ok()).flatten().flatten().map(|f| f.path());
    files.filter(|f| f.file_name().is_some_and(|n| n.to_string_lossy().starts_with("session.v"))).filter_map(|f| changed_at(&f)).max()
}

fn still_limited(home: &Path, sid: &str) -> bool {
    let file = record_of(home, sid);
    let Some(record) = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return false };
    let rows = &record["record"]["rows"];
    let limited = matches!(rows["sandboxMode"]["val"].as_str(), Some("workspace-write" | "read-only")) && rows["approvalState"]["val"]["policy"] == "ask";
    let up_to_date = matches!((changed_at(&file), log_changed_at(home, sid)), (Some(record), Some(log)) if record >= log);
    limited && up_to_date
}
