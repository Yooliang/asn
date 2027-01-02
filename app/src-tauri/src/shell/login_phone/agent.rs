use super::{binary, record, run, verify};
use crate::agent_setup::login::Limits;
use crate::agent_setup::proc::PartnerSpawner;
use crate::bridge::core::BridgeLog;
use crate::device_id;
use crate::relay::{Relay, SetupAsk};
use crate::view_seen;
use serde_json::json;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub const MODE: &str = "relogin_phone";
pub const CAP_VERSION: u32 = 1;
pub const PID_FILE: &str = "login_phone.pid";
pub const SEEN_FILE: &str = "login_phone_seen.json";
pub const GATE_ON_LINE: &str = "login-phone: remote management on, phone authorization accepted";
pub const GATE_OFF_LINE: &str = "login-phone: remote management off, phone authorization not accepted";
pub const NOT_MANAGED_TEXT: &str = concat!("那台沒有開遠端管理，請", headless_on_hint!());
pub const NO_KEY_TEXT: &str = "那台還沒有設備金鑰，請到那台執行 asn-bridge remote pair";
pub const REPLAYED_TEXT: &str = "這個要求已經處理過了，請在手機按重來";
pub const STORE_FAILED_TEXT: &str = "那台讀不到或記不下處理紀錄，沒有開始授權。請到那台檢查 ASN 資料夾的權限和剩餘空間，再按重來";
pub const KEY_UNREADABLE_TEXT: &str = "那台讀不到設備金鑰，沒有開始授權。請到那台檢查 ASN 資料夾的權限，再按重來";
pub const KNOWN_UNREADABLE_TEXT: &str = "那台讀不到認得的設備紀錄，沒有開始授權。請到那台檢查 ASN 資料夾的權限，再按重來";
pub const REMEMBER_FAILED_TEXT: &str = "那台記不下這支手機，沒有開始授權。請到那台檢查 ASN 資料夾的權限和剩餘空間，再按重來";
const TOTAL_MAX_SECS: i64 = 600;

pub struct Config {
    pub resolve: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    pub env: Vec<(String, String)>,
    pub home: PathBuf,
    pub cfg_env: Option<OsString>,
    #[cfg(unix)]
    pub euid: u32,
    #[cfg(unix)]
    pub owner_of: fn(&std::fs::Metadata) -> u32,
    #[cfg(unix)]
    pub floor: PathBuf,
    pub who: fn(&[u8]) -> crate::claude_accounts::Lookup,
    #[cfg(unix)]
    pub gid: u32,
    #[cfg(unix)]
    pub group_of: fn(&std::fs::Metadata) -> u32,
    #[cfg(unix)]
    pub user: String,
    #[cfg(unix)]
    pub group_file: PathBuf,
    #[cfg(unix)]
    pub passwd_file: PathBuf,
    #[cfg(unix)]
    pub refuse_script: bool,
    pub load_key: fn(&std::path::Path) -> Result<device_id::DeviceKey, String>,
    pub expect_exe: Option<PathBuf>,
    pub poll: Duration,
    pub url_polls: u32,
    pub url_every: Duration,
    pub status_polls: u32,
    pub status_every: Duration,
}

impl Config {
    pub fn live() -> Config {
        let mut env: Vec<(String, String)> = crate::launch::config::child_env().into_iter().collect();
        env.extend(crate::agent_setup::claude_login::LOGIN_ENV.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        let (home, cfg_env) = crate::headless_acct::live_login_paths();
        Config {
            resolve: Box::new(|| crate::agent_tools::resolve_binary("claude")),
            env,
            home,
            cfg_env,
            #[cfg(unix)]
            euid: binary::service_uid(),
            #[cfg(unix)]
            owner_of: binary::real_owner,
            #[cfg(unix)]
            floor: PathBuf::from("/"),
            who: crate::claude_accounts::profile_lookup,
            #[cfg(unix)]
            gid: binary::service_gid(),
            #[cfg(unix)]
            group_of: binary::real_group,
            #[cfg(unix)]
            user: binary::service_name(binary::service_uid()),
            #[cfg(unix)]
            group_file: PathBuf::from("/etc/group"),
            #[cfg(unix)]
            passwd_file: PathBuf::from("/etc/passwd"),
            #[cfg(unix)]
            refuse_script: true,
            load_key: device_id::live::key,
            expect_exe: None,
            poll: Duration::from_secs(2),
            url_polls: 120,
            url_every: Duration::from_millis(500),
            status_polls: 5,
            status_every: Duration::from_secs(1),
        }
    }
}

pub struct Agent {
    relay: Arc<Relay>,
    work_dir: PathBuf,
    cfg: Config,
    running: AtomicBool,
    busy: Arc<AtomicBool>,
    gate: Arc<dyn Fn() -> bool + Send + Sync>,
}

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs() as i64).unwrap_or(0)
}

