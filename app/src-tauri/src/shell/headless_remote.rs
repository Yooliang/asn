use crate::bridge::{self, compact, BridgeSettings};
use crate::device_id::{self, KnownPeer, KnownPeers};
use crate::i18n::text;
use std::path::Path;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Which {
    Manage,
    Mobile,
    Perm,
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum RemoteCmd {
    Status,
    Set(Which, bool),
    Handoff(Option<HandoffSet>),
    Pair(crate::login_phone::pair_cmd::PairCmd),
    Bind,
    ForgetPhone(String),
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum HandoffSet {
    Off,
    On { n: Option<u32>, quota_pct: Option<u32> },
}

fn within(word: &str, what: &str, min: u32, max: u32) -> Result<Option<u32>, String> {
    word.parse().ok().filter(|v| (min..=max).contains(v)).map(Some).ok_or_else(|| text("zh-Hant", "headless.handoff_range", &[("what", what), ("min", &min.to_string()), ("max", &max.to_string()), ("word", word)]))
}

fn parse_handoff(rest: &[&str]) -> Result<Option<HandoffSet>, String> {
    let n = |v| within(v, &text("zh-Hant", "headless.handoff_count", &[]), compact::N_MIN, compact::N_MAX);
    let quota = |v| within(v, &text("zh-Hant", "headless.handoff_quota", &[]), compact::QUOTA_USED_MIN, compact::QUOTA_USED_MAX);
    Ok(match rest {
        [] | ["status"] => None,
        ["off"] => Some(HandoffSet::Off),
        ["on"] => Some(HandoffSet::On { n: None, quota_pct: None }),
        ["on", a] => Some(HandoffSet::On { n: n(a)?, quota_pct: None }),
        ["on", a, b] => Some(HandoffSet::On { n: n(a)?, quota_pct: quota(b)? }),
        _ => return Err(text("zh-Hant", "headless.handoff_args", &[])),
    })
}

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
        ["bind"] => Ok(RemoteCmd::Bind),
        ["fingerprint"] => Ok(RemoteCmd::Pair(crate::login_phone::pair_cmd::PairCmd::Fingerprint)),
        ["on" | "off"] => Ok(RemoteCmd::Set(Which::Manage, onoff(a[0])?)),
        ["mobile", v] => Ok(RemoteCmd::Set(Which::Mobile, onoff(v)?)),
        ["mobile"] | ["perm"] => Err(format!("remote {} 後面要接 on 或 off", a[0])),
        ["perm", v] => Ok(RemoteCmd::Set(Which::Perm, onoff(v)?)),
        ["handoff", rest @ ..] => Ok(RemoteCmd::Handoff(parse_handoff(rest)?)),
        ["forget-phone", who] if !who.trim().is_empty() => Ok(RemoteCmd::ForgetPhone(who.trim().to_string())),
        ["forget-phone", ..] => Err(FORGET_NEEDS_WHO.into()),
        [first, ..] => Err(format!("remote 不認得的參數：{first}")),
    }
}

pub const FORGET_NEEDS_WHO: &str = "remote forget-phone 後面要接一支手機：設備名或節點代號（asn-bridge remote status 列得出來），或指紋前 4 碼以上（已登記為本人的手機 status 不印指紋）";

pub const NO_PHONES: &str = "已配對的手機：沒有（要讓手機授權這台：asn-bridge remote pair）";

pub const PHONES_UNREADABLE: &str = "已配對的手機：讀不到這台記住的設備，沒辦法列出";

fn phone_name(p: &KnownPeer) -> String {
    let n = device_id::owner_given_name(p);
    if n.is_empty() { device_id::unnamed_clue(&p.node, true) } else { n.to_string() }
}

fn paired_phones(k: &KnownPeers) -> Vec<&KnownPeer> {
    k.peers.iter().filter(|p| p.paired_at.is_some()).collect()
}

fn phone_id_text(p: &KnownPeer) -> String {
    if p.signed {
        format!("已登記為本人（節點代號 {}）", p.node)
    } else {
        format!("指紋 {}", device_id::fp_grouped(&p.sign_pub))
    }
}

