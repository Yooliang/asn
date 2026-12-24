use super::record;
use crate::bridge;
use crate::device_id;
use crate::device_relay::pair;
use std::path::Path;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum PairCmd {
    Pair,
    Fingerprint,
}

pub const IN_PARTNER_WINDOW: &str = "這個命令不能在夥伴視窗裡執行，因為配對碼會出現在夥伴看得到的畫面上。請改用 SSH 或本機終端執行 asn-bridge remote pair";
pub const MANAGEMENT_OFF: &str = "遠端管理還沒開，手機授權不會生效。請先到電腦或網頁版 ASN 的「設定 → 安全性」打開「允許我的其他設備替這台開新夥伴」（全帳號），再執行 asn-bridge remote pair";
pub const NO_KEY: &str = "這台還沒有設備金鑰。asn-bridge remote fingerprint 只查看、不會產生；請先執行 asn-bridge remote pair，它會產生金鑰並一起印出指紋";
pub const WRONG_ACCOUNT: &str = "請用跑 asn-bridge 的那個帳號執行（例如 sudo -u 帳號名 asn-bridge remote pair）";
pub const PUBLISH_FAILED: &str = "這台的設備公鑰沒有上傳成功（網路或後台的問題），手機取不到這台的金鑰。請檢查網路後再執行一次 asn-bridge remote pair";
pub const PUBLISH_NEEDS_BIND: &str = "這台的設備金鑰還沒被你的帳號核准，手機取不到這台的金鑰。請先執行 asn-bridge remote bind 核准，再執行 asn-bridge remote pair";
pub const KEY_UNREADABLE: &str = "讀不到這台的設備金鑰，沒有產生配對碼";
pub const RECORD_FAILED: &str = "存不下配對碼，沒有產生";
pub const MARKER_VARS: [&str; 2] = ["WEZTERM_PANE", "WEZTERM_UNIX_SOCKET"];

pub fn in_partner_window(is_set: impl Fn(&str) -> bool) -> bool {
    MARKER_VARS.iter().any(|v| is_set(v))
}

pub struct Setup<'a> {
    pub dir: &'a Path,
    pub node: &'a str,
    pub now_ms: u64,
    pub partner_window: bool,
    pub service_uid: u32,
    pub owner_of: &'a dyn Fn(&Path) -> Option<u32>,
    pub publish: &'a dyn Fn() -> Result<crate::key_bind::KeyState, String>,
    pub device_name: &'a dyn Fn() -> Result<Option<String>, String>,
    pub load_key: &'a dyn Fn(&Path) -> Result<device_id::DeviceKey, String>,
}

pub const NAME_LOOKUP_FAILED: &str = "這次查不到（網路或後台的問題），手機上的名字請用節點代號和指紋核對";
pub const NAME_LOOKUP_FAILED_SIGNED: &str = "這次查不到（網路或後台的問題），手機上請用節點代號核對";

fn fingerprint_lines(node: &str, sign_pub: &str) -> String {
    format!("這台：節點代號 {node}\n指紋：{}", device_id::fp_grouped(sign_pub))
}

fn name_line(dir: &Path, node: &str, found: Result<Option<String>, String>, signed: bool) -> String {
    match found {
        Ok(Some(name)) => format!("設備名：{name}"),
        Ok(None) => format!("設備名：後台沒有登記名字，手機上會顯示「{}」", device_id::unnamed_clue(node, false)),
        Err(e) => {
            crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log"))).line(&format!("remote pair: device name lookup failed: {e}"));
            format!("設備名：{}", if signed { NAME_LOOKUP_FAILED_SIGNED } else { NAME_LOOKUP_FAILED })
        }
    }
}

