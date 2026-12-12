//! `asn-bridge remote on|off|status`（#2863）：無視窗橋沒有設定頁，遠端管理的三個開關用這個子命令看與改。
//! 讀一律走 `bridge::read_settings`、寫一律走 `bridge::update_settings`（唯一會動 bridge.json 的路徑），這裡不另寫一份讀寫。
//! - 遠端管理＝bridge.json 的 allow_remote_launch：總開關（看畫面、開關視窗、打字都要它開著）
//! - 遠端打字＝!remote_input_off（預設允許）；手機可看＝!mobile_view_off（預設允許）。兩項只有遠端管理開著才有作用
//! 輸出給人看的字不出現欄位名；欄位名只留在這份註解與 log。
use crate::bridge::{self, BridgeSettings};
use crate::device_id::{self, KnownPeer, KnownPeers};
use std::path::Path;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Which {
    /// 遠端管理（總開關）
    Manage,
    /// 遠端打字
    Input,
    /// 手機可看
    Mobile,
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum RemoteCmd {
    Status,
    Set(Which, bool),
    Pair(crate::login_phone::pair_cmd::PairCmd),
    ForgetPhone(String),
}

/// 解析 `remote` 後面的參數。沒給或打錯回錯誤句（呼叫端會接著印用法）
pub fn parse(args: &[String]) -> Result<RemoteCmd, String> {
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    let onoff = |v: &str| match v {
        "on" => Ok(true),
        "off" => Ok(false),
        other => Err(format!("remote 要接 on 或 off，不認得：{other}")),
    };
    match a.as_slice() {
        [] => Err("remote 後面要接 on、off 或 status".into()),
        ["status"] => Ok(RemoteCmd::Status),
        ["pair"] => Ok(RemoteCmd::Pair(crate::login_phone::pair_cmd::PairCmd::Pair)),
        ["fingerprint"] => Ok(RemoteCmd::Pair(crate::login_phone::pair_cmd::PairCmd::Fingerprint)),
        ["on" | "off"] => Ok(RemoteCmd::Set(Which::Manage, onoff(a[0])?)),
        ["input", v] => Ok(RemoteCmd::Set(Which::Input, onoff(v)?)),
        ["mobile", v] => Ok(RemoteCmd::Set(Which::Mobile, onoff(v)?)),
        ["input" | "mobile"] => Err(format!("remote {} 後面要接 on 或 off", a[0])),
        ["forget-phone", who] if !who.trim().is_empty() => Ok(RemoteCmd::ForgetPhone(who.trim().to_string())),
        ["forget-phone", ..] => Err(FORGET_NEEDS_WHO.into()),
        [first, ..] => Err(format!("remote 不認得的參數：{first}")),
    }
}

pub const FORGET_NEEDS_WHO: &str = "remote forget-phone 後面要接一支手機：設備名、指紋（前 4 碼以上）或節點代號，asn-bridge remote status 列得出來";

pub const NO_PHONES: &str = "已配對的手機：沒有（要讓手機授權這台：asn-bridge remote pair）";

pub const PHONES_UNREADABLE: &str = "已配對的手機：讀不到這台記住的設備，沒辦法列出";

fn phone_name(p: &KnownPeer) -> String {
    let n = device_id::owner_given_name(p);
    if n.is_empty() { device_id::unnamed_clue(&p.node, true) } else { n.to_string() }
}

fn paired_phones(k: &KnownPeers) -> Vec<&KnownPeer> {
    k.peers.iter().filter(|p| p.paired_at.is_some()).collect()
}

pub fn phones_text(k: &KnownPeers) -> String {
    let phones = paired_phones(k);
    if phones.is_empty() {
        return NO_PHONES.to_string();
    }
    let rows: Vec<String> = phones
        .iter()
        .map(|p| format!("  {}　指紋 {}　配對時間 {}", phone_name(p), device_id::fp_grouped(&p.sign_pub), crate::quota_core::iso_secs(p.paired_at.unwrap_or(0) as i64)))
        .collect();
    format!("已配對的手機（{} 支；要忘記一支：asn-bridge remote forget-phone <設備名或指紋>）：\n{}", phones.len(), rows.join("\n"))
}

fn matches(p: &KnownPeer, who: &str) -> bool {
    let fp_in: String = who.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
    p.node == who || phone_name(p) == who || (fp_in.len() >= 4 && device_id::fingerprint(&p.sign_pub).starts_with(&fp_in))
}

pub fn pick_phone<'a>(k: &'a KnownPeers, who: &str) -> Result<&'a KnownPeer, String> {
    let found: Vec<&KnownPeer> = paired_phones(k).into_iter().filter(|p| matches(p, who)).collect();
    match found.as_slice() {
        [one] => Ok(one),
        [] => Err(format!("找不到這支已配對的手機：{who}。asn-bridge remote status 列得出這台已配對的手機")),
        many => Err(format!(
            "符合「{who}」的手機不只一支，沒有忘記任何一支。請改用指紋：{}",
            many.iter().map(|p| format!("{}（{}）", phone_name(p), device_id::fp_grouped(&p.sign_pub))).collect::<Vec<_>>().join("、")
        )),
    }
}