impl Agent {
    pub fn new(relay: Arc<Relay>, work_dir: PathBuf) -> Arc<Agent> {
        Agent::with_config(relay, work_dir, Config::live())
    }

    pub fn with_config(relay: Arc<Relay>, work_dir: PathBuf, cfg: Config) -> Arc<Agent> {
        let log_dir = work_dir.clone();
        let gate = crate::headless_acct::gate_with_lines(work_dir.clone(), GATE_ON_LINE, GATE_OFF_LINE, move |l| BridgeLog::new(Some(log_dir.join("bridge.log"))).line(&l));
        let agent = Arc::new(Agent { relay, work_dir, cfg, running: AtomicBool::new(false), busy: Arc::new(AtomicBool::new(false)), gate: Arc::new(gate) });
        let gate = agent.gate.clone();
        agent.relay.set_caps_source("login_phone", Arc::new(move || gate().then(|| json!({ "login_phone": CAP_VERSION }))));
        agent
    }

    fn log(&self) -> BridgeLog {
        BridgeLog::new(Some(self.work_dir.join("bridge.log")))
    }

    fn say(&self, line: &str) {
        self.log().line(&format!("login-phone: {line}"));
    }

    pub fn reap_stale(&self) {
        if crate::agent_setup::proc::reap_stale(&self.work_dir.join(PID_FILE)) {
            self.say("reaped a leftover authorization process");
        }
    }