pub fn execute(cmd: PairCmd, s: &Setup) -> Result<String, String> {
    match cmd {
        PairCmd::Fingerprint => {
            if !device_id::live::key_exists(s.dir) {
                return Err(NO_KEY.to_string());
            }
            let key = (s.load_key)(s.dir).map_err(|e| {
                elog!("asn-bridge：讀設備金鑰失敗：{e}");
                KEY_UNREADABLE.to_string()
            })?;
            Ok(fingerprint_lines(s.node, &key.public_b64()))
        }
        PairCmd::Pair => {
            if s.partner_window {
                return Err(IN_PARTNER_WINDOW.to_string());
            }
            if (s.owner_of)(s.dir).is_some_and(|uid| uid != s.service_uid) {
                return Err(WRONG_ACCOUNT.to_string());
            }
            if !bridge::remote_management_on(s.dir) {
                return Err(MANAGEMENT_OFF.to_string());
            }
            let key = (s.load_key)(s.dir).map_err(|e| {
                elog!("asn-bridge：讀設備金鑰失敗：{e}");
                KEY_UNREADABLE.to_string()
            })?;
            let state = (s.publish)().map_err(|e| {
                elog!("asn-bridge：上傳設備公鑰失敗：{e}");
                if e.contains("sign_required") { PUBLISH_NEEDS_BIND.to_string() } else { PUBLISH_FAILED.to_string() }
            })?;
            if state == crate::key_bind::KeyState::NeedsBind {
                return Err(PUBLISH_NEEDS_BIND.to_string());
            }
            let (code, exp_ms) = record::issue(s.dir, s.now_ms).map_err(|e| {
                elog!("asn-bridge：{e}");
                RECORD_FAILED.to_string()
            })?;
            crate::bridge::core::BridgeLog::new(Some(s.dir.join("bridge.log"))).line(&format!("remote pair issued exp_ms={exp_ms}"));
            let signed = state == crate::key_bind::KeyState::Signed;
            let found_name = (s.device_name)();
            let has_name = matches!(found_name, Ok(Some(_)));
            let name = name_line(s.dir, s.node, found_name, signed);
            let key_line = crate::key_bind::status_line(Some(state));
            let (fp_line, guide) = if signed {
                let what = if has_name { "設備名和節點代號" } else { "節點代號" };
                (String::new(), format!("請在手機上打開這台的授權，確認{what}是這台，再輸入配對碼；這台已登記為你本人，手機不用核對指紋。"))
            } else {
                (format!("\n指紋：{}", device_id::fp_grouped(&key.public_b64())), "請在手機上打開這台的授權，核對上面的指紋，再輸入配對碼。".to_string())
            };
            Ok(format!(
                "這台：節點代號 {}\n{name}\n{key_line}{fp_line}\n配對碼：{}\n配對碼 {} 分鐘內有效，只能用一次。\n{guide}\n遠端管理：已開啟",
                s.node,
                pair::display(&code),
                record::TTL_MS / 60_000,
            ))
        }
    }
}

#[cfg(unix)]
pub(super) fn owner_uid(p: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(p).ok().map(|m| m.uid())
}

#[cfg(not(unix))]
pub(super) fn owner_uid(_p: &Path) -> Option<u32> {
    None
}

pub fn run(cmd: PairCmd) -> i32 {
    let home = crate::home::resolve();
    let id = match crate::identity::resolve_in(&home) {
        Ok(i) => i,
        Err(e) => {
            elog!("asn-bridge：認不出這台的節點代號或金鑰（還沒執行 asn-bridge login？）：{e}");
            return 2;
        }
    };
    let dir = crate::identity::work_dir(&id.relay_home, &id.node);
    let relay = crate::relay::Relay::new(id.base_url.clone(), id.key.clone(), id.node.clone(), crate::default_window_name(&id.node));
    let publish = || {
        let log_file = crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log")));
        let say = |line: &str| log_file.line(&format!("{}{line}", crate::key_bind::LOG_PREFIX));
        let load: device_id::live::KeyLoader = std::sync::Arc::new(device_id::live::key);
        match crate::rt::block_on(crate::key_bind::publish_once(&relay, &dir, load, &say)) {
            Some(state @ (crate::key_bind::KeyState::Signed | crate::key_bind::KeyState::Unsigned | crate::key_bind::KeyState::Unknown)) => Ok(state),
            Some(crate::key_bind::KeyState::NeedsBind) => Err("sign_required".to_string()),
            None => Err("publish failed".to_string()),
        }
    };
    let device_name = || crate::rt::block_on(relay.list()).map(|v| crate::bridge::core::dev_prefix::own_device_name(&v, &id.node));
    let setup = Setup {
        dir: &dir,
        node: &id.node,
        now_ms: crate::heartbeat::now_ms(),
        partner_window: in_partner_window(|v| std::env::var_os(v).is_some_and(|x| !x.is_empty())),
        service_uid: super::binary::service_uid(),
        owner_of: &owner_uid,
        publish: &publish,
        device_name: &device_name,
        load_key: &device_id::live::key,
    };
    match execute(cmd, &setup) {
        Ok(text) => {
            olog!("{text}");
            0
        }
        Err(e) => {
            elog!("asn-bridge：{e}");
            1
        }
    }
}