pub fn forget_phone(dir: &Path, who: &str) -> Result<String, String> {
    let known = device_id::live::known(dir)?;
    let p = pick_phone(&known, who)?;
    let (node, name, fp) = (p.node.clone(), phone_name(p), device_id::fp_grouped(&p.sign_pub));
    if !device_id::live::forget(dir, &node)? {
        return Err(format!("手機「{name}」已經不在這台記住的設備裡"));
    }
    crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log"))).line(&format!("remote forget-phone fp8={}", device_id::fp8(&p.sign_pub)));
    Ok(format!("已忘記手機「{name}」（指紋 {fp}）。它之後要授權這台得重新配對（asn-bridge remote pair）；其他已配對的手機不受影響。\n手機遺失或不用了，也請從帳號的設備清單移除它。"))
}

pub const PAIR_NEEDS_BACKEND: &str = "配對要連後台，請直接執行 asn-bridge remote pair";

const NEED_MANAGE: &str = "先 asn-bridge remote on";

fn word(on: bool) -> &'static str {
    if on { "開" } else { "關" }
}

/// 三項的白話狀態。遠端管理關著時，另兩項顯示「無作用」（它們自己的值仍照實寫在括號裡）
pub fn status_text(s: &BridgeSettings) -> String {
    let manage = s.allow_remote_launch;
    let (input, mobile) = (!s.remote_input_off, !s.mobile_view_off);
    let sub = |on: bool, cmd: &str| {
        if manage {
            format!("{}（要{}：asn-bridge remote {cmd} {}）", word(on), word(!on), if on { "off" } else { "on" })
        } else {
            format!("無作用（{NEED_MANAGE}；它自己設的是{}）", word(on))
        }
    };
    format!(
        "遠端管理：{}（要{}：asn-bridge remote {}）\n遠端打字：{}\n手機可看：{}",
        word(manage),
        word(!manage),
        if manage { "off" } else { "on" },
        sub(input, "input"),
        sub(mobile, "mobile"),
    )
}

fn confirm_text(which: Which, on: bool, s: &BridgeSettings) -> String {
    match (which, on) {
        (Which::Manage, true) => "已開啟遠端管理。\n注意：同一個帳號的其他設備現在可以看這台的終端畫面、替這台開關視窗；遠端打字與手機可看目前也是開的（可用 asn-bridge remote input off、asn-bridge remote mobile off 分別關掉）。\n要再關閉請執行 asn-bridge remote off。\n要讓手機授權這台，請在 SSH 或本機終端執行 asn-bridge remote pair。".to_string()
            + if cfg!(target_os = "linux") { "\n這台如果還沒有內建終端需要的 WezTerm，要重新啟動 asn-bridge run 之後才會開始下載。" } else { "" },
        // 事實依據：新請求每一輪都重讀設定（view_poll::run_view_poller）；進行中的觀看每 15 秒查一次（view_stream::CTL_EVERY_MS）、打字在下一批按鍵就查（view/live_port.rs 的 input）
        (Which::Manage, false) => "已關閉遠端管理。其他設備不能再看這台的畫面，也不能替這台開關視窗或打字，不用重新啟動。\n新的連線馬上不收；已經在看的連線不是當場斷掉，最多約 15 秒內會被結束（正在打字的，下一次按鍵就結束）。".into(),
        (Which::Input, true) => format!("已允許遠端打字。{}", if s.allow_remote_launch { "" } else { "目前遠端管理是關的，要先 asn-bridge remote on 才有作用。" }),
        (Which::Input, false) => "已不允許遠端打字：其他設備只能看、不能在這台打字（正在打字的連線很快會被結束）。".into(),
        (Which::Mobile, true) => format!("已允許手機查看這台的終端。{}", if s.allow_remote_launch { "" } else { "目前遠端管理是關的，要先 asn-bridge remote on 才有作用。" }),
        (Which::Mobile, false) => "已不允許手機查看這台的終端（其他電腦仍照遠端管理的設定）；已經在看的手機最多約 15 秒內會被結束。".into(),
    }
}

