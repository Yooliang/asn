use super::*;

#[test]
fn _1918_背景夥伴的工作列表_照程序編號拿_沒報過的走原本的路() {
    let work = |n: usize| Work { id: format!("t{n}"), name: "建置".into(), kind: "bash".into() };
    let told = Told(Mutex::new(vec![]));
    told.set([(11, vec![work(1)]), (12, vec![]), (13, (0..MAX_ITEMS + 3).map(work).collect()), (0, vec![work(1)])]);
    assert_eq!(told.of(11).unwrap(), json!({ "ok": true, "known": true, "count": 1, "idle": 0, "items": [{ "id": "t1", "description": "建置", "kind": "bash", "st": "run" }] }));
    assert_eq!((told.of(12).unwrap()["known"].clone(), told.of(12).unwrap()["count"].clone()), (json!(true), json!(0)));
    let many = told.of(13).unwrap();
    assert_eq!((many["count"].clone(), many["items"].as_array().unwrap().len()), (json!(MAX_ITEMS + 3), MAX_ITEMS), "列不完的寫還有幾件");
    assert!(told.of(0).is_none() && told.of(14).is_none());
}
