use super::agent::{Agent, Config};
use super::fake_claude::{self, Fake, GOOD_CODE};
use super::fake_relay::{self, FakeRelay};
use super::test_world::*;
use super::{binary, record};
use crate::bridge;
use crate::device_id::{self, load_or_create, DeviceKey};
use crate::relay::{setup_ask_of, Relay, SetupAsk};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

pub struct Rig {
    pub root: tempfile::TempDir,
    pub work: PathBuf,
    pub fake: Fake,
    pub relay_srv: FakeRelay,
    pub relay: Arc<Relay>,
    pub node_key: DeviceKey,
    pub phone_key: DeviceKey,
    pub agent: Arc<Agent>,
    _keys: tempfile::TempDir,
}

pub fn config_for(fake: &Fake, root: &std::path::Path) -> Config {
    let exe = fake.exe.clone();
    Config {
        resolve: Box::new(move || Some(exe.clone())),
        env: vec![("PATH".into(), "/usr/bin:/bin".into()), ("HOME".into(), fake.home.display().to_string()), ("CLAUDE_CODE_FULL_SIGN_IN_LINK".into(), "1".into())],
        home: fake.home.clone(),
        cfg_env: None,
        euid: binary::service_uid(),
        owner_of: binary::real_owner,
        floor: root.to_path_buf(),
        who: super::save_acct_tests::who,
        gid: binary::service_gid(),
        group_of: binary::real_group,
        user: String::new(),
        group_file: root.join("no-group-file"),
        passwd_file: root.join("no-passwd-file"),
        refuse_script: false,
        load_key: |d| load_or_create(d, &crate::auth::PlainFile),
        expect_exe: std::fs::canonicalize("/bin/sh").ok(),
        poll: Duration::from_millis(20),
        url_polls: 40,
        url_every: Duration::from_millis(25),
        status_polls: 5,
        status_every: Duration::from_millis(10),
    }
}

impl Rig {
    pub fn new() -> Rig {
        Rig::with(|_| {})
    }

    pub fn with(tune: impl FnOnce(&mut Config)) -> Rig {
        let root = tempfile::tempdir().unwrap();
        let fake = fake_claude::install(root.path());
        let work = root.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        crate::settings::account_security::put(&work, "remote_launch", true).unwrap();
        let node_key = load_or_create(&work, &crate::auth::PlainFile).unwrap();
        let (keys, phone_key) = key();
        let relay_srv = fake_relay::start();
        *relay_srv.script.answer.lock().unwrap() = Some(GOOD_CODE.to_string());
        let relay = Arc::new(Relay::new(relay_srv.url.clone(), "node-key".into(), T_NODE.into(), "w".into()));
        let mut cfg = config_for(&fake, root.path());
        tune(&mut cfg);
        let agent = Agent::with_config(relay.clone(), work.clone(), cfg);
        Rig { root, work, fake, relay_srv, relay, node_key, phone_key, agent, _keys: keys }
    }

    pub fn node_pub(&self) -> String {
        self.node_key.public_b64()
    }

    pub fn phone_pub(&self) -> String {
        self.phone_key.public_b64()
    }

    pub fn pair_phone(&self) {
        device_id::live::pair_phone(&self.work, P_NODE, "手機", &self.phone_pub(), 1).unwrap();
    }

    pub fn issue_code(&self) -> String {
        record::issue(&self.work, crate::heartbeat::now_ms()).unwrap().0.to_string()
    }

    pub fn request(&self, code: Option<&str>) -> (Built, SetupAsk) {
        let b = build_with(&self.phone_key, &self.node_pub(), &self.phone_pub(), now_s(), code);
        let ask = ask_of(&b, &self.phone_pub());
        (b, ask)
    }

    pub fn set_presence(&self, ask_fields: Value) {
        *self.relay_srv.script.presence.lock().unwrap() = ask_fields;
    }

    pub fn results(&self) -> Vec<(bool, String)> {
        self.relay_srv.bodies("asn_setup_result").iter().map(|b| (b["ok"].as_bool().unwrap(), b["detail"].as_str().unwrap().to_string())).collect()
    }

    pub fn last_result(&self) -> (bool, String) {
        self.results().pop().expect("有回報結果")
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.work.join("bridge.log")).unwrap_or_default()
    }

    pub fn sealed_puts(&self) -> Vec<Value> {
        self.relay_srv.bodies("asn_setup_code_put")
    }
}

pub fn ask_of(b: &Built, backend_pub: &str) -> SetupAsk {
    setup_ask_of(&presence_fields(b, backend_pub)).unwrap()
}

pub fn presence_fields(b: &Built, backend_pub: &str) -> Value {
    json!({
        "setup_requested": true, "setup_requested_by": "user-1", "setup_mode": "relogin_phone",
        "setup_rid": b.rid(), "setup_payload": b.payload, "setup_sig": b.sig, "setup_p_node": P_NODE, "setup_p_sign_pub": backend_pub,
    })
}