/// 執行一個命令：`data_dir` 是橋的工作資料夾（bridge.json 所在）。回要印給人看的字；寫不進去回白話句（系統原文由 update_settings 記 log）
pub fn execute(data_dir: &Path, cmd: RemoteCmd) -> Result<String, String> {
    match cmd {
        RemoteCmd::Status => {
            let phones = device_id::live::known(data_dir).map(|k| phones_text(&k)).unwrap_or_else(|e| {
                elog!("asn-bridge：讀記住的設備失敗：{e}");
                PHONES_UNREADABLE.to_string()
            });
            Ok(format!("{}\n{phones}", status_text(&bridge::read_settings(data_dir))))
        }
        RemoteCmd::ForgetPhone(who) => forget_phone(data_dir, &who),
        RemoteCmd::Pair(_) => Err(PAIR_NEEDS_BACKEND.to_string()),
        RemoteCmd::Set(which, on) => {
            bridge::update_settings(data_dir, |s| match which {
                Which::Manage => s.allow_remote_launch = on,
                Which::Input => s.remote_input_off = !on,
                Which::Mobile => s.mobile_view_off = !on,
            })?;
            // 回報要照寫完後實際讀到的值，不是我們以為寫了的值
            let now = bridge::read_settings(data_dir);
            Ok(confirm_text(which, on, &now))
        }
    }
}

/// 工作資料夾（跟 `asn-bridge run` 同一個位置）。只認節點代號，不需要金鑰
pub fn work_dir() -> Result<std::path::PathBuf, String> {
    let home = crate::home::resolve();
    let url = crate::identity::base_url(crate::envc::get("ASN_RELAY_URL"));
    let (node, _, _) = crate::identity::resolve_parts(&home.primary, home.fallback.as_deref(), crate::envc::get("ASN_RELAY_ID"), None, None, &url, false, &crate::heartbeat::pid_alive)
        .map_err(|e| format!("認不出這台的節點代號（還沒執行 asn-bridge login？）：{e}"))?;
    Ok(crate::identity::work_dir(&home.primary, &node))
}