    pub async fn on_report(self: Arc<Self>) {
        if !self.relay.presence_reported() {
            return;
        }
        if !(self.gate)() {
            if self.relay.take_setup_request_for_mode(MODE).is_some() {
                self.say("request answered: remote management off");
                self.report(false, NOT_MANAGED_TEXT).await;
            }
            return;
        }
        let Some(ask) = self.relay.take_setup_request_for_mode(MODE) else { return };
        if self.running.swap(true, Ordering::SeqCst) {
            self.say("request ignored: another authorization is running");
            return;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            me.handle(ask).await;
            me.running.store(false, Ordering::SeqCst);
        });
    }

    async fn report(&self, ok: bool, text: &str) {
        if !self.relay.try_report_setup_result(ok, &crate::cloud_node::relay_words(&self.relay, text), None).await {
            self.say("result report did not arrive");
        }
    }

    pub async fn handle(self: &Arc<Self>, ask: SetupAsk) {
        let (ok, text) = match self.decide_and_run(ask).await {
            Ok(done) => done,
            Err(text) => (false, text),
        };
        self.report(ok, &text).await;
    }

    async fn decide_and_run(self: &Arc<Self>, ask: SetupAsk) -> Result<(bool, String), String> {
        let dir = self.work_dir.clone();
        if !(self.gate)() {
            return Err(NOT_MANAGED_TEXT.to_string());
        }
        let d = ask.device.as_ref().ok_or_else(|| verify::BAD_FORMAT.to_string())?;
        if ask.kind != "claude" {
            return Err(verify::BAD_FORMAT.to_string());
        }
        let now = now_s();
        match view_seen::check_unseen_in(&dir, SEEN_FILE, &d.rid, now) {
            Ok(()) => {}
            Err(e) if e == view_seen::ALREADY_SEEN => return Err(REPLAYED_TEXT.to_string()),
            Err(e) => {
                self.say(&format!("seen file unreadable: {e}"));
                return Err(STORE_FAILED_TEXT.to_string());
            }
        }
        if !device_id::live::key_exists(&dir) {
            return Err(NO_KEY_TEXT.to_string());
        }
        let load = self.cfg.load_key;
        let key_dir = dir.clone();
        let key = tokio::task::spawn_blocking(move || load(&key_dir)).await.map_err(|e| e.to_string()).and_then(|r| r).map_err(|e| {
            self.say(&format!("device key unreadable: {e}"));
            KEY_UNREADABLE_TEXT.to_string()
        })?;
        let known = device_id::live::known(&dir).map_err(|e| {
            self.say(&format!("known devices unreadable: {e}"));
            KNOWN_UNREADABLE_TEXT.to_string()
        })?;
        let live = match record::peek(&dir, crate::heartbeat::now_ms()) {
            Ok(record::Peek::Live(l)) => Some(l),
            Ok(_) => None,
            Err(e) => {
                self.say(&format!("pair record unreadable: {e}"));
                None
            }
        };
        let my_pub = key.public_b64();
        let me = verify::Me { node: &self.relay.node, sign_pub: &my_pub };
        let ask_in = verify::Ask { payload: &d.payload, sig: &d.sig, rid: &d.rid, p_node: &d.p_node, backend_pub: d.p_sign_pub.as_deref() };
        let approved = match verify::evaluate(&me, &ask_in, &known, live.as_ref().map(|l| l.code.as_str()), now) {
            Ok(a) => a,
            Err(denied) => {
                self.say(&format!("request refused: {}", denied.why));
                if denied.counts {
                    if let Some(l) = &live {
                        if record::fail(&dir, &l.code) == record::Failed::Voided {
                            self.say("pairing code voided after too many failed proofs");
                        }
                    }
                }
                return Err(denied.text.to_string());
            }
        };
        if let Err(e) = view_seen::record_in(&dir, SEEN_FILE, &approved.req.rid, approved.req.exp, now) {
            self.say(&format!("cannot record request id: {e}"));
            return Err(STORE_FAILED_TEXT.to_string());
        }
        if let verify::Trust::Paired { sign_pub, replaces_old } = &approved.trust {
            self.remember_phone(&approved.req.p_node, sign_pub, *replaces_old, live.as_ref().map(|l| l.code.as_str())).await?;
        }
        let checked = {
            let rules = binary::Rules {
                #[cfg(unix)]
                euid: self.cfg.euid,
                #[cfg(unix)]
                owner_of: &self.cfg.owner_of,
                #[cfg(unix)]
                group_of: &self.cfg.group_of,
                #[cfg(unix)]
                gid: self.cfg.gid,
                #[cfg(unix)]
                user: &self.cfg.user,
                #[cfg(unix)]
                group_file: &self.cfg.group_file,
                #[cfg(unix)]
                passwd_file: &self.cfg.passwd_file,
                #[cfg(unix)]
                floor: &self.cfg.floor,
                #[cfg(unix)]
                refuse_script: self.cfg.refuse_script,
                #[cfg(not(unix))]
                _unused: std::marker::PhantomData,
            };
            binary::check((self.cfg.resolve)(), &rules).map_err(|(text, why)| {
                self.say(&format!("claude binary refused: {why}"));
                text.to_string()
            })?
        };
        let (keep_home, keep_cfg, keep_who, keep_log) = (self.cfg.home.clone(), self.cfg.cfg_env.clone(), self.cfg.who, self.log());
        tokio::task::spawn_blocking(move || run::keep_current(&keep_home, keep_cfg, &keep_who, &keep_log)).await.map_err(|e| {
            self.say(&format!("keeping current account failed to run: {e}"));
            run::KEEP_FAILED_TEXT.to_string()
        })??;
        let short_id = run::new_short_id().map_err(str::to_string)?;
        let total_s = (approved.req.exp - now_s()).clamp(1, TOTAL_MAX_SECS);
        let log = Arc::new(self.log());
        let plan = run::Plan {
            busy: self.busy.clone(),
            engine: run::PhoneEngine { exe: checked.path.clone(), env: self.cfg.env.clone(), home: self.cfg.home.clone(), cfg_env: self.cfg.cfg_env.clone(), status_polls: self.cfg.status_polls, status_every: self.cfg.status_every, log: log.clone() },
            spawner: PartnerSpawner { pid_file: dir.join(PID_FILE), env: self.cfg.env.clone(), expect_exe: self.cfg.expect_exe.clone().unwrap_or_else(|| checked.path.clone()) },
            phone: run::RelayPhone { relay: self.relay.clone(), key, req: approved.req.clone(), short_id, code_exp: now_s() + total_s, poll: self.cfg.poll, log: log.clone() },
            limits: Limits { total: Duration::from_secs(total_s as u64), poll: self.cfg.url_every, url_polls: self.cfg.url_polls, exit_wait: Duration::from_secs(60), rounds: 1 },
            log,
        };
        self.say("authorization started");
        Ok(run::run(plan).await)
    }

    async fn remember_phone(&self, p_node: &str, sign_pub: &str, replaces_old: bool, code: Option<&str>) -> Result<(), String> {
        let name = device_id::unnamed_clue(p_node, true);
        let dir = self.work_dir.clone();
        let (n, s) = (p_node.to_string(), sign_pub.to_string());
        let saved = tokio::task::spawn_blocking(move || device_id::live::pair_phone(&dir, &n, &name, &s, crate::heartbeat::now_ms())).await;
        if let Err(e) = saved.map_err(|e| e.to_string()).and_then(|r| r) {
            self.say(&format!("cannot remember paired phone: {e}"));
            return Err(REMEMBER_FAILED_TEXT.to_string());
        }
        if let Some(code) = code {
            record::consume(&self.work_dir, code);
        }
        self.say(&format!("phone paired fp={}{}", device_id::fp_grouped(sign_pub), if replaces_old { " (replaced old key)" } else { "" }));
        device_id::live::alert(&self.relay, p_node, if replaces_old { "repaired" } else { "first" }, sign_pub).await;
        Ok(())
    }
}
