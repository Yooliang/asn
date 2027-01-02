use super::Out;

#[test]
fn _1917_codex_舊視窗關掉後還沒再看過一次_信不能搬() {
    let waiting = |closed_at: Option<u64>, text: Option<&str>| Out { closed_at, text: text.map(String::from), thread_id: "舊".into(), ..Out::default() }.left_behind("新");
    assert_eq!(waiting(None, Some("還沒輪到的")), None, "剛看到關掉，那封可能才做完，要再讀一次紀錄才算數");
    assert_eq!(waiting(Some(1), Some("還沒輪到的")).as_deref(), Some("還沒輪到的"));
    assert_eq!(waiting(Some(1), None), None, "重開過，內文不在了");
}

#[test]
fn _1917_codex_同一段對話又開回來_信還在它自己的佇列裡_不再送一次() {
    let out = Out { thread_id: "同一段".into(), closed_at: Some(1), text: Some("還沒輪到的".into()), ..Out::default() };
    assert_eq!(out.left_behind("同一段"), None);
    assert_eq!(out.left_behind("新的那段").as_deref(), Some("還沒輪到的"));
}
