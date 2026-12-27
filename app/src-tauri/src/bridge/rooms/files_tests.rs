use super::*;
use serde_json::json;

#[test]
fn 上下文_前面有照片或檔案時_說下載指令去哪裡看_過期的和沒有附件的照舊() {
    let file = |expired: bool| json!({"seq": 2, "from": "W~甲", "from_name": "甲", "body": "〔檔案〕報價.pdf\n先放這裡", "attachments": [{"id": "11111111-2222-3333-4444-555555555555", "kind": "file", "name": "報價.pdf", "mime": "application/pdf", "bytes": 2048, "expired": expired}]});
    let plain = json!({"seq": 3, "from": "W~甲", "from_name": "甲", "body": "好了"});
    let cmd = Some("/x/asn-cli room");
    let more = |t: &str| t.lines().last().unwrap().to_string();
    assert_eq!(more(&context_text("R1", &[file(false), plain.clone()], cmd)), "（要看更多，或看上面照片和檔案的下載指令：/x/asn-cli room --room-read R1 --last 20）");
    for prev in [vec![file(true)], vec![plain.clone()], vec![]] {
        assert_eq!(more(&context_text("R1", &prev, cmd)), "（要看更多：/x/asn-cli room --room-read R1 --last 20）");
    }
    assert_eq!(more(&context_text("R1", &[file(false)], None)), "（要看更多：請到 ASN 的群組查看）");
    assert_eq!(more(&late_text(&[plain.clone(), file(false)], 3000)), "（這幾則的照片和檔案：下載指令也用上面「要看更多」那一行看）");
    assert_eq!(more(&late_text(&[plain.clone(), file(true)], 3000)), "#2 甲：〔檔案〕報價.pdf 先放這裡");
    let old_file: Vec<Value> = std::iter::once(file(false)).chain(vec![plain; LATE_MAX]).collect();
    assert_eq!(more(&late_text(&old_file, 3000)), "#3 甲：好了", "沒列出來的那則有檔案，不提");
}
