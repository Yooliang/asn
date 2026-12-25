use super::*;

#[test]
fn 群組發言_畫面給的編號照樣送到後台_格式不對就不帶() {
    let key = "11111111-2222-4333-8444-555555555555";
    assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "client_id": key })).unwrap(), json!({ "room": "r1", "body": "嗨", "client_id": key }), "畫面重送用的編號要送到後台");
    for bad in [json!("x"), json!(7), json!(null)] {
        assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "client_id": bad })).unwrap(), json!({ "room": "r1", "body": "嗨" }), "{bad}");
    }
}
