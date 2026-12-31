use super::*;

#[test]
fn _1918_背景夥伴的工作列表_照程序編號拿_沒報過的走原本的路() {
    let work = Work { id: "t1".into(), name: "建置".into(), kind: "bash".into() };
    set_told([(987_654, vec![work.clone()]), (987_655, vec![]), (0, vec![work])]);
    let ask = |pid: u32| tasks_query(TasksReq { partner_id: "p_00000000000000000001".parse().unwrap(), window: Some(Ok(pid)) }).unwrap();
    assert_eq!(ask(987_654), json!({ "ok": true, "known": true, "count": 1, "idle": 0, "items": [{ "id": "t1", "description": "建置", "kind": "bash", "st": "run" }] }));
    assert_eq!((ask(987_655)["known"].clone(), ask(987_655)["count"].clone()), (json!(true), json!(0)));
    assert!(told_of(0).is_none() && told_of(987_656).is_none());
}
