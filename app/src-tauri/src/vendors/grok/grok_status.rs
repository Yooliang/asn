use super::{Door, Newest, PLAIN};
use crate::agent_setup::verified_install::valid_version;
use crate::agent_tools::models::{self, run_blocking, Code, Status, Vendor, VendorModels};
use crate::agent_tools::status::login_of;
use crate::grok_models::grok_help_has;
use serde_json::Value;
use std::time::Duration;

pub const DOOR: Door = Door { program: "grok", home_bin: Some(&[".grok", "bin"]), newest: Some(Newest::Program(latest_here)), login: |force| login_of(login_view(&list_here(force))), ..PLAIN };

const HELP_TIMEOUT: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(12);
const NO_SELF_UPDATE: (&str, &str) = ("GROK_DISABLE_AUTOUPDATER", "1");

type Runner<'a> = &'a dyn Fn(&[&str], Duration) -> Result<String, String>;

fn latest_with(ask: Runner) -> Result<String, String> {
    if !grok_help_has(&ask(&["--help"], HELP_TIMEOUT)?, "update") {
        return Err("this grok has no update command".into());
    }
    let said: Value = serde_json::from_str(ask(&["update", "--check", "--json"], CHECK_TIMEOUT)?.trim()).map_err(|_| "grok update --check gave an unreadable answer".to_string())?;
    match said.get("latestVersion").and_then(Value::as_str) {
        Some(v) if valid_version(v) => Ok(v.to_string()),
        _ => Err(format!("grok reported no latest version: {}", said.get("error").and_then(Value::as_str).unwrap_or("no reason given"))),
    }
}

fn latest_here() -> Result<String, String> {
    latest_with(&|args, limit| {
        let mut env = models::clean_env_from(&models::os_vars());
        env.push((NO_SELF_UPDATE.0.into(), NO_SELF_UPDATE.1.into()));
        let spec = models::spawn_for(Vendor::Grok, args, env, false).ok_or("grok not found")?;
        run_blocking(spec, limit).map_err(|e| e.reason(&format!("grok {}", args.join(" "))))
    })
}

fn login_view(seen: &VendorModels) -> Option<bool> {
    match (seen.status, seen.code) {
        (_, Some(Code::NotLoggedIn)) => Some(false),
        (Status::Ok, _) if !seen.stale => Some(true),
        _ => None,
    }
}

fn list_here(force: bool) -> VendorModels {
    crate::rt::block_on(models::probe(Vendor::Grok, force))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const WITH: &str = "Commands:\n  models       List available models and exit\n  update       Check for updates or install a specific version\n";

    fn real(which: &str) -> String {
        let all: Value = serde_json::from_str(include_str!("../../../tests/fixtures/grok-update/check.json")).unwrap();
        all[which].as_str().unwrap().to_string()
    }

    fn ask(help: &str, answer: Result<String, String>) -> (Result<String, String>, Vec<String>) {
        let ran = RefCell::new(vec![]);
        let got = latest_with(&|args, _| {
            ran.borrow_mut().push(args.join(" "));
            if args == ["--help"] { Ok(help.to_string()) } else { answer.clone() }
        });
        (got, ran.into_inner())
    }

    #[test]
    fn _1917_真的_grok_查最新版_只查不裝() {
        let (got, ran) = ask(WITH, Ok(real("newest")));
        assert_eq!(got.as_deref(), Ok("1.0.116"));
        assert_eq!(ran, ["--help", "update --check --json"]);
    }

    #[test]
    fn _1917_沒有這個指令的舊版_不跑它_免得被當成一句話開出對話() {
        let (got, ran) = ask("Commands:\n  models   List\n\nOptions:\n  update   x\n", Ok(real("newest")));
        assert!(got.is_err());
        assert_eq!(ran, ["--help"]);
    }

    #[test]
    fn _1917_連不上或讀不懂_是查不到_不是最新() {
        assert!(ask(WITH, Ok(real("offline"))).0.unwrap_err().contains("Couldn't reach"));
        for bad in ["", "Update available", "{}", r#"{"latestVersion":"soon"}"#] {
            assert!(ask(WITH, Ok(bad.into())).0.is_err(), "{bad}");
        }
        assert!(ask(WITH, Err("逾時".into())).0.is_err());
    }

    #[test]
    fn _1917_登入狀態看_grok_models_的第一行_沿用上次的清單不算登入() {
        let list = "\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
        let see = |first: &str| VendorModels::from_text(Vendor::Grok, &format!("{first}{list}"));
        assert_eq!(login_view(&see("You are not authenticated.")), Some(false), "沒登入照樣列型號");
        let mut inn = see("You are logged in with grok.com.");
        assert_eq!(login_view(&inn), Some(true));
        inn.stale = true;
        inn.code = Some(Code::Timeout);
        assert_eq!(login_view(&inn), None);
        inn.code = Some(Code::NotLoggedIn);
        assert_eq!(login_view(&inn), Some(false));
        assert_eq!(login_view(&VendorModels::unavailable(Vendor::Grok, Code::NotInstalled, "")), None);
    }
}
