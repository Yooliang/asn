use super::*;

#[test]
fn 群組可以寫名字_中文與英文名都寄得到_找不到時講白話() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [
            {"id": "g1", "name": "客服群", "mine": [{"member": "T~T-視窗甲"}]},
            {"id": "g2", "name": "ops", "mine": [{"member": "T~T-視窗甲"}]},
            {"id": "g3", "name": "別人的", "mine": [{"member": "T~T-別人"}]}
        ]})),
        "room_post" if ["g1", "g2"].contains(&req.json()["room"].as_str().unwrap_or("")) => Resp::ok(json!({"seq": 7})),
        _ => Resp::json(403, json!({"error": "not_member"})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let send = |room: &str| go(&f.env, &["send", "--room", room, "--body", "好了"], "");
    for (room, id) in [("客服群", "g1"), (" 客服群 ", "g1"), ("ops", "g2"), ("g1", "g1"), (" g1 ", "g1")] {
        let (c, out, err) = send(room);
        assert_eq!((c, out.trim()), (0, format!("posted room={id} seq=7 from=T/T-視窗甲").as_str()), "{room}：{err}");
    }
    assert_eq!(b.of("room_list").len(), 3, "寫代號時不多查一次");
    for room in ["別人的", "沒有這個", "nope"] {
        let (c, _, err) = send(room);
        assert_eq!(c, 3, "{room}：{err}");
        assert!(err.contains(&format!("找不到「{room}」")), "{err}");
    }
}

#[test]
fn 群組寫代號時_後台出錯就照實說_不當成沒這個群組再找一次() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": []})),
        _ => Resp::json(400, json!({"error": "bad_request"})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, _, err) = go(&f.env, &["send", "--room", "g1", "--body", "好了"], "");
    assert!(c == 4 && !err.contains("找不到"), "{c} {err}");
    assert_eq!((b.of("room_post").len(), b.of("room_list").len()), (1, 0));

    let (c, _, err) = go(&f.env, &["send", "--room", "客服群", "--body", "好了"], "");
    assert!(c == 3 && err.contains("找不到「客服群」"), "{c} {err}");
    assert_eq!(b.of("room_post").len(), 1, "群組名不是代號，不先拿去貼");
}

#[test]
fn 群組寫名字_先試代號再換名字與照原樣再跑_都用同一個編號() {
    let fails = AtomicUsize::new(0);
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g2", "name": "ops", "mine": [{"member": "T~T-視窗甲"}]}]})),
        "room_post" if req.json()["room"] != "g2" => Resp::json(403, json!({"error": "not_member"})),
        "room_post" if fails.fetch_add(1, Ordering::SeqCst) == 0 => Resp::json(500, json!({})),
        _ => Resp::ok(json!({"seq": 7})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let args = ["send", "--room", "ops", "--body", "好了"];
    let (c, _, err) = go(&f.env, &args, "");
    assert!(c == 4 && err.contains("可能已經貼出去"), "{c} {err}");
    assert_eq!(go(&f.env, &args, "").0, 0);
    let ids: Vec<Value> = b.of("room_post").iter().map(|r| body_of(r)["client_id"].clone()).collect();
    assert_eq!(ids.len(), 4);
    assert!(ids[0].is_string() && ids.iter().all(|i| *i == ids[0]), "{ids:?}");
}
