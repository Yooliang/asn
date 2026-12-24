use super::fail_notice::requester_for;
use super::*;

fn job(device: &str, seat: &str) -> Job {
    Job { id: "1".into(), text: String::new(), sender_node: device.into(), sender_agent: seat.into(), no_reply: false, room: false }
}

#[test]
fn _問要不要放行_問的就是寄信的人時寫你_問別人時寫是誰() {
    let me = Target { node: "u:abc".into(), agent: None };
    assert_eq!(requester_for(Some(&job("u:abc", "")), &me), "你");
    assert_eq!(requester_for(Some(&job("PC1", "甲")), &Target { node: "PC1".into(), agent: Some("甲".into()) }), "你");
    assert_eq!(requester_for(Some(&job("PC1", "甲")), &Target { node: "PC1".into(), agent: Some("乙".into()) }), "PC1/甲", "同一台的別位不算同一個人");
    assert_eq!(requester_for(Some(&job("u:abc", "")), &Target { node: "PC1".into(), agent: None }), "u:abc", "沒有視窗名就不留斜線");
    assert_eq!(requester_for(None, &me), "");
    assert!(super::super::acp_approvals::ask_text("G", "AB12", "x", "你", 60_000).contains("起因：你的來信\n"));
}

#[test]
fn _沒做完的說明_只寫一次可能做了一半() {
    let a = half_done("Gem", "中途被停止。");
    assert_eq!(a, "Gem 收到了，但沒有做完：中途被停止。這一輪可能做了一半，再寄一次之前先看一下。");
    assert_eq!(half_done("Gem", "網路斷線，這一輪可能做了一半。").matches("可能做了一半").count(), 1);
}
