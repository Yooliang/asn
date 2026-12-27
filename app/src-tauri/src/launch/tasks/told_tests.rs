use super::*;

#[test]
fn _7988_背景夥伴的工作列表_照程序編號拿_沒報過的走原本的路() {
    let mut b = crate::bridge::engines::acp_board::Board::default();
    b.note(&json!({ "update": { "sessionUpdate": "background_tasks", "tasks": [{ "task_id": "t1", "description": "建置", "kind": "bash", "status": "running" }] } }));
    set_told([(987_654, b.list()), (987_655, vec![]), (0, b.list())]);
    let ask = |pid: u32| tasks_query(TasksReq { partner_id: "p_00000000000000000001".parse().unwrap(), window: Some(Ok(pid)) }).unwrap();
    assert_eq!(ask(987_654), json!({ "ok": true, "known": true, "count": 1, "idle": 0, "items": [{ "id": "t1", "description": "建置", "kind": "bash", "st": "run" }] }));
    assert_eq!((ask(987_655)["known"].clone(), ask(987_655)["count"].clone()), (json!(true), json!(0)));
    assert!(told_of(0).is_none() && told_of(987_656).is_none());
}
