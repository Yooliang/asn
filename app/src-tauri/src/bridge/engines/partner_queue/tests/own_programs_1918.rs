use super::*;
use crate::launch::profiles::{own_profile, OWN_PROGRAMS};

struct OwnEnv(PathBuf);

impl QueueEnv for OwnEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let profiles = OWN_PROGRAMS.iter().map(|(id, label, program, args)| (id.to_string(), own_profile(label, program, args))).collect();
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.0.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

#[test]
fn _1918_deepseek_和_minimax_自己的程式_走標準_acp_名單寫它自己的名字() {
    let d = tempfile::tempdir().unwrap();
    let built = |profile: &str| build_cfg(&OwnEnv(d.path().to_path_buf()), &req(profile, "小深", d.path()), d.path()).unwrap();
    let c = built("deepseek");
    assert_eq!((c.protocol.as_str(), c.roster_engine.as_str(), c.label.as_str(), c.command.as_str()), ("acp", "deepseek", "DeepSeek", "dsh"));
    assert_eq!((c.args, c.env_pass), (vec!["--profile".to_string(), "acp".into()], vec!["DSH_HOME".to_string()]), "帶得到它自己的資料夾");
    let c = built("minimax");
    assert_eq!((c.protocol.as_str(), c.roster_engine.as_str(), c.label.as_str(), c.command.as_str()), ("acp", "minimax", "MiniMax Code", "mcode"));
    assert_eq!((c.args, c.env_pass), (vec!["acp".to_string()], Vec::<String>::new()));
}
