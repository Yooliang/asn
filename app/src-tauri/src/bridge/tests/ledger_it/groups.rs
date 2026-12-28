use super::*;

async fn with_groups(on: bool) -> H {
    let h = harness(&TWO).await;
    h.fr.st.lock().unwrap().dm.on = on;
    h
}

const BOTH: [&str; 2] = ["T~T-甲", "T~T-乙"];

#[tokio::test]
async fn _5162_群組走帳本_交出去的全文和舊路逐字相同_含前文() {
    let (mut old, mut new) = (with_groups(false).await, with_groups(true).await);
    for h in [&mut old, &mut new] {
        h.group(group(9, &BOTH, &[(5, "T-乙"), (8, "T-甲"), (8, "T-乙")]));
        h.core.pull("startup", T0 + 1).await;
    }
    assert_eq!(old.said().len(), 3);
    let sorted = |h: &H| { let mut t = h.texts(); t.sort(); t };
    assert!(sorted(&new) == sorted(&old), "走帳本的\n{}\n舊路的\n{}", new.texts().join("\n"), old.texts().join("\n"));
}

#[tokio::test]
async fn _5162_群組兩位成員一次讀回來_前文從本機拿_只回報已讀() {
    let mut h = with_groups(true).await;
    h.group(group(9, &BOTH, &[(5, "T-乙"), (8, "T-甲"), (8, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.said().len(), 3);
    let reads = h.fr.calls("room_read");
    assert_eq!(reads.iter().filter(|b| b["by_node"] == true).count(), 1);
    let mut marks: Vec<(String, u64)> = reads.iter().filter(|b| b["mark"] == true).map(|b| (b["as_agent"].as_str().unwrap().into(), b["since"].as_u64().unwrap() + 1)).collect();
    marks.sort();
    assert_eq!(marks, [("T-乙".to_string(), 9), ("T-甲".to_string(), 9)]);
    assert!(h.fr.st.lock().unwrap().room_reads.is_empty(), "前文不再另外問後台");
    assert!(h.fr.calls("room_ack").is_empty() && h.fr.calls("room_delivered").is_empty(), "收到哪、處理到哪只記在本機");
}

#[tokio::test]
async fn _5162_群組重開_關回去_再打開_都不重播() {
    let mut h = with_groups(true).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    let handed = super::super::super::rooms::room_uuid(GROUP, 5, "T~T-乙");
    crate::bridge::forward_gate::write_applied(h.work.path(), &handed, "收下了").unwrap();
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    assert!(h.said().is_empty());
    h.fr.st.lock().unwrap().dm.on = false;
    h.core.pull("poll", T0 + 60_001).await;
    assert!(h.said().is_empty(), "關回去接著本機的位置");
    h.group(group(8, &BOTH, &[(5, "T-乙"), (7, "T-乙")]));
    h.core.pull("poll", T0 + 60_002).await;
    assert_eq!(h.said().len(), 1);
    h.fr.st.lock().unwrap().dm.on = true;
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 70_000).await;
    h.core.pull("startup", T0 + 70_000).await;
    h.core.pull("poll", T0 + 70_001).await;
    assert!(h.said().is_empty(), "關著的時候處理過的，打開後不再交一次");
}

#[tokio::test]
async fn _5162_群組轉交到一半重開_視窗沒收下_照_8510_再交一次_收下後不再交() {
    let mut h = with_groups(true).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    assert_eq!(h.said().len(), 1);
    assert!(h.said()[0].contains("群組第 5 則"), "{:?}", h.said());
    crate::bridge::forward_gate::write_applied(h.work.path(), &super::super::super::rooms::room_uuid(GROUP, 5, "T~T-乙"), "收下了").unwrap();
    let mut h = h.reopened(T0 + 120_000).await;
    h.core.pull("startup", T0 + 120_000).await;
    h.core.pull("poll", T0 + 120_001).await;
    assert!(h.said().is_empty());
}

#[tokio::test]
async fn _5162_開關關著群組清單照主線只拿精簡版_開著才拿整份() {
    let mut h = with_groups(false).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.fr.st.lock().unwrap().room_lists_full, 0);
    h.fr.st.lock().unwrap().dm.on = true;
    h.core.pull("poll", T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    assert!(h.fr.st.lock().unwrap().room_lists_full > 0);
}

#[tokio::test]
async fn _5162_群組第一次看到_從已讀或最新起算_不補播舊訊息() {
    let mut h = with_groups(true).await;
    let mut g = group(30, &BOTH, &[(10, "T-乙"), (30, "T-甲"), (30, "T-乙")]);
    g["mine"] = json!([{ "member": "T~T-甲", "read_seq": 0 }, { "member": "T~T-乙", "read_seq": 20 }]);
    h.group(g);
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    assert!(h.said()[0].contains("群組第 30 則") && h.said()[0].contains("to=T-乙"), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_群組一輪只交一則_前一則沒交完就先不推過去() {
    let mut h = with_groups(true).await;
    h.core.cfg.one_per_turn = true;
    h.group(group(6, &["T~T-乙"], &[(4, "T-乙"), (6, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    let first = super::super::super::rooms::room_uuid(GROUP, 4, "T~T-乙");
    worker_ok(&mut h.core, &first, T0 + 2).await;
    h.core.pull_rooms(T0 + 3).await;
    assert_eq!(h.said().len(), 2);
    assert!(h.said()[1].contains("群組第 6 則"));
}

#[tokio::test]
async fn _5162_被移出群組就停收_不留領到一半的() {
    let mut h = with_groups(true).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    h.fr.st.lock().unwrap().rooms.clear();
    h.core.pull("poll", T0 + 2).await;
    let state: Value = serde_json::from_str(&std::fs::read_to_string(h.ledger().join("rooms").join(format!("{GROUP}.state.json"))).unwrap()).unwrap();
    assert!(state["seats"].as_object().unwrap().values().all(|s| s["left_at_seq"].is_u64()), "{state}");
}
