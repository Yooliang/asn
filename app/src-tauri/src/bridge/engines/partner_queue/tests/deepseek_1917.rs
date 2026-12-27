use super::*;
use crate::launch::profiles::dsh_profile;

struct DshEnv(PathBuf);

impl QueueEnv for DshEnv {
    fn config(&self) -> Result<LaunchConfig, String> {
        let profiles = HashMap::from([("deepseek".to_string(), dsh_profile("dsh"))]);
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.0.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

#[test]
fn 設定_deepseek_自己的程式_1917_走標準_acp_名單寫_deepseek_帶得到它的資料夾() {
    let d = tempfile::tempdir().unwrap();
    let c = build_cfg(&DshEnv(d.path().to_path_buf()), &req("deepseek", "小深", d.path()), d.path()).unwrap();
    assert_eq!((c.protocol.as_str(), c.roster_engine.as_str(), c.label.as_str()), ("acp", "deepseek", "DeepSeek"));
    assert_eq!(c.args, ["--profile", "acp"]);
    assert_eq!(c.env_pass, ["DSH_HOME"]);
}
