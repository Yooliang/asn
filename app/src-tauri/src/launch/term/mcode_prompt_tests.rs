use super::super::tests::{count_cmd, default_profiles, make, started_args};
use super::*;
use crate::vendor_adapter::Resting;
use crate::vendor_minimax::screen::resting;

fn screen(sample: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/mcode-0.9.4/{sample}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn seen(sample: &str) -> (&'static str, String, Vec<String>, u32) {
    let p = classify_prompt_for("mcode", &screen(sample)).unwrap_or_else(|| panic!("{sample} 要認得"));
    (p.kind, p.text, p.options.into_iter().map(|o| o.label).collect(), p.cursor)
}

fn key(sample: &str, n: u32) -> Option<String> {
    vendor_pick("mcode", &screen(sample), n).map(|k| encode_keys(&[k]).unwrap())
}

fn rig() -> super::super::tests::Rig {
    let mut profiles = default_profiles();
    let mut mcode = profiles["grok"].clone();
    (mcode.command, mcode.args) = ("C:/bin/mcode.cmd".into(), vec!["acp".into()]);
    profiles.insert("mcode".into(), mcode);
    make(profiles, vec![])
}

#[test]
fn _9229_要你同意的畫面認得_以後都不問的那一項不列_送的是畫面上的數字() {
    let (kind, text, options, cursor) = seen("approve-command");
    assert_eq!((kind, cursor), ("menu", 1));
    assert_eq!(options, ["Allow for this conversation：Ask again in a new conversation", "Deny and guide MCode：Add guidance for MCode"]);
    assert!(text.starts_with("Run this command?\n$ curl -s http://127.0.0.1:9914/x > "), "{text}");
    assert_eq!((key("approve-command", 1), key("approve-command", 2), key("approve-command", 3)), (Some("1".into()), Some("3".into()), None));
    let (_, text, options, cursor) = seen("approve-second");
    assert_eq!((options.len(), cursor), (2, 1), "游標停在沒列的那一項");
    assert!(!text.contains("Always"), "{text}");
}

#[test]
fn _9229_選了拒絕還有第二頁_那一頁按_enter_才是真的拒絕() {
    let (kind, text, options, _) = seen("approve-deny");
    assert_eq!((kind, options), ("menu", vec!["Deny".to_string()]));
    assert!(text.starts_with("Deny this action?\n$ wget"), "{text}");
    assert_eq!(key("approve-deny", 1), Some("\r".into()));
}

#[test]
fn _9229_單選的反問認得_自己打字那一項不列() {
    let (kind, text, options, cursor) = seen("ask-options");
    assert_eq!((kind, text.as_str(), cursor), ("menu", "要部署到哪裡？", 1));
    assert_eq!(options, ["測試站", "正式站", "先不要"]);
    assert_eq!((key("ask-options", 3), key("ask-options", 4)), (Some("3".into()), None));
    let (_, text, options, _) = seen("ask-wrapped");
    assert!(options.len() == 2 && text.ends_with("很長") && text.lines().count() == 2, "{text} {options:?}");
}

#[test]
fn _9229_不能按一下就答完的_只把內容給人看_不給按鈕() {
    for (sample, says) in [("ask-multi", "要哪些？"), ("ask-own-words", "要部署到哪裡？"), ("ask-cancel", "The pending request"), ("own-menu", "Choose how MCode handles tool access.")] {
        let (kind, text, options, _) = seen(sample);
        assert!(kind == "unknown_prompt" && options.is_empty() && text.contains(says), "{sample}: {text}");
    }
}

#[test]
fn _9229_選項上面下面有長得像選項的字_按的還是真的那一項() {
    let (kind, text, options, _) = seen("approve-scope-wraps");
    assert_eq!((kind, options), ("menu", vec!["Deny and guide MCode：Add guidance for MCode".to_string()]));
    assert_eq!(key("approve-scope-wraps", 1), Some("3".into()));
    assert!(text.contains("$ wget -q"), "{text}");
    let above = screen("approve-command").replacen("│   $ curl", "│ › 1 Allow everything │\n│   $ curl", 1);
    let p = classify_prompt_for("mcode", &above).unwrap();
    assert!(p.options.len() == 2 && p.options[0].label.starts_with("Allow for this conversation") && p.text.contains("Allow everything"));
}

#[test]
fn _9229_內容沒有全部顯示時不給同意_只留拒絕_並說去哪裡看完() {
    let note = crate::i18n::text("zh-Hant", "launch.term_not_all_shown", &[]);
    let deny = vec!["Deny and guide MCode：Add guidance for MCode".to_string()];
    let (_, text, options, _) = seen("approve-long");
    assert!(options == deny && text.starts_with(&note) && !text.contains("rm -rf"), "{text}");
    let (_, text, options, _) = seen("approve-long-open");
    assert!(options == deny && text.starts_with(&note), "全展開了，可是超過能帶走的字數：{text}");
    let short = screen("approve-long-open").lines().filter(|l| !l.contains("file-number-")).collect::<Vec<_>>().join("\n");
    let p = classify_prompt_for("mcode", &short).unwrap();
    assert!(p.options.len() == 2 && !p.text.contains(&note), "全展開了、字數也夠，就照常：{}", p.text);
    let scrolls = screen("approve-command").replacen("· Esc deny", "· PgUp/PgDn scroll · Esc deny", 1);
    assert_eq!(classify_prompt_for("mcode", &scrolls).unwrap().options.len(), 1);
}

#[test]
fn _9229_選項沒有畫完_或對不起來_就不給按鈕() {
    let (kind, text, options, _) = seen("ask-more-below");
    assert!(kind == "unknown_prompt" && options.is_empty() && text.contains("4 more below"), "{text}");
    let changes = [
        ("│   2  正式站", "│   7  正式站", "數字接不起來"),
        ("│   2  正式站", "│ › 2  正式站", "看不出停在哪一項"),
        ("│   2  正式站", "│  10  正式站", "兩位數按不了"),
        ("select · Enter send", "toggle · Enter next", "底下說的按法不一樣"),
    ];
    for (from, to, why) in changes {
        let odd = screen("ask-options").replacen(from, to, 1);
        assert!(classify_prompt_for("mcode", &odd).unwrap().options.is_empty(), "{why}");
    }
    let torn = screen("ask-options").lines().map(|l| if l.contains("要部署到") { l.trim_end_matches('│') } else { l }).collect::<Vec<_>>().join("\n");
    assert!(classify_prompt_for("mcode", &torn).unwrap().options.is_empty(), "框裡有一行讀不完整");
    let swapped = screen("approve-command").replacen("3 Deny and guide", "3 Skip and guide", 1);
    assert!(classify_prompt_for("mcode", &swapped).unwrap().options.is_empty(), "最後一項不是拒絕");
}

#[test]
fn _9229_題目自己的選項_字長得像那兩項也照列() {
    let named = screen("ask-options").replacen("2  正式站", "2  Always allow  全部", 1).replacen("4  Other…", "4  Other…以後再說", 1);
    let labels: Vec<String> = classify_prompt_for("mcode", &named).unwrap().options.into_iter().map(|o| o.label).collect();
    assert!(labels.len() == 4 && labels[1].starts_with("Always allow") && labels[3] == "Other…以後再說", "{labels:?}");
}

#[test]
fn _9229_閒置_忙碌_打字_都不是提問_別家也不這樣看() {
    for name in ["idle", "idle-suggestion", "busy", "typed", "typed-two-lines", "slash-list"] {
        assert!(classify_prompt_for("mcode", &screen(name)).is_none(), "{name}");
    }
    let asked = screen("ask-options");
    assert!(classify_prompt_for("mcode", &format!("{asked}\n後面又有\n別的字\n")).is_none(), "框不在最下面就不認");
    let idle = screen("idle");
    let opening = &idle[..idle.find('╰').unwrap() + "╰──╯".len()];
    assert!(opening.contains('├') && classify_prompt_for("mcode", opening).is_none(), "剛打開只畫了歡迎框");
    assert!(classify_prompt_for("grok", &asked).is_none() && classify_prompt_for("claude", &asked).is_none());
}

#[test]
fn _9229_看得出忙_有空_還是打到一半() {
    let cases = [("idle", Resting::Ready), ("idle-suggestion", Resting::Ready), ("busy", Resting::Working), ("typed", Resting::Typing), ("typed-two-lines", Resting::Typing), ("slash-list", Resting::Typing), ("ask-options", Resting::Unsure)];
    for (name, want) in cases {
        assert_eq!(resting(&screen(name)), want, "{name}");
    }
    assert_eq!(resting(""), Resting::Unsure);
    assert_eq!(resting(&screen("typed-two-lines").replace("›  嗨", "›")), Resting::Typing, "第一行空著、第二行有字");
}

#[test]
fn _9229_開在_asn_終端時不帶背景用的參數_等你回應時能代答() {
    let rig = rig();
    let id = rig.svc.start("mcode", &rig.cwd, &rig.config).unwrap();
    let opened = format!("{:?}", started_args(&rig.runner));
    assert!(opened.contains("mcode.cmd") && !opened.contains("acp"), "{opened}");
    *rig.runner.inner.screen.borrow_mut() = screen("approve-command");
    let st = rig.svc.status(&id).unwrap();
    assert_eq!((st.state.as_str(), st.prompt.unwrap().options.len()), ("waiting_user", 2));
    assert_eq!(rig.svc.answer(&id, "menu", 2).unwrap().keys, "3");
    *rig.runner.inner.screen.borrow_mut() = screen("approve-deny");
    assert_eq!(rig.svc.answer(&id, "menu", 1).unwrap().keys, "Enter");
    *rig.runner.inner.screen.borrow_mut() = screen("busy");
    assert_eq!(rig.svc.status(&id).unwrap().state, "busy");
    *rig.runner.inner.screen.borrow_mut() = screen("idle-suggestion");
    assert_eq!(rig.svc.status(&id).unwrap().state, "idle");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 2);
}
