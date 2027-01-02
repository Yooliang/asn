#[path = "login_phone/agent.rs"]
pub mod agent;
#[path = "login_phone/bind_cmd.rs"]
pub mod bind_cmd;
#[path = "../vendors/claude/claude_login_phone_binary.rs"]
pub mod binary;
#[path = "login_phone/pair_cmd.rs"]
pub mod pair_cmd;
#[path = "login_phone/record.rs"]
pub mod record;
#[path = "login_phone/run.rs"]
pub mod run;
#[path = "../vendors/claude/claude_login_phone_verify.rs"]
pub mod verify;
#[path = "../vendors/claude/claude_login_phone_words.rs"]
pub mod words;

pub use agent::Agent;

#[cfg(test)]
#[path = "login_phone/test_world_tests.rs"]
pub mod test_world;
#[cfg(test)]
#[path = "../vendors/claude/claude_login_phone_verify_tests.rs"]
mod verify_tests;
#[cfg(test)]
#[path = "login_phone/phone_pair_tests.rs"]
mod phone_pair_tests;
#[cfg(test)]
#[path = "login_phone/record_tests.rs"]
mod record_tests;
#[cfg(all(test, unix))]
#[path = "../vendors/claude/claude_login_phone_binary_tests.rs"]
mod binary_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/pair_cmd_tests.rs"]
mod pair_cmd_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/bind_cmd_tests.rs"]
mod bind_cmd_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/fake_relay_tests.rs"]
pub mod fake_relay;
#[cfg(all(test, unix))]
#[path = "../vendors/claude/claude_login_phone_fake_tests.rs"]
pub mod fake_claude;
#[cfg(all(test, unix))]
#[path = "login_phone/rig_tests.rs"]
pub mod rig;
#[cfg(all(test, unix))]
#[path = "login_phone/agent_tests.rs"]
mod agent_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/agent_more_tests.rs"]
mod agent_more_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/save_acct_tests.rs"]
mod save_acct_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/gate_tests.rs"]
mod gate_tests;
#[cfg(all(test, unix))]
#[path = "login_phone/guard_tests.rs"]
mod guard_tests;
#[cfg(all(test, unix))]
#[path = "../vendors/claude/claude_login_phone_words_tests.rs"]
mod words_tests;
