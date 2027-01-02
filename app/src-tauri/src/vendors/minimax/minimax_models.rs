use crate::agent_setup::proc::Spawner;
use crate::agent_tools::acp_login::{ask, clean_spawner, mcode_login_told, odd_answer, signed_out, NoAnswer};
use crate::agent_tools::models::sources::{ModelSource, Reads, Remote};
use crate::agent_tools::models::{Code, ModelEntry, Vendor, VendorModels, PROBE_TIMEOUT};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const SOURCE: ModelSource = ModelSource {
    vendor: Vendor::Minimax,
    id: "minimax",
    program: "mcode",
    reads: Reads::Itself(|asked_by_user| Box::pin(read_aside(asked_by_user))),
    from_text: |text| serde_json::from_str(text).map_or_else(|e| VendorModels::error(Vendor::Minimax, Code::ParseFailed, e.to_string()), |answer| models_from(&answer)),
    report_max: None,
    slow_to_ask: true,
    on: || true,
    remote: Remote::Listed { profile: "mcode", label: "MiniMax Code" },
};

async fn read_aside(asked_by_user: bool) -> VendorModels {
    let asked = tokio::task::spawn_blocking(move || read(PROBE_TIMEOUT, asked_by_user)).await;
    asked.unwrap_or_else(|e| VendorModels::error(Vendor::Minimax, Code::SpawnFailed, e.to_string()))
}

const THINKING: &str = "/_meta/minimax-code~1model/thinking/effortOptions";

fn no_login() -> VendorModels {
    VendorModels::unavailable(Vendor::Minimax, Code::NotLoggedIn, "mcode said it is not signed in")
}

pub fn models_from(answer: &Value) -> VendorModels {
    if signed_out(answer) {
        return no_login();
    }
    let rows = answer.get("result").map(crate::bridge::engines::acp::offered_models).unwrap_or_default();
    if rows.is_empty() {
        return VendorModels::error(Vendor::Minimax, Code::ParseFailed, odd_answer(answer));
    }
    let efforts = rows.iter().filter_map(|(id, row)| Some((id.clone(), crate::bridge::engines::acp_effort::levels_of(row.pointer(THINKING)?)))).filter(|(_, l)| !l.is_empty()).collect();
    let models = rows.into_iter().map(|(id, _)| ModelEntry { name: id.clone(), id }).collect();
    VendorModels { efforts, ..VendorModels::from_list(Vendor::Minimax, models) }
}

fn asked(spawner: &dyn Spawner, exe: &Path, args: &[&str], cwd: &Path, timeout: Duration) -> VendorModels {
    let open = ("session/new", json!({ "cwd": cwd.display().to_string(), "mcpServers": [] }));
    match ask(spawner, exe, args, open, timeout) {
        Ok(answer) => models_from(&answer),
        Err(NoAnswer::Timeout) => VendorModels::error(Vendor::Minimax, Code::Timeout, NoAnswer::Timeout.why()),
        Err(e) => VendorModels::error(Vendor::Minimax, Code::SpawnFailed, e.why()),
    }
}

fn read(timeout: Duration, asked_by_user: bool) -> VendorModels {
    read_from(crate::agent_tools::resolve_binary("mcode"), asked_by_user, mcode_login_told, &|exe| asked(&clean_spawner(), exe, &["acp"], &std::env::temp_dir(), timeout))
}

fn read_from(exe: Option<PathBuf>, asked_by_user: bool, login_told: fn() -> &'static str, open: &dyn Fn(&Path) -> VendorModels) -> VendorModels {
    let Some(exe) = exe else {
        return VendorModels::unavailable(Vendor::Minimax, Code::NotInstalled, "no mcode on this computer");
    };
    if !asked_by_user && login_told() == "out" {
        return no_login();
    }
    open(&exe)
}

#[cfg(test)]
#[path = "minimax_models_tests.rs"]
mod tests;
