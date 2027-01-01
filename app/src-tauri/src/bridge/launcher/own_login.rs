use crate::launch::profiles::OWN_PROGRAMS;
use serde_json::{json, Value};

const STATES: [&str; 3] = ["in", "out", "unknown"];

pub(super) fn is_own(profile: &str) -> bool {
    OWN_PROGRAMS.iter().any(|(id, ..)| *id == profile)
}

fn told(tool: &str) -> &'static str {
    match tool {
        "mcode" => crate::agent_tools::mcode_login_told(),
        "muse" if crate::launch::profiles::muse_code_wanted() => crate::agent_tools::muse_login_told(),
        _ => "unknown",
    }
}

pub(super) fn of_this_computer() -> Vec<(String, &'static str)> {
    OWN_PROGRAMS.iter().map(|(profile, _, tool, _)| (profile.to_string(), told(tool))).collect()
}

pub(super) fn put(profiles: &mut Value, logins: &[(String, &'static str)]) {
    for p in profiles.as_array_mut().into_iter().flatten() {
        let told = logins.iter().find(|(id, state)| p["id"] == id.as_str() && STATES.contains(state));
        if let Some((_, state)) = told {
            p["login"] = json!(state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _1918_每一家自己的程式都回報登入狀態_沒有查法的照實說查不到() {
        assert_eq!(of_this_computer().iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["mcode", "muse"]);
        assert_eq!(told("沒有查法"), "unknown");
    }

    #[test]
    fn _1918_自己的程式登入了沒_寫在那個開法上_沒說的不寫() {
        let mut profiles = json!([{ "id": "claude" }, { "id": "grok" }, { "id": "mcode" }]);
        put(&mut profiles, &[("grok".into(), "in"), ("mcode".into(), "maybe"), ("muse".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude" }, { "id": "grok", "login": "in" }, { "id": "mcode" }]));
        put(&mut profiles, &[("mcode".into(), "unknown"), ("claude".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude", "login": "out" }, { "id": "grok", "login": "in" }, { "id": "mcode", "login": "unknown" }]));
        let mut none = Value::Null;
        put(&mut none, &[("claude".into(), "in")]);
        assert_eq!(none, Value::Null);
    }

    #[cfg(unix)]
    #[test]
    fn _1918_裝了_mcode_就有這個開法_而且真的問得出登入了沒() {
        use crate::bridge::launcher::{LaunchEnv, SystemEnv};
        use crate::nowin::NoWindow;
        const CHILD: &str = "OWN_LOGIN_TEST_CHILD";
        let dir = tempfile::tempdir().unwrap();
        if std::env::var_os(CHILD).is_some() {
            let profiles = crate::launch::profiles::build_default_profiles(dir.path());
            let p = &profiles["mcode"];
            assert_eq!((p.engine.as_str(), p.args.as_slice()), ("acp", ["acp".to_string()].as_slice()));
            let env = SystemEnv::new(dir.path().to_path_buf());
            let asked = (0..200).find_map(|_| {
                std::thread::sleep(std::time::Duration::from_millis(50));
                env.own_logins().into_iter().find(|(id, told)| id == "mcode" && !told.is_empty())
            });
            assert_eq!(asked, Some(("mcode".to_string(), "out")), "帶著別的程式的金鑰去問，會問成登入了");
            return;
        }
        let recorded: Value = serde_json::from_str(include_str!("../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
        for name in ["initialize", "session_list_logged_out", "session_list_logged_in"] {
            std::fs::write(dir.path().join(name), format!("{}\n", recorded[name])).unwrap();
        }
        let at = dir.path().display();
        let mcode = dir.path().join("mcode");
        std::fs::write(&mcode, format!("#!/bin/sh\n[ \"$1\" = acp ] || exit 1\ncat '{at}/initialize'\nif [ -n \"$MINIMAX_API_KEY\" ]; then cat '{at}/session_list_logged_in'; else cat '{at}/session_list_logged_out'; fi\ncat >/dev/null\n")).unwrap();
        std::fs::set_permissions(&mcode, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .no_window()
            .args(["bridge::launcher::own_login::tests::_1918_裝了_mcode_就有這個開法_而且真的問得出登入了沒", "--exact", "--nocapture"])
            .envs([("ASN_MOCK_BIN_DIR", dir.path().as_os_str()), (CHILD, "1".as_ref()), ("MINIMAX_API_KEY", "x".as_ref())])
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&out.stderr));
    }
}