pub fn phones_text(k: &KnownPeers) -> String {
    let phones = paired_phones(k);
    if phones.is_empty() {
        return NO_PHONES.to_string();
    }
    let rows: Vec<String> = phones
        .iter()
        .map(|p| format!("  {}　{}　配對時間 {}", phone_name(p), phone_id_text(p), crate::quota_core::iso_secs(p.paired_at.unwrap_or(0) as i64)))
        .collect();
    let hint = if phones.iter().all(|p| p.signed) { "<設備名或節點代號>" } else { "<設備名、指紋或節點代號>" };
    format!("已配對的手機（{} 支；要忘記一支：asn-bridge remote forget-phone {hint}）：\n{}", phones.len(), rows.join("\n"))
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
            "符合「{who}」的手機不只一支，沒有忘記任何一支。請改用{}：{}",
            if many.iter().all(|p| p.signed) { "節點代號" } else { "節點代號或指紋" },
            many.iter().map(|p| format!("{}（{}）", phone_name(p), phone_id_text(p))).collect::<Vec<_>>().join("、")
        )),
    }
}

pub fn forget_phone(dir: &Path, who: &str) -> Result<String, String> {
    let known = device_id::live::known(dir)?;
    let p = pick_phone(&known, who)?;
    let (node, name, id_text, fp8) = (p.node.clone(), phone_name(p), phone_id_text(p), device_id::fp8(&p.sign_pub));
    if !device_id::live::forget(dir, &node)? {
        return Err(format!("手機「{name}」已經不在這台記住的設備裡"));
    }
    crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log"))).line(&format!("remote forget-phone fp8={fp8}"));
    Ok(format!("已忘記手機「{name}」（{id_text}）。它之後要授權這台得重新配對（asn-bridge remote pair）；其他已配對的手機不受影響。\n手機遺失或不用了，也請從帳號的設備清單移除它。"))
}

pub const PAIR_NEEDS_BACKEND: &str = "配對要連後台，請直接執行 asn-bridge remote pair";

pub const BIND_NEEDS_BACKEND: &str = "登記設備金鑰要連後台，請直接執行 asn-bridge remote bind";

pub const ON_ACCOUNT: &str = "這一項改成全帳號了，這台不能單獨改。請到手機或電腦版 ASN 的「設定 → 安全性」改，這台約一分鐘內跟上。";

fn word(on: bool) -> &'static str {
    if on { "開" } else { "關" }
}

pub fn status_text(s: &BridgeSettings) -> String {
    format!(
        "遠端管理（全帳號）：{}\n手機可看（全帳號）：{}\n選項框傳到手機（全帳號）：{}\n這三項要到手機或電腦版 ASN 的「設定 → 安全性」改。\n要讓手機授權這台，請在 SSH 或本機終端執行 asn-bridge remote pair。",
        word(s.allow_remote_launch),
        word(!s.mobile_view_off),
        word(!s.perm_phone_off),
    )
}

pub fn handoff_text(s: &BridgeSettings) -> String {
    if s.compact_handoff_off {
        return text("zh-Hant", "headless.handoff_off", &[]);
    }
    let on = text("zh-Hant", "headless.handoff_on", &[
        ("n", &s.compact_handoff_n.to_string()),
        ("done", &(s.compact_handoff_n - 1).to_string()),
        ("full", &compact::CONTEXT_CALL_PCT.to_string()),
        ("quota", &s.compact_handoff_quota_pct.to_string()),
    ]);
    if s.allow_remote_launch { on } else { format!("{on}\n{}", text("zh-Hant", "headless.handoff_unseen", &[])) }
}

fn set_handoff(data_dir: &Path, set: HandoffSet) -> Result<String, String> {
    bridge::update_settings(data_dir, |s| match set {
        HandoffSet::Off => s.compact_handoff_off = true,
        HandoffSet::On { n, quota_pct } => {
            s.compact_handoff_off = false;
            s.compact_handoff_n = n.unwrap_or(s.compact_handoff_n);
            s.compact_handoff_quota_pct = quota_pct.unwrap_or(s.compact_handoff_quota_pct);
        }
    })?;
    let now = bridge::read_settings(data_dir);
    bridge::core::BridgeLog::new(Some(data_dir.join("bridge.log"))).line(&format!("remote handoff={} n={} quota={}", if now.compact_handoff_off { "off" } else { "on" }, now.compact_handoff_n, now.compact_handoff_quota_pct));
    Ok(format!("{}\n{}", text("zh-Hant", "headless.handoff_saved", &[("file", &data_dir.join("bridge.json").to_string_lossy())]), handoff_text(&now)))
}