/// 進入點：回結束碼（0 成功、1 沒寫成功、2 認不出這台）
pub fn run(cmd: RemoteCmd) -> i32 {
    if let RemoteCmd::Pair(p) = cmd {
        return crate::login_phone::pair_cmd::run(p);
    }
    let dir = match work_dir() {
        Ok(d) => d,
        Err(e) => {
            elog!("asn-bridge：{e}");
            return 2;
        }
    };
    let switched = if let RemoteCmd::Set(w, on) = cmd { Some((w, on)) } else { None };
    match execute(&dir, cmd) {
        Ok(text) => {
            olog!("{text}");
            // log 只記動作與結果，不記路徑與內容
            if let Some((w, on)) = switched {
                crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log"))).line(&format!("remote switch {w:?}={}", if on { "on" } else { "off" }));
            }
            0
        }
        Err(e) => {
            elog!("asn-bridge：沒有存成功：{e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }
    fn on_file(dir: &Path) -> BridgeSettings {
        bridge::read_settings(dir)
    }

    #[test]
    fn 解析_三個開關與_status() {
        assert_eq!(parse(&a(&["status"])).unwrap(), RemoteCmd::Status);
        assert_eq!(parse(&a(&["on"])).unwrap(), RemoteCmd::Set(Which::Manage, true));
        assert_eq!(parse(&a(&["off"])).unwrap(), RemoteCmd::Set(Which::Manage, false));
        assert_eq!(parse(&a(&["input", "off"])).unwrap(), RemoteCmd::Set(Which::Input, false));
        assert_eq!(parse(&a(&["mobile", "on"])).unwrap(), RemoteCmd::Set(Which::Mobile, true));
    }

    #[test]
    fn 解析_沒給或打錯都是錯誤_用法在說明裡() {
        for bad in [&[][..], &["onn"], &["input"], &["input", "maybe"], &["mobile"], &["on", "now"], &["status", "x"]] {
            assert!(parse(&a(bad)).is_err(), "{bad:?}");
        }
        for k in ["remote status", "remote on|off", "remote input on|off", "remote mobile on|off"] {
            assert!(crate::headless::usage().contains(k), "asn-bridge 的說明要含 {k}");
        }
    }

    #[test]
    fn 開_寫進檔案_也讀得回來_輸出有警告且不出現欄位名() {
        let d = tempfile::tempdir().unwrap();
        let out = execute(d.path(), RemoteCmd::Set(Which::Manage, true)).unwrap();
        assert!(on_file(d.path()).allow_remote_launch);
        assert!(std::fs::read_to_string(d.path().join("bridge.json")).unwrap().contains("allow_remote_launch"));
        assert!(out.contains("其他設備") && out.contains("終端畫面") && out.contains("開關視窗"), "{out}");
        for field in ["allow_remote_launch", "remote_input_off", "mobile_view_off"] {
            assert!(!out.contains(field), "輸出不能出現欄位名 {field}");
        }
    }

    #[test]
    fn 關_寫進檔案_並老實說明已連線不是當場斷() {
        let d = tempfile::tempdir().unwrap();
        bridge::update_settings(d.path(), |s| s.allow_remote_launch = true).unwrap();
        let out = execute(d.path(), RemoteCmd::Set(Which::Manage, false)).unwrap();
        assert!(!on_file(d.path()).allow_remote_launch, "關了就要寫成關");
        assert!(out.contains("不是當場斷掉") && out.contains("15 秒"), "{out}");
    }

    #[test]
    fn 遠端打字與手機可看_只動自己的欄位_其餘原樣() {
        let d = tempfile::tempdir().unwrap();
        bridge::update_settings(d.path(), |s| { s.allow_remote_launch = true; s.auto_resume_off = true; }).unwrap();
        execute(d.path(), RemoteCmd::Set(Which::Input, false)).unwrap();
        let s = on_file(d.path());
        assert!(s.remote_input_off && !s.mobile_view_off && s.allow_remote_launch && s.auto_resume_off);
        execute(d.path(), RemoteCmd::Set(Which::Mobile, false)).unwrap();
        assert!(on_file(d.path()).mobile_view_off);
        execute(d.path(), RemoteCmd::Set(Which::Input, true)).unwrap();
        assert!(!on_file(d.path()).remote_input_off);
    }

    #[test]
    fn status_遠端管理關著_另兩項顯示無作用() {
        let d = tempfile::tempdir().unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理：關") && t.contains("asn-bridge remote on"), "{t}");
        assert_eq!(t.matches("無作用（先 asn-bridge remote on").count(), 2, "{t}");
        for field in ["allow_remote_launch", "remote_input_off", "mobile_view_off"] {
            assert!(!t.contains(field));
        }
    }

    #[test]
    fn status_遠端管理開著_兩項各自顯示開或關與怎麼改() {
        let d = tempfile::tempdir().unwrap();
        bridge::update_settings(d.path(), |s| { s.allow_remote_launch = true; s.mobile_view_off = true; }).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(!t.contains("無作用"), "{t}");
        assert!(t.contains("遠端管理：開（要關：asn-bridge remote off）"), "{t}");
        assert!(t.contains("遠端打字：開（要關：asn-bridge remote input off）"), "{t}");
        assert!(t.contains("手機可看：關（要開：asn-bridge remote mobile on）"), "{t}");
    }

    #[test]
    fn _3477_解析_forget_phone_要接一支手機() {
        assert_eq!(parse(&a(&["forget-phone", "9f3a 1c2b"])).unwrap(), RemoteCmd::ForgetPhone("9f3a 1c2b".into()));
        for bad in [&["forget-phone"][..], &["forget-phone", "  "], &["forget-phone", "a", "b"]] {
            assert_eq!(parse(&a(bad)).unwrap_err(), FORGET_NEEDS_WHO, "{bad:?}");
        }
        assert!(crate::headless::usage().contains("remote forget-phone <手機>"));
    }

    #[test]
    fn _3477_status_列出已配對的手機_名字指紋配對時間_只被看過的不列() {
        let d = tempfile::tempdir().unwrap();
        assert!(execute(d.path(), RemoteCmd::Status).unwrap().ends_with(NO_PHONES));
        device_id::live::pair_phone(d.path(), "P1", "小良的手機", "pkA", 1_765_526_400_000).unwrap();
        device_id::live::see(d.path(), "P2", "只看過", "pkB", 1_765_526_400_000).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理：關"), "{t}");
        assert!(t.contains("已配對的手機（1 支；要忘記一支：asn-bridge remote forget-phone"), "{t}");
        assert!(t.contains(&format!("小良的手機　指紋 {}　配對時間 2025-12-12T08:00:00Z", device_id::fp_grouped("pkA"))), "{t}");
        assert!(!t.contains("只看過"), "{t}");
    }

    #[test]
    fn _3477_記住的設備壞了_status_老實說讀不到_開關照列() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("device_known.json"), "{壞").unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理：") && t.ends_with(PHONES_UNREADABLE), "{t}");
    }

    #[test]
    fn _3477_forget_phone_認名字節點或指紋前段_同名兩支或找不到都不忘() {
        let d = tempfile::tempdir().unwrap();
        for (n, k) in [("P1", "pkA"), ("P2", "pkB"), ("P3", "pkC")] {
            device_id::live::pair_phone(d.path(), n, if n == "P3" { "備用機" } else { "手機" }, k, 1).unwrap();
        }
        let before = std::fs::read_to_string(d.path().join("device_known.json")).unwrap();
        assert!(execute(d.path(), RemoteCmd::ForgetPhone("手機".into())).unwrap_err().contains("不只一支"));
        assert!(execute(d.path(), RemoteCmd::ForgetPhone("沒有這支".into())).unwrap_err().contains("找不到這支已配對的手機"));
        assert!(execute(d.path(), RemoteCmd::ForgetPhone("ab".into())).is_err(), "指紋太短不猜");
        assert_eq!(std::fs::read_to_string(d.path().join("device_known.json")).unwrap(), before, "沒認出唯一一支就不動檔");
        let fp = device_id::fingerprint("pkB");
        assert!(execute(d.path(), RemoteCmd::ForgetPhone(fp[..6].to_uppercase())).unwrap().contains("已忘記手機「手機」"));
        assert!(execute(d.path(), RemoteCmd::ForgetPhone("備用機".into())).is_ok());
        let k = device_id::live::known(d.path()).unwrap();
        assert!(k.paired("P1") && k.peer("P2").is_none() && k.peer("P3").is_none());
        assert!(execute(d.path(), RemoteCmd::ForgetPhone("P1".into())).is_ok());
        assert!(execute(d.path(), RemoteCmd::Status).unwrap().ends_with(NO_PHONES));
        assert!(std::fs::read_to_string(d.path().join("bridge.log")).unwrap().contains(&format!("remote forget-phone fp8={}", device_id::fp8("pkB"))));
    }

    #[test]
    fn _3477_守門_這個檔只有_forget_phone_會忘記設備() {
        let code = crate::settings::src_scan::prod_source(&include_str!("headless_remote.rs").replace("\r\n", "\n")).to_string();
        assert_eq!(code.matches("live::forget(").count(), 1);
        let body = code.split("\npub fn forget_phone(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body.find("pick_phone(").unwrap() < body.find("live::forget(").unwrap(), "先認出唯一一支才忘記");
    }

    #[test]
    fn 寫不進去_回白話句_不假裝成功() {
        let d = tempfile::tempdir().unwrap();
        // 資料夾位置被一個檔案佔住：bridge.json 沒辦法建
        let f = d.path().join("file");
        std::fs::write(&f, "x").unwrap();
        assert!(execute(&f, RemoteCmd::Set(Which::Manage, true)).is_err());
    }
}
