
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InviteLink {
    Code(String),
    Malformed(String),
}

impl InviteLink {
    pub fn payload(&self) -> &str {
        match self {
            InviteLink::Code(s) | InviteLink::Malformed(s) => s,
        }
    }
}

pub const INVITE_PREFIXES: [&str; 4] = ["asn://invite/", "https://myasn.app/i/", "https://www.myasn.app/i/", "https://asnmessenger.web.app/i/"];

fn after_prefix(u: &str) -> Option<&str> {
    INVITE_PREFIXES.iter().find_map(|p| strip_prefix_ci(u, p))
}

pub fn malformed_note(raw: &str) -> String {
    let code = after_prefix(raw).unwrap_or("").split(['?', '#', '/']).next().unwrap_or("");
    let head: String = code.chars().take(4).collect();
    let bad = code.chars().filter(|c| !(c.is_ascii_alphanumeric() || *c == '_' || *c == '-')).count();
    format!("邀請連結的碼格式不對：長 {} 字、不合規字元 {bad} 個、開頭「{head}」（其餘不留）", code.chars().count())
}

const MALFORMED_MAX_CHARS: usize = 200;

pub fn invite_link_from_url(url: &str) -> Option<InviteLink> {
    let u = url.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}');
    let rest = after_prefix(u)?;
    let code = rest.split(['?', '#', '/']).next().unwrap_or("");
    if crate::relay::valid_invite_code(code) {
        return Some(InviteLink::Code(code.to_string()));
    }
    Some(InviteLink::Malformed(u.chars().map(|c| if c.is_control() { '\u{FFFD}' } else { c }).take(MALFORMED_MAX_CHARS).collect()))
}

fn strip_prefix_ci<'a>(s: &'a str, p: &str) -> Option<&'a str> {
    s.get(..p.len()).filter(|h| h.eq_ignore_ascii_case(p)).map(|_| &s[p.len()..])
}

pub const INBOX_FILE: &str = "invite-inbox.txt";
fn acceptable_payload(text: &str) -> bool {
    crate::relay::valid_invite_code(text) || matches!(invite_link_from_url(text), Some(InviteLink::Malformed(_)))
}
pub fn drop_in_inbox(dir: &std::path::Path, text: &str) -> std::io::Result<()> {
    if !acceptable_payload(text) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad code"));
    }
    std::fs::create_dir_all(dir)?;
    crate::settings::atomic::write(&dir.join(INBOX_FILE), text.as_bytes(), crate::settings::atomic::STATE)
}
pub fn take_from_inbox(dir: &std::path::Path) -> Option<InviteLink> {
    if dir.as_os_str().is_empty() {
        return None;
    }
    let p = dir.join(INBOX_FILE);
    let text = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    let text = text.trim();
    if crate::relay::valid_invite_code(text) {
        return Some(InviteLink::Code(text.to_string()));
    }
    invite_link_from_url(text).filter(|l| matches!(l, InviteLink::Malformed(_)))
}