pub fn execute(data_dir: &Path, cmd: RemoteCmd) -> Result<String, String> {
    match cmd {
        RemoteCmd::Status => {
            let phones = device_id::live::known(data_dir).map(|k| phones_text(&k)).unwrap_or_else(|e| {
                elog!("asn-bridge：讀記住的設備失敗：{e}");
                PHONES_UNREADABLE.to_string()
            });
            let key_line = crate::key_bind::status_line(crate::key_bind::read_state(data_dir));
            let pending = crate::settings::account_security::pending_note(crate::settings::account_security::known(data_dir)).map(|n| format!("{n}\n")).unwrap_or_default();
            let now = bridge::read_settings(data_dir);
            Ok(format!("{pending}{}\n{}\n{key_line}\n{phones}", status_text(&now), handoff_text(&now)))
        }
        RemoteCmd::Handoff(None) => Ok(handoff_text(&bridge::read_settings(data_dir))),
        RemoteCmd::Handoff(Some(set)) => set_handoff(data_dir, set),
        RemoteCmd::ForgetPhone(who) => forget_phone(data_dir, &who),
        RemoteCmd::Pair(_) => Err(PAIR_NEEDS_BACKEND.to_string()),
        RemoteCmd::Bind => Err(BIND_NEEDS_BACKEND.to_string()),
        RemoteCmd::Set(_, _) => Err(ON_ACCOUNT.to_string()),
    }
}

/// 工作資料夾（跟 `asn-bridge run` 同一個位置）。只認節點代號，不需要金鑰
pub fn work_dir() -> Result<std::path::PathBuf, String> {
    let home = crate::home::resolve();
    let url = crate::identity::base_url(crate::envc::get("ASN_RELAY_URL"));
    let (node, _, _) = crate::identity::resolve_parts(&home.primary, home.fallback.as_deref(), crate::envc::get("ASN_RELAY_ID"), None, None, &url, false, &crate::heartbeat::pid_alive)
        .map_err(|e| format!("認不出這台的節點代號：{e}"))?;
    Ok(crate::identity::work_dir(&home.primary, &node))
}

