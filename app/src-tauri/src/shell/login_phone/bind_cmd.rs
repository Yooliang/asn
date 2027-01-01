use super::pair_cmd;
use crate::device_id::live::KeyLoader;
use crate::key_bind::{self, BindEnd};
use crate::relay::Relay;
use std::path::Path;
use std::time::Duration;

pub const IN_PARTNER_WINDOW: &str = "這個命令不能在夥伴視窗裡執行，因為短碼會出現在夥伴看得到的畫面上。請改用 SSH 或本機終端執行 asn-bridge remote bind";
pub const WRONG_ACCOUNT: &str = "請用跑 asn-bridge 的那個帳號執行（例如 sudo -u 帳號名 asn-bridge remote bind）";

pub struct Setup<'a> {
    pub dir: &'a Path,
    pub partner_window: bool,
    pub service_uid: u32,
    pub owner_of: &'a dyn Fn(&Path) -> Option<u32>,
    pub relay: &'a Relay,
    pub load: KeyLoader,
    pub poll: Duration,
}

pub async fn execute(s: &Setup<'_>, say: &dyn Fn(&str)) -> Result<(), String> {
    if s.partner_window {
        return Err(IN_PARTNER_WINDOW.to_string());
    }
    if (s.owner_of)(s.dir).is_some_and(|uid| uid != s.service_uid) {
        return Err(WRONG_ACCOUNT.to_string());
    }
    let log_file = crate::bridge::core::BridgeLog::new(Some(s.dir.join("bridge.log")));
    let log = |line: &str| log_file.line(&format!("{}{line}", key_bind::LOG_PREFIX));
    match key_bind::bind(s.relay, s.dir, s.load.clone(), say, &log, s.poll).await.map_err(|e| crate::cloud_node::login_words(s.dir, &e))? {
        BindEnd::AlreadySigned => say(key_bind::ALREADY_TEXT),
        BindEnd::Done => say(key_bind::DONE_TEXT),
    }
    Ok(())
}

pub fn run() -> i32 {
    let home = crate::home::resolve();
    let id = match crate::identity::resolve_in(&home) {
        Ok(i) => i,
        Err(e) => {
            elog!("asn-bridge：認不出這台的節點代號或金鑰（還沒執行 asn-bridge login？）：{e}");
            return 2;
        }
    };
    let dir = crate::identity::work_dir(&id.relay_home, &id.node);
    let relay = Relay::new(id.base_url.clone(), id.key.clone(), id.node.clone(), crate::default_window_name(&id.node));
    let setup = Setup {
        dir: &dir,
        partner_window: pair_cmd::in_partner_window(|v| std::env::var_os(v).is_some_and(|x| !x.is_empty())),
        service_uid: super::binary::service_uid(),
        owner_of: &pair_cmd::owner_uid,
        relay: &relay,
        load: std::sync::Arc::new(crate::device_id::live::key),
        poll: key_bind::BIND_POLL,
    };
    match crate::rt::block_on(execute(&setup, &|line| olog!("{line}"))) {
        Ok(()) => 0,
        Err(e) => {
            elog!("asn-bridge：{e}");
            1
        }
    }
}
