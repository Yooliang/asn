//! 邀請連結：從網址取出邀請碼。支援 asn://invite/<碼>（電腦）與 https://myasn.app/i/<碼>（安卓 App Links；舊網域 asnmessenger.web.app 與 www.myasn.app 的連結照樣認，雙網域並存）。
//! 只取碼，不做別的事；碼長什麼樣由 relay::valid_invite_code 決定。網址裡其他東西（查詢字串、片段、多餘路徑）一律忽略或拒絕。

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

pub fn malformed_note(raw: &str) -> String {
    let code = ["asn://invite/", "https://myasn.app/i/", "https://www.myasn.app/i/", "https://asnmessenger.web.app/i/"].iter().find_map(|p| strip_prefix_ci(raw, p)).unwrap_or("").split(['?', '#', '/']).next().unwrap_or("");
    let head: String = code.chars().take(4).collect();
    let bad = code.chars().filter(|c| !(c.is_ascii_alphanumeric() || *c == '_' || *c == '-')).count();
    format!("邀請連結的碼格式不對：長 {} 字、不合規字元 {bad} 個、開頭「{head}」（其餘不留）", code.chars().count())
}

const MALFORMED_MAX_CHARS: usize = 200;

pub fn invite_link_from_url(url: &str) -> Option<InviteLink> {
    let u = url.trim();
    let rest = if let Some(r) = strip_prefix_ci(u, "asn://invite/") {
        r
    } else if let Some(r) = strip_prefix_ci(u, "https://myasn.app/i/")
        .or_else(|| strip_prefix_ci(u, "https://www.myasn.app/i/"))
        .or_else(|| strip_prefix_ci(u, "https://asnmessenger.web.app/i/"))
    {
        r
    } else {
        return None;
    };
    let code = rest.split(['?', '#', '/']).next().unwrap_or("");
    if crate::relay::valid_invite_code(code) {
        return Some(InviteLink::Code(code.to_string()));
    }
    Some(InviteLink::Malformed(u.chars().map(|c| if c.is_control() { '\u{FFFD}' } else { c }).take(MALFORMED_MAX_CHARS).collect()))
}

fn strip_prefix_ci<'a>(s: &'a str, p: &str) -> Option<&'a str> {
    s.get(..p.len()).filter(|h| h.eq_ignore_ascii_case(p)).map(|_| &s[p.len()..])
}

/// 第二個執行個體（點連結又開了一個 ASN）轉交邀請碼的信箱檔：寫在工作資料夾，正在跑的那個每 2 秒看一次、取走即刪。
pub const INBOX_FILE: &str = "invite-inbox.txt";
pub fn drop_in_inbox(dir: &std::path::Path, text: &str) -> std::io::Result<()> {
    let ok = crate::relay::valid_invite_code(text) || matches!(invite_link_from_url(text), Some(InviteLink::Malformed(_)));
    if !ok {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad code"));
    }
    std::fs::create_dir_all(dir)?;
    // 兩秒內就被取走的轉交檔：純狀態
    crate::settings::atomic::write(&dir.join(INBOX_FILE), text.as_bytes(), crate::settings::atomic::STATE)
}
pub fn take_from_inbox(dir: &std::path::Path) -> Option<InviteLink> {
    // 還沒有節點金鑰時工作資料夾是空路徑：不能去讀、去刪目前目錄的同名檔（#859）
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
}