/// 進入點：回結束碼（0 成功、1 沒寫成功、2 認不出這台）
pub fn run(cmd: RemoteCmd) -> i32 {
    if let RemoteCmd::Pair(p) = cmd {
        return crate::login_phone::pair_cmd::run(p);
    }
    if let RemoteCmd::Bind = cmd {
        return crate::login_phone::bind_cmd::run();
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

    #[test]
    fn _3888_解析_兩個開關與_status_沒有遠端打字開關() {
        assert_eq!(parse(&a(&["status"])).unwrap(), RemoteCmd::Status);
        assert_eq!(parse(&a(&["on"])).unwrap(), RemoteCmd::Set(Which::Manage, true));
        assert_eq!(parse(&a(&["off"])).unwrap(), RemoteCmd::Set(Which::Manage, false));
        assert!(parse(&a(&["input", "off"])).is_err(), "遠端打字開關已拿掉");
        assert_eq!(parse(&a(&["mobile", "on"])).unwrap(), RemoteCmd::Set(Which::Mobile, true));
    }

    #[test]
    fn 解析_沒給或打錯都是錯誤_用法在說明裡() {
        for bad in [&[][..], &["onn"], &["input"], &["input", "maybe"], &["mobile"], &["on", "now"], &["status", "x"]] {
            assert!(parse(&a(bad)).is_err(), "{bad:?}");
        }
        for k in ["remote status", "remote on|off", "remote mobile on|off"] {
            assert!(crate::headless::usage().contains(k), "asn-bridge 的說明要含 {k}");
        }
    }

    #[test]
    fn _5998_開關改成全帳號_這台不能單獨改_檔案不動() {
        let d = tempfile::tempdir().unwrap();
        for (which, on) in [(Which::Manage, true), (Which::Manage, false), (Which::Mobile, false), (Which::Perm, false)] {
            assert_eq!(execute(d.path(), RemoteCmd::Set(which, on)), Err(ON_ACCOUNT.to_string()));
        }
        assert!(!d.path().join("bridge.json").exists());
        assert!(!crate::settings::account_security::cache_path(d.path()).exists());
    }

    #[test]
    fn _5998_status_照帳號值_寫明全帳號_不出現欄位名() {
        let d = tempfile::tempdir().unwrap();
        bridge::update_settings(d.path(), |s| { s.allow_remote_launch = false; s.mobile_view_off = true; s.perm_phone_off = true; }).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.starts_with("還沒從帳號讀到安全性設定") && t.contains("遠端管理（全帳號）：關") && t.contains("手機可看（全帳號）：關") && t.contains("選項框傳到手機（全帳號）：關"), "還沒讀到帳號值，這台原本關著的不打開，並說明還沒讀到：{t}");
        assert!(crate::settings::account_security::save_from(d.path(), &serde_json::json!({ "security": {} })));
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(!t.contains("還沒從帳號讀到") && t.contains("遠端管理（全帳號）：開") && t.contains("手機可看（全帳號）：開") && t.contains("選項框傳到手機（全帳號）：開"), "讀到帳號值照帳號值，不看這台舊的設定：{t}");
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        crate::settings::account_security::put(d.path(), "mobile_view", false).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理（全帳號）：關") && t.contains("手機可看（全帳號）：關") && t.contains("設定 → 安全性"), "{t}");
        for field in ["allow_remote_launch", "remote_input_off", "mobile_view_off", "perm_phone_off", "remote_launch"] {
            assert!(!t.contains(field), "{field}");
        }
    }

    #[test]
    fn _3477_解析_forget_phone_要接一支手機() {
        assert_eq!(parse(&a(&["forget-phone", "9f3a 1c2b"])).unwrap(), RemoteCmd::ForgetPhone("9f3a 1c2b".into()));
        for bad in [&["forget-phone"][..], &["forget-phone", "  "], &["forget-phone", "a", "b"]] {
            assert_eq!(parse(&a(bad)).unwrap_err(), FORGET_NEEDS_WHO, "{bad:?}");
        }
        assert!(crate::headless::usage().contains("remote forget-phone <手機>"));
        assert!(FORGET_NEEDS_WHO.contains("設備名或節點代號（asn-bridge remote status 列得出來）") && FORGET_NEEDS_WHO.contains("已登記為本人的手機 status 不印指紋"), "{FORGET_NEEDS_WHO}");
        assert!(crate::headless::usage().contains("已登記為本人的手機 status 不印指紋"), "用法也不能講得像 status 列得出已登記手機的指紋");
    }

    #[test]
    fn _3477_status_列出已配對的手機_名字指紋配對時間_只被看過的不列() {
        let d = tempfile::tempdir().unwrap();
        assert!(execute(d.path(), RemoteCmd::Status).unwrap().ends_with(NO_PHONES));
        device_id::live::pair_phone(d.path(), "P1", "甲的手機", "pkA", 1_765_526_400_000).unwrap();
        device_id::live::see(d.path(), "P2", "只看過", "pkB", 1_765_526_400_000).unwrap();
        crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理（全帳號）：開"), "{t}");
        assert!(t.contains("已配對的手機（1 支；要忘記一支：asn-bridge remote forget-phone"), "{t}");
        assert!(t.contains(&format!("甲的手機　指紋 {}　配對時間 2025-12-12T08:00:00Z", device_id::fp_grouped("pkA"))), "{t}");
        assert!(!t.contains("只看過"), "{t}");
    }

    #[test]
    fn _4075_status_帶本人證明的手機不印指紋_沒帶的照印_忘記時也一樣() {
        let d = tempfile::tempdir().unwrap();
        let signed_pub = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
        device_id::live::pair_phone(d.path(), "P1", "手機", signed_pub, 1_765_526_400_000).unwrap();
        device_id::live::trust_signed(d.path(), "P1", "手機", signed_pub, 1_765_526_400_000).unwrap();
        device_id::live::pair_phone(d.path(), "P2", "手機", "pkB", 1_765_526_400_000).unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("手機　已登記為本人（節點代號 P1）　配對時間"), "{t}");
        assert!(!t.contains(&device_id::fp_grouped(signed_pub)), "帶證明的不能印指紋：{t}");
        assert!(t.contains(&format!("手機　指紋 {}　配對時間", device_id::fp_grouped("pkB"))), "沒帶證明的照印指紋：{t}");
        let e = execute(d.path(), RemoteCmd::ForgetPhone("手機".into())).unwrap_err();
        assert!(e.contains("已登記為本人（節點代號 P1）") && e.contains(&device_id::fp_grouped("pkB")), "{e}");
        assert!(e.contains("請改用節點代號或指紋："), "還有一支沒登記時可以叫用指紋：{e}");
        assert!(!e.contains(&device_id::fp_grouped(signed_pub)), "同名提示也不能印帶證明那支的指紋：{e}");
        let signed_pub2 = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI";
        device_id::live::pair_phone(d.path(), "P3", "手機", signed_pub2, 1_765_526_400_000).unwrap();
        device_id::live::trust_signed(d.path(), "P3", "手機", signed_pub2, 1_765_526_400_000).unwrap();
        execute(d.path(), RemoteCmd::ForgetPhone("P2".into())).unwrap();
        let e = execute(d.path(), RemoteCmd::ForgetPhone("手機".into())).unwrap_err();
        assert!(e.contains("請改用節點代號：") && !e.contains("或指紋"), "同名全已登記時不要叫用指紋：{e}");
        assert!(!e.contains(&device_id::fp_grouped(signed_pub)) && !e.contains(&device_id::fp_grouped(signed_pub2)), "{e}");
        let out = execute(d.path(), RemoteCmd::ForgetPhone("P1".into())).unwrap();
        assert!(out.contains("已忘記手機「手機」（已登記為本人（節點代號 P1））"), "{out}");
        assert!(!out.contains(&device_id::fp_grouped(signed_pub)), "{out}");
    }

    #[test]
    fn _3477_記住的設備壞了_status_老實說讀不到_開關照列() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("device_known.json"), "{壞").unwrap();
        let t = execute(d.path(), RemoteCmd::Status).unwrap();
        assert!(t.contains("遠端管理（全帳號）：") && t.ends_with(PHONES_UNREADABLE), "{t}");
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
    fn _8607_解析_自動交接的開關與數字_超出範圍講白話() {
        let on = |n, quota_pct| RemoteCmd::Handoff(Some(HandoffSet::On { n, quota_pct }));
        for (args, want) in [
            (&["handoff"][..], RemoteCmd::Handoff(None)),
            (&["handoff", "status"], RemoteCmd::Handoff(None)),
            (&["handoff", "off"], RemoteCmd::Handoff(Some(HandoffSet::Off))),
            (&["handoff", "on"], on(None, None)),
            (&["handoff", "on", "5"], on(Some(5), None)),
            (&["handoff", "on", "2", "99"], on(Some(2), Some(99))),
        ] {
            assert_eq!(parse(&a(args)), Ok(want), "{args:?}");
        }
        assert_eq!(parse(&a(&["handoff", "on", "11"])).unwrap_err(), "壓縮次數要填 2 到 10 的整數，不認得：11");
        assert_eq!(parse(&a(&["handoff", "on", "3", "100"])).unwrap_err(), "總額度百分比要填 50 到 99 的整數，不認得：100");
        for bad in [&["handoff", "maybe"][..], &["handoff", "off", "3"], &["handoff", "on", "x"], &["handoff", "on", "3", "98", "1"]] {
            assert!(parse(&a(bad)).is_err(), "{bad:?}");
        }
        assert!(crate::headless::usage().contains("remote handoff on|off"));
    }

    #[test]
    fn _8607_自動交接預設開_改了存進橋讀的那份設定_別的設定不動() {
        let d = tempfile::tempdir().unwrap();
        bridge::update_settings(d.path(), |s| s.auto_resume_off = true).unwrap();
        let run = |args: &[&str]| execute(d.path(), parse(&a(args)).unwrap()).unwrap();
        let first = run(&["status"]);
        assert!(first.contains("：開，次數 3、總額度 98%。") && first.contains("壓縮過 2 次後，用量再到 80%"), "預設跟電腦版一樣：{first}");
        assert!(run(&["handoff", "on", "5", "90"]).contains("：開，次數 5、總額度 90%。"));
        for remote in [true, false] {
            crate::settings::account_security::put(d.path(), "remote_launch", remote).unwrap();
            assert_eq!(run(&["handoff"]).contains("遠端管理關著，新視窗你會看不到"), !remote);
        }
        assert!(run(&["handoff", "off"]).contains("：關，只寄信提醒你"));
        let s = bridge::read_settings(d.path());
        assert!(s.compact_handoff_off && s.auto_resume_off && (s.compact_handoff_n, s.compact_handoff_quota_pct) == (5, 90));
        run(&["handoff", "on"]);
        let s = bridge::read_settings(d.path());
        assert!(!s.compact_handoff_off && (s.compact_handoff_n, s.compact_handoff_quota_pct) == (5, 90), "只打 on 沿用上次的數字");
        assert!(std::fs::read_to_string(d.path().join("bridge.log")).unwrap().contains("remote handoff=on n=5 quota=90"));
    }

    #[test]
    fn 寫不進去_回白話句_不假裝成功() {
        let d = tempfile::tempdir().unwrap();
        // 資料夾位置被一個檔案佔住：bridge.json 沒辦法建
        let f = d.path().join("file");
        std::fs::write(&f, "x").unwrap();
        assert!(execute(&f, RemoteCmd::Set(Which::Manage, true)).is_err());
        assert!(execute(&f, RemoteCmd::Handoff(Some(HandoffSet::Off))).is_err());
    }
}