pub const PENDING_FILE: &str = "invite-pending.txt";
pub const PENDING_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub fn save_pending(dir: &std::path::Path, text: &str, now_ms: u64) -> std::io::Result<()> {
    if dir.as_os_str().is_empty() || !acceptable_payload(text) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad code"));
    }
    std::fs::create_dir_all(dir)?;
    crate::settings::atomic::write(&crate::own_data::shared(dir).join(PENDING_FILE), format!("{now_ms}\n{text}").as_bytes(), crate::settings::atomic::SECRET_SETTINGS)
}
fn parse_pending(text: &str, now_ms: u64) -> Option<String> {
    text.split_once('\n').and_then(|(at, payload)| {
        let at: u64 = at.trim().parse().ok()?;
        let payload = payload.trim();
        (at <= now_ms && now_ms - at <= PENDING_TTL_MS && acceptable_payload(payload)).then(|| payload.to_string())
    })
}
fn read_pending(dir: &std::path::Path, now_ms: u64) -> Option<String> {
    if dir.as_os_str().is_empty() {
        return None;
    }
    let p = crate::own_data::shared(dir).join(PENDING_FILE);
    let text = match std::fs::read_to_string(&p) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            elog!("[ASN] 讀不到待加入邀請檔，清掉它免得每次開啟都失敗：{e}");
            if let Err(e) = std::fs::remove_file(&p) {
                elog!("[ASN] 清不掉讀不到的待加入邀請檔：{e}");
            }
            return None;
        }
    };
    let parsed = parse_pending(&text, now_ms);
    if parsed.is_none() {
        if let Err(e) = std::fs::remove_file(&p) {
            elog!("[ASN] 清不掉過期或壞掉的待加入邀請檔：{e}");
        }
    }
    parsed
}
pub fn peek_pending(dir: &std::path::Path, now_ms: u64) -> Option<String> {
    read_pending(dir, now_ms)
}
pub fn take_pending(dir: &std::path::Path, now_ms: u64) -> Option<String> {
    let found = read_pending(dir, now_ms)?;
    if let Err(e) = std::fs::remove_file(crate::own_data::shared(dir).join(PENDING_FILE)) {
        elog!("[ASN] 邀請已取走但清不掉落盤那一份，下次開啟可能再開一次加入框：{e}");
    }
    Some(found)
}

