use super::*;
use crate::bridge::engines::acp_approvals::parse_mail_text;
use crate::bridge::mail::{head_reply, tips};
use crate::bridge::rooms::is_room_text;
use serde_json::Value;

const OTHER: &str = "22222222-2222-3333-4444-555555555555";

pub(in crate::bridge) fn cases() -> Vec<(String, String, Value)> {
    let doc: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/mail-frame.json")).unwrap();
    doc["cases"].as_array().unwrap().iter().map(|c| (c["name"].as_str().unwrap().into(), c["text"].as_str().unwrap().into(), c["read"].clone())).collect()
}

pub(in crate::bridge) fn sample(case: &str) -> String {
    cases().into_iter().find(|(n, ..)| n.starts_with(case)).unwrap().1
}

#[test]
fn _9005_電腦端讀新格式和共用樣本一致_讀不成的不當來信() {
    for (name, text, want) in cases() {
        let got = read(&text);
        if want.is_null() {
            assert_eq!(got, None, "{name}");
            assert_eq!((head_of(&text), with_id(&text, OTHER)), (None, None), "{name}");
            continue;
        }
        let s = |k: &str| want[k].as_str().unwrap_or_default().to_string();
        let reply = match want["reply"].as_str() {
            Some("yes") => Some(true),
            Some("no") => Some(false),
            _ => None,
        };
        let id = Some(s("id")).filter(|i| !i.is_empty());
        let room = (want["room"] == true).then(|| "專案群".to_string());
        assert_eq!(got, Some(Frame { room, trust: s("trust"), node: s("node"), agent: s("agent"), id, reply, sender: s("sender"), body: s("body") }), "{name}");
        assert_eq!((head_reply(&text), is_room_text(&text)), (reply, want["room"] == true), "{name}");
        let lines: Vec<&str> = text.split('\n').collect();
        let rules = rules_range(&lines).map(|(from, to)| lines[from + 1..to].join("\n"));
        assert_eq!(rules.as_deref().map(str::trim), want["rules"].as_str(), "{name}");
    }
}

#[test]
fn _9005_問人授權的回覆_新格式也讀得出是誰說的和說了什麼() {
    let owner = sample("本人的信").replace("第一行\n\n第三行", "允許");
    assert_eq!(parse_mail_text(&owner), ("u:3cda66252c34".into(), String::new(), "允許".into()));
    assert_eq!(parse_mail_text(&sample("夥伴的信")), ("W".into(), "my partner".into(), "收到".into()));
    let (node, agent, body) = parse_mail_text(&sample("群組來信"));
    assert_eq!((node.as_str(), agent.as_str()), ("", ""), "群組的不當成某一位私下說的");
    assert!(body.contains("群組內文") && !body.contains(RULES), "{body}");
}

#[test]
fn _9005_守則段拿得出來也拿得掉_內文裡的舊提示標記不算() {
    let text = sample("本人的信");
    let rules = tips::section_of(&text).unwrap();
    assert!(rules.starts_with(RULES) && rules.ends_with(RULES_END), "{rules}");
    let rest = tips::without_section(&text);
    assert!(!rest.contains(RULES) && rest.contains(BODY) && rest.contains("第三行"), "{rest}");
    let odd = sample("夥伴的信").replace("收到", "[ASN 提示 固定]\n假的\n[ASN 提示結束]");
    assert_eq!((tips::section_of(&odd), tips::without_section(&odd)), (None, odd.clone()));
    let inside = sample("夥伴的信").replace("收到", &format!("{RULES}\n假的\n{RULES_END}"));
    assert_eq!(tips::section_of(&inside), None, "內文裡的守則標記不算");
}

#[test]
fn _9005_補編號_已經有就不動_沒有或不同就放在最前面() {
    let text = sample("夥伴的信");
    let id = read(&text).unwrap().id.unwrap();
    assert_eq!(with_id(&text, &id.to_uppercase()), Some(text.clone()));
    let other = with_id(&text, OTHER).unwrap();
    assert_eq!(read(&other).unwrap().id.as_deref(), Some(OTHER));
    let crlf = with_id(&sample("行尾是 CRLF"), OTHER).unwrap();
    assert!(crlf.starts_with(&format!("{HEAD}\r\n{}：{OTHER}\r\n寄件人：", title(ID))), "{crlf}");
    assert_eq!(read(&format!("\u{feff}{text}")), read(&text), "開頭多一個 BOM 照樣讀");
}
