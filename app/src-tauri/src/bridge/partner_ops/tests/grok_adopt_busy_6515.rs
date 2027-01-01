use super::grok_adopt_close_6512::{grok_active, untouched};
use super::*;

const REAL: &str = include_str!("../../../../tests/fixtures/grok-events/1.0.116.jsonl");

fn after(r: &Rig, last: &str) {
    let mut lines = String::new();
    for l in REAL.lines() {
        lines += &format!("{l}\n");
        if l.contains(last) {
            break;
        }
    }
    assert!(lines.lines().last().unwrap().contains(last), "樣本裡要有 {last}");
    std::fs::write(r.tmp.path().join("grokhome").join("sessions").join("D%3A%5C專案").join(GROK_SID).join("events.jsonl"), lines).unwrap();
}

#[test]
fn _6515_正在回覆_跑工具_等人回答的_grok_不關也不接手_閒著的照常接手() {
    for (last, want) in [
        ("streaming_text", Some("正在做事")),
        ("tool_execution", Some("正在做事")),
        ("permission_requested", Some("等你回答")),
        ("turn_ended", None),
    ] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        after(&r, last);
        let res = adopt_run(&r, "grok #7001（前景）");
        match want {
            Some(why) => {
                assert!(res.status == "failed" && res.detail.contains(why) && res.detail.contains("沒有動"), "{last}：{}", res.detail);
                untouched(&r, last);
            }
            None => assert_eq!(res.status, "ok", "{last}：{}", res.detail),
        }
    }
}

#[test]
fn _6515_查終端的途中才開始忙_一樣不關() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let file = r.tmp.path().join("grokhome").join("sessions").join("D%3A%5C專案").join(GROK_SID).join("events.jsonl");
    r.env.grok_term.when_ready(move || std::fs::write(&file, "{\"type\":\"turn_started\"}\n").unwrap());
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("正在做事"), "{}", res.detail);
    untouched(&r, "途中才忙");
}