pub fn invite_link_from_args<S: AsRef<str>>(args: &[S]) -> Option<InviteLink> {
    let all: Vec<InviteLink> = args.iter().filter_map(|a| invite_link_from_url(a.as_ref())).collect();
    all.iter().find(|l| matches!(l, InviteLink::Code(_))).or(all.first()).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code_of(url: &str) -> Option<String> {
        match invite_link_from_url(url)? {
            InviteLink::Code(c) => Some(c),
            InviteLink::Malformed(_) => None,
        }
    }

    #[test]
    fn 邀請連結_兩種網址都能取出碼_其他一律不收() {
        let c = "AbCdEf0123456789_-xyz";
        assert_eq!(code_of(&format!("asn://invite/{c}")).as_deref(), Some(c));
        assert_eq!(code_of(&format!("  ASN://invite/{c}/ ")).as_deref(), Some(c));
        assert_eq!(code_of(&format!("https://myasn.app/i/{c}?x=1#y")).as_deref(), Some(c));
        assert_eq!(code_of(&format!("https://www.myasn.app/i/{c}")).as_deref(), Some(c));
        assert_eq!(code_of(&format!("https://asnmessenger.web.app/i/{c}?x=1#y")).as_deref(), Some(c));
        for bad in [
            "asn://other/AbCdEf0123456789_-xyz", "http://asnmessenger.web.app/i/AbCdEf0123456789_-xyz",
            "https://evil.example/i/AbCdEf0123456789_-xyz", "", "C:\\asn.exe", "AbCdEf0123456789_-xyz", "--x", "https://asnmessenger.web.app/i",
        ] {
            assert!(invite_link_from_url(bad).is_none(), "不是邀請連結的樣子：{bad}");
        }
        assert_eq!(invite_link_from_args(&["asn.exe", "--x", "asn://invite/AbCdEf0123456789_-xyz"]), Some(InviteLink::Code(c.to_string())));
        assert!(invite_link_from_args::<&str>(&[]).is_none());
    }

    #[test]
    fn 碼的格式不對_不再被略過_交給畫面講白話() {
        for bad in [
            "asn://invite/短", "asn://invite/", "asn://invite/abc", "asn://invite/AbCdEf0123456789;rm",
            "https://asnmessenger.web.app/i/AbCdEf0123456789%2f", "https://asnmessenger.web.app/i/",
            "https://asnmessenger.web.app/i/ AbCdEf0123456789_-xyz", "https://asnmessenger.web.app/i/?code=AbCdEf0123456789_-xyz",
            "https://asnmessenger.web.app/i//AbCdEf0123456789_-xyz", "asn://invite/AbCdEf0123456789_-xyz中文", "ASN://INVITE/x", &format!("asn://invite/{}", "a".repeat(65)),
        ] {
            match invite_link_from_url(bad) {
                Some(InviteLink::Malformed(raw)) => assert!(!raw.is_empty() && raw.chars().count() <= 200, "{bad}"),
                other => panic!("{bad} 應該是格式不對，卻是 {other:?}"),
            }
        }
        let long = format!("asn://invite/{}", "é".repeat(500));
        assert_eq!(invite_link_from_url(&long).unwrap().payload().chars().count(), 200);
        let ctl = invite_link_from_url("asn://invite/ab\ncd\u{7}").unwrap();
        assert_eq!(ctl, InviteLink::Malformed("asn://invite/ab\u{FFFD}cd\u{FFFD}".to_string()));
    }

    #[test]
    fn 共用案例_前綴與每一筆結果都和前端官網一致() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/invite-link.json")).unwrap();
        let path = v["path"].as_str().unwrap();
        let mut want = vec![v["scheme"].as_str().unwrap().to_string()];
        want.extend(v["hosts"].as_array().unwrap().iter().map(|h| format!("https://{}{path}", h.as_str().unwrap())));
        assert_eq!(INVITE_PREFIXES.iter().map(|p| p.to_string()).collect::<Vec<_>>(), want);
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() > 20);
        for c in cases {
            let input = c["in"].as_str().unwrap();
            let got = invite_link_from_url(input);
            match c["kind"].as_str().unwrap() {
                "code" => assert_eq!(got, Some(InviteLink::Code(c["code"].as_str().unwrap().to_string())), "{input}"),
                "malformed" => assert!(matches!(got, Some(InviteLink::Malformed(_))), "{input} 應該是格式不對，卻是 {got:?}"),
                "none" => assert!(got.is_none(), "{input} 不是邀請連結，卻是 {got:?}"),
                k => panic!("案例種類不認得：{k}"),
            }
        }
    }

    #[test]
    fn 命令列同時有壞連結與好連結_先用好的() {
        let good = "asn://invite/AbCdEf0123456789_-xyz";
        assert_eq!(invite_link_from_args(&["asn://invite/短", good]), Some(InviteLink::Code("AbCdEf0123456789_-xyz".into())));
        assert_eq!(invite_link_from_args(&["asn://invite/短", "asn://invite/二"]), Some(InviteLink::Malformed("asn://invite/短".into())));
    }

    #[test]
    fn 記錄只留長度與開頭_不留整段碼() {
        let n = malformed_note("https://asnmessenger.web.app/i/AbCdEf0123456789_-xyz%2f");
        assert!(n.contains("長 24 字") && n.contains("不合規字元 1 個") && n.contains("「AbCd」"), "{n}");
        assert!(!n.contains("Ef0123456789"), "{n}");
        assert!(malformed_note("asn://invite/").contains("長 0 字"));
        for site in ["https://myasn.app/i/", "https://www.myasn.app/i/"] {
            let n = malformed_note(&format!("{site}AbCdEf0123456789_-xyz%2f"));
            assert!(n.contains("長 24 字") && n.contains("「AbCd」"), "{n}");
        }
    }

    #[test]
    fn 沒有工作資料夾_不碰目前目錄() {
        assert_eq!(take_from_inbox(std::path::Path::new("")), None);
    }

    #[test]
    fn 信箱檔_只收格式正確的碼_取走即刪() {
        let d = std::env::temp_dir().join(format!("asn-inbox-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        assert!(drop_in_inbox(&d, "bad").is_err() && take_from_inbox(&d).is_none());
        drop_in_inbox(&d, "AbCdEf0123456789_-xyz").unwrap();
        assert_eq!(take_from_inbox(&d), Some(InviteLink::Code("AbCdEf0123456789_-xyz".into())));
        assert!(take_from_inbox(&d).is_none(), "取走即刪");
        drop_in_inbox(&d, "asn://invite/短").unwrap();
        assert_eq!(take_from_inbox(&d), Some(InviteLink::Malformed("asn://invite/短".into())), "第二個執行個體收到的壞連結也要轉交");
        assert!(take_from_inbox(&d).is_none());
        std::fs::write(d.join(INBOX_FILE), "asn://不是碼").unwrap();
        assert!(take_from_inbox(&d).is_none() && !d.join(INBOX_FILE).exists(), "壞內容也刪掉");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 夾帶控制字元的合格長度碼_不會被拼回合法碼_來回信箱也一樣() {
        let d = std::env::temp_dir().join(format!("asn-inbox-ctl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for bad in ["asn://invite/AbCdEf0123\n456789", "asn://invite/AbCdEf01234567\u{7}89", "asn://invite/AbCdEf01\t23456789", "asn://invite/AbCdEf0123\r\n456789"] {
            let link = invite_link_from_url(bad).unwrap();
            assert!(matches!(&link, InviteLink::Malformed(raw) if raw.contains('\u{FFFD}') && !raw.chars().any(|c| c.is_control())), "{bad:?} 得到 {link:?}");
            drop_in_inbox(&d, link.payload()).unwrap();
            assert_eq!(take_from_inbox(&d), Some(link), "{bad:?} 經信箱檔來回後還是格式不對");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 待加入邀請落盤_3995_行程重開後只讀不刪_取走即刪_過期與壞內容清掉() {
        let d = std::env::temp_dir().join(format!("asn-pending-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let now = 1_700_000_000_000u64;
        assert!(save_pending(&d, "bad", now).is_err() && peek_pending(&d, now).is_none());
        save_pending(&d, "AbCdEf0123456789_-xyz", now).unwrap();
        assert_eq!(peek_pending(&d, now + 1000).as_deref(), Some("AbCdEf0123456789_-xyz"), "登入頁只讀查詢不取走");
        assert!(d.join(PENDING_FILE).exists(), "只讀後落盤那一份還在，行程被殺重開仍取得到");
        assert_eq!(take_pending(&d, now + 2000).as_deref(), Some("AbCdEf0123456789_-xyz"));
        assert!(take_pending(&d, now + 3000).is_none() && !d.join(PENDING_FILE).exists(), "取走即刪，不重開加入框");
        save_pending(&d, "asn://invite/短", now).unwrap();
        assert_eq!(take_pending(&d, now).as_deref(), Some("asn://invite/短"), "格式不對的連結重開後也要能提示");
        save_pending(&d, "AbCdEf0123456789_-xyz", now).unwrap();
        assert!(peek_pending(&d, now + PENDING_TTL_MS + 1).is_none() && !d.join(PENDING_FILE).exists(), "放太久的邀請清掉，不突然跳加入框");
        std::fs::write(d.join(PENDING_FILE), "不是時間\nAbCdEf0123456789_-xyz").unwrap();
        assert!(take_pending(&d, now).is_none() && !d.join(PENDING_FILE).exists(), "壞內容也刪掉");
        assert!(save_pending(std::path::Path::new(""), "AbCdEf0123456789_-xyz", now).is_err());
        assert!(peek_pending(std::path::Path::new(""), now).is_none() && take_pending(std::path::Path::new(""), now).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 待加入邀請落盤_3995_未來時間與非utf8清掉_沒有檔案不算壞() {
        let d = std::env::temp_dir().join(format!("asn-pending-bad-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let now = 1_700_000_000_000u64;
        assert!(peek_pending(&d, now).is_none() && !d.join(PENDING_FILE).exists(), "沒有檔案直接回空，不清不報");
        assert!(parse_pending(&format!("{}\nAbCdEf0123456789_-xyz", now + 1), now).is_none(), "時間在未來視為壞內容");
        assert_eq!(parse_pending(&format!("{now}\nAbCdEf0123456789_-xyz"), now).as_deref(), Some("AbCdEf0123456789_-xyz"));
        save_pending(&d, "AbCdEf0123456789_-xyz", now + 60_000).unwrap();
        assert!(peek_pending(&d, now).is_none() && !d.join(PENDING_FILE).exists(), "落盤時間在未來的邀請清掉，不開加入框");
        std::fs::write(d.join(PENDING_FILE), [0xff, 0xfe, 0xfd]).unwrap();
        assert!(take_pending(&d, now).is_none() && !d.join(PENDING_FILE).exists(), "不是 UTF-8 的內容讀不到也要清掉");
        let _ = std::fs::remove_dir_all(&d);
    }
}